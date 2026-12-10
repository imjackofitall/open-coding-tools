package main

// The chef's writes through the broker (specifications/jstack/api-contract.md, "Every write" and "Protected writes").
// Each signed verb is one operation keyed <destination>/chef/<operation ID>. Before any effect jstack makes its
// operation record durable, listing each effect with its target and its state after, and the events it appends, with
// the signed envelope as its authority. One effect is the route's commit point. Effects before it are harmless to
// repeat. Each is passed under the event log lock for a kitchen, and the commit point's events are appended with it.
//
// A refusal is a receipt too, and repeats the same. A repeat of the key answers its first receipt; one with another
// request is refused as a conflict; one that finds no receipt and no live claim recovers the operation from its
// record: past the commit point it finishes without asking for authority again, and before it, it checks everything
// again and carries on, or ends refused.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// One effect of a route: what it changes, its state after, how to read its state now, and how to make it.
type chefEffect struct {
	Target string
	// Before, when set, is recorded as the effect's state before instead of what State reads at admission.
	Before   string
	After    string
	State    func() (string, error)
	Do       func() error
	Evidence eventEvidence
}

// What a route's preparation found: its effects in order, which of them is the commit point, and the events the
// commit point appends. Preparation reads and checks; it writes nothing.
type chefPrepared struct {
	Effects []chefEffect
	Commit  int
	Events  []event
}

// One chef verb: where its operation records live, and the kitchen whose event log lock its effects pass under (none
// for an account-wide write).
type chefRoute struct {
	Verb        string
	Destination string
	Records     string
	Kitchen     *initCheckout
	// Prepare gets the verified envelope and its signed wire form. With committed, the operation passed its commit
	// point before a stop, so Prepare checks no authority and only builds the effects again from the request.
	Prepare func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error)
	// Result is the reply's result, worked out once every effect is done, so a recovery answers it too.
	Result func(rec opRecord) any
	// Redo lets a recovery that finds nothing done prepare the effects again at what it reads now, as the Plans
	// writer does at a moved tip, instead of ending refused because they changed.
	Redo bool
	// NoRefusalRecord leaves a request that fails preparation unrecorded.
	NoRefusalRecord bool
	// Stranded builds the route of another operation found in Records with no receipt and no live claim, when its
	// effects pass under this route's lock, so chefRun recovers it first.
	Stranded func(rec opRecord) (chefRoute, bool)
}

// The reply every managed route gives, as api-contract.md "The CLI" sets out.
type opReply struct {
	Operation string          `json:"operation"`
	ID        string          `json:"id"`
	Status    string          `json:"status"`
	Result    json.RawMessage `json:"result,omitempty"`
	Code      string          `json:"code,omitempty"`
	Reason    string          `json:"reason,omitempty"`
	Next      string          `json:"next,omitempty"`
	Events    []event         `json:"events,omitempty"`
}

func chefRefusedReply(op, id string, r refusal) opReply {
	return opReply{Operation: op, ID: id, Status: "refused", Code: r.Code, Reason: r.Message, Next: r.Fix}
}

// A file record effect: replace path with content, or remove it when content is nil.
func chefFileEffect(path string, content []byte) chefEffect {
	after := contentDigest(content)
	return chefEffect{Target: path, After: after, State: func() (string, error) { return fileDigest(path) },
		Do: func() error { return chefWriteFile(path, content) }, Evidence: eventEvidence{Kind: "file", Target: path, After: after}}
}

func contentDigest(content []byte) string {
	if content == nil {
		return ""
	}
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

// Runs a verified chef envelope, and the signed wire form it came in, through its route.
func chefRun(r chefRoute, signed []byte, e chefEnvelopeSigned, now time.Time) (opReply, error) {
	id := operationKey(r.Destination, "chef", e.Operation)
	if e.Destination != r.Destination {
		return chefRefusedReply(e.Operation, id, refusal{"wrong-destination", "The envelope is signed for " + e.Destination + ", not " + r.Destination,
			"Sign the request for this kitchen, as jstack does when you run the verb in its main checkout."}), nil
	}
	unlock, log, err := opRouteLock(r)
	if err != nil {
		return opReply{}, err
	}
	defer unlock()
	if err := chefRecoverStranded(r, log, now); err != nil {
		return opReply{}, err
	}
	if r.Verb == "lookup" {
		return chefOwnLookup(r, e)
	}
	rec, err := opRead(r.Records, id)
	if err != nil {
		return opReply{}, err
	}
	switch opReplay(rec, opDigest(e.Request), now) {
	case opAnswered:
		var reply opReply
		return reply, json.Unmarshal(rec.Receipt, &reply)
	case opOpen:
		return opReply{Operation: e.Operation, ID: id, Status: "open"}, nil
	case opFenced:
		return chefRefusedReply(e.Operation, id, refusal{"fenced", "A lookup fenced operation " + e.Operation + " before this request arrived",
			"Decide afresh and sign the request under a new operation ID."}), nil
	case opConflict:
		return chefRefusedReply(e.Operation, id, refusal{"conflict", "Operation " + e.Operation + " was already used for another request",
			"Use a new operation ID for a different request."}), nil
	case opRecover:
		return chefRecover(r, log, rec, now)
	}

	authority, err := compactJSON(signed)
	if err != nil {
		return opReply{}, err
	}
	rec = &opRecord{ID: id, Caller: "chef", Destination: r.Destination, Route: r.Verb, Request: e.Request,
		Digest: opDigest(e.Request), Claim: opClaimNow(now), Authority: authority}
	p, err := r.Prepare(e, authority, false)
	var refused refusal
	if errors.As(err, &refused) {
		reply := chefRefusedReply(e.Operation, id, refused)
		if r.NoRefusalRecord {
			return reply, nil
		}
		return chefFinish(r, rec, reply, true)
	}
	if err != nil {
		return opReply{}, err
	}
	if err := chefRecordEffects(rec, p); err != nil {
		return opReply{}, err
	}
	for _, ev := range p.Events {
		rec.Events = append(rec.Events, opEventPlan{Step: p.Commit + 1, Kind: ev.Kind})
	}
	won, err := opCreate(r.Records, *rec)
	if err != nil {
		return opReply{}, err
	}
	if !won {
		return opReply{}, errors.New("operation " + id + " was created by another request meanwhile; repeat it")
	}
	crashPoint("chef-recorded")
	return chefApply(r, log, rec, e.Operation, p, now)
}

// What lookup answers about one of the chef's operations.
type chefLookupResult struct {
	State   string          `json:"state"`
	ID      string          `json:"id"`
	Receipt json.RawMessage `json:"receipt"`
	Outcome json.RawMessage `json:"outcome"`
	Fenced  bool            `json:"fenced"`
}

// lookup {operation}: answers one of the chef's own operations in r's records without repeating it, under the lock
// its requests take, after stranded ones are recovered. A key nothing has is fenced by the exclusive create of its
// record with route fence, so a request lost in flight can never take effect after the chef decided afresh.
// Chiperus's actor looks up its own operations with chefLookup.
func chefOwnLookup(r chefRoute, e chefEnvelopeSigned) (opReply, error) {
	var req struct {
		Operation string `json:"operation"`
	}
	if strictDecode(e.Request, &req) != nil || req.Operation == "" {
		return chefRefusedReply(e.Operation, "", refusal{"bad-request", "A lookup is {operation}", "Name the operation ID to look up."}), nil
	}
	id := operationKey(r.Destination, "chef", req.Operation)
	done := func(res chefLookupResult) (opReply, error) {
		res.ID = id
		data, err := json.Marshal(res)
		return opReply{Operation: e.Operation, ID: id, Status: "done", Result: data}, err
	}
	rec, err := opRead(r.Records, id)
	if err != nil {
		return opReply{}, err
	}
	switch {
	case rec == nil:
		receipt, _ := json.Marshal(chefRefusedReply(req.Operation, id, refusal{"fenced", "A lookup fenced operation " + req.Operation + " before this request arrived",
			"Decide afresh and sign the request under a new operation ID."}))
		fence := opRecord{ID: id, Caller: "chef", Destination: r.Destination, Route: "fence", Request: e.Request, Digest: opDigest(e.Request), Receipt: receipt, Outcome: receipt}
		won, err := opCreate(r.Records, fence)
		if err != nil {
			return opReply{}, err
		}
		if !won {
			return opReply{}, errors.New("operation " + id + " was created meanwhile; look it up again")
		}
		return done(chefLookupResult{State: "unknown", Fenced: true})
	case rec.Route == "fence":
		return done(chefLookupResult{State: "fenced", Fenced: true})
	case rec.Receipt == nil:
		return done(chefLookupResult{State: "open"})
	case rec.Outcome == nil:
		return done(chefLookupResult{State: "accepted", Receipt: rec.Receipt})
	}
	return done(chefLookupResult{State: "answered", Receipt: rec.Receipt, Outcome: rec.Outcome})
}

// Recovers, under the lock the caller holds, every chef operation of r's records that has no receipt and no live
// claim and whose route r.Stranded can build, before any other work, so nothing later overwrites what it left or
// waits on it. An operation no route here can build is left for its own lock's holder, or its repeat.
func chefRecoverStranded(r chefRoute, log *eventLog, now time.Time) error {
	if r.Stranded == nil {
		return nil
	}
	entries, err := os.ReadDir(r.Records)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".json") || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(r.Records, entry.Name()))
		if err != nil {
			return err
		}
		var rec opRecord
		if json.Unmarshal(data, &rec) != nil || rec.Caller != "chef" || rec.Route == "fence" || rec.Receipt != nil || rec.Claim.live(now) {
			continue
		}
		route, ok := r.Stranded(rec)
		if !ok {
			continue
		}
		if _, err := chefRecover(route, log, &rec, now); err != nil {
			return fmt.Errorf("recovering operation %s: %w", rec.ID, err)
		}
	}
	return nil
}

func compactJSON(data []byte) (json.RawMessage, error) {
	var out bytes.Buffer
	err := json.Compact(&out, data)
	return out.Bytes(), err
}

// Takes the lock a route's records live under: the kitchen's event log lock, which drains its pending marker, or the
// owner account's operations lock.
func opRouteLock(r chefRoute) (func(), *eventLog, error) {
	if r.Kitchen != nil {
		log, err := eventLockOpen(*r.Kitchen)
		if err != nil {
			return nil, nil, err
		}
		return func() { log.Close() }, log, nil
	}
	if err := os.MkdirAll(r.Records, 0700); err != nil {
		return nil, nil, err
	}
	lock, err := os.OpenFile(filepath.Join(r.Records, ".lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		lock.Close()
		return nil, nil, err
	}
	return func() { lock.Close() }, nil, nil
}

// Passes each effect not yet done, in order, then writes the receipt.
func chefApply(r chefRoute, log *eventLog, rec *opRecord, op string, p chefPrepared, now time.Time) (opReply, error) {
	for i, eff := range p.Effects {
		if got, err := eff.State(); err != nil {
			return opReply{}, err
		} else if got == eff.After {
			continue
		}
		crashPoint(fmt.Sprintf("chef-effect-%d", i+1))
		var err error
		if i == p.Commit && len(p.Events) > 0 && log != nil {
			err = eventPass(log, eventMarker{Operation: rec.ID, Step: i + 1, Time: now.UTC().Format(time.RFC3339),
				Evidence: eff.Evidence, Events: p.Events}, eff.Do)
		} else {
			err = eff.Do()
		}
		if err != nil {
			return opReply{}, err
		}
	}
	crashPoint("chef-receipt")
	reply := opReply{Operation: op, ID: rec.ID, Status: "done", Result: chefResult(r, *rec), Events: chefEvents(log, rec.ID)}
	return chefFinish(r, rec, reply, false)
}

// The route's result as bytes, so the receipt a repeat answers is byte for byte the first.
func chefResult(r chefRoute, rec opRecord) json.RawMessage {
	data, _ := json.Marshal(r.Result(rec))
	return data
}

// The events the log holds for an operation, as its reply names them.
func chefEvents(log *eventLog, id string) []event {
	if log == nil {
		return nil
	}
	mine, _ := eventsOf(log, id)
	return mine
}

// Writes the receipt, which is also the outcome of a route that answers done or refused, and ends the claim.
func chefFinish(r chefRoute, rec *opRecord, reply opReply, create bool) (opReply, error) {
	data, err := json.Marshal(reply)
	if err != nil {
		return opReply{}, err
	}
	rec.Receipt, rec.Outcome, rec.Claim = data, data, nil
	if create {
		won, err := opCreate(r.Records, *rec)
		if err == nil && !won {
			err = errors.New("operation " + rec.ID + " was created by another request meanwhile; repeat it")
		}
		return reply, err
	}
	if err := opReplace(r.Records, *rec); err != nil {
		return opReply{}, err
	}
	crashPoint("chef-reply")
	return reply, nil
}

// Recovers an operation with no receipt and no live claim, from its record and the authority it was admitted with.
func chefRecover(r chefRoute, log *eventLog, rec *opRecord, now time.Time) (opReply, error) {
	rec.Claim = opClaimNow(now)
	if err := opReplace(r.Records, *rec); err != nil {
		return opReply{}, err
	}
	var wire chefSignedWire
	if err := json.Unmarshal(rec.Authority, &wire); err != nil {
		return opReply{}, fmt.Errorf("operation %s's authority is unreadable: %w", rec.ID, err)
	}
	e := wire.Envelope
	e.Request = rec.Request
	// A record whose effects all happened needs nothing built again: its effects stand, whatever the authority is now.
	done := true
	for _, eff := range rec.Effects {
		happened, err := opEffectHappened(eff)
		if err != nil {
			return opReply{}, err
		}
		done = done && happened
	}
	if done {
		reply := opReply{Operation: e.Operation, ID: rec.ID, Status: "done", Result: chefResult(r, *rec), Events: chefEvents(log, rec.ID)}
		return chefFinish(r, rec, reply, false)
	}
	// Otherwise the commit effect's target says whether the commit point passed. Past it, the effects left are
	// finished as recorded, with no authority asked for again.
	p, err := r.Prepare(e, rec.Authority, true)
	committed := err == nil && len(p.Effects) == len(rec.Effects)
	if committed {
		state, err := p.Effects[p.Commit].State()
		if err != nil {
			return opReply{}, err
		}
		committed = state == rec.Effects[p.Commit].After
	}
	if !committed {
		// Nothing protected happened: check everything again, as at admission.
		p, err = r.Prepare(e, rec.Authority, false)
		var refused refusal
		if errors.As(err, &refused) {
			return chefFinish(r, rec, chefRefusedReply(e.Operation, rec.ID, refused), false)
		}
		if err != nil {
			return opReply{}, err
		}
		same := len(p.Effects) == len(rec.Effects)
		for i := 0; same && i < len(p.Effects); i++ {
			same = p.Effects[i].Target == rec.Effects[i].Target && p.Effects[i].After == rec.Effects[i].After
		}
		switch {
		case !same && r.Redo:
			// The route prepares again at what it reads now, and the record says so before any effect.
			if err := chefRecordEffects(rec, p); err != nil {
				return opReply{}, err
			}
			if err := opReplace(r.Records, *rec); err != nil {
				return opReply{}, err
			}
		case !same:
			return chefFinish(r, rec, chefRefusedReply(e.Operation, rec.ID, refusal{"changed",
				"What this operation would write changed since it was recorded, and nothing of it was done",
				"Sign the request again under a new operation ID."}), false)
		}
	}
	return chefApply(r, log, rec, e.Operation, p, now)
}

// Whether a recorded effect happened, read from its target alone: a file by its content's digest, a commit by its
// branch holding it, a plans view path by holding anything but its content before. Other kinds need their route to
// read them.
func opEffectHappened(eff opEffect) (bool, error) {
	switch eff.Kind {
	case "file":
		got, err := fileDigest(eff.Target)
		return got == eff.After, err
	case "commit":
		at := strings.LastIndex(eff.Target, "#refs/")
		if at < 0 {
			return false, fmt.Errorf("commit effect target %q names no ref", eff.Target)
		}
		return eventHappened(eventEvidence{Kind: "commit", Target: eff.Target[:at], Name: eff.Target[at+1:], After: eff.After})
	case "view":
		got, err := plansViewBlob(context.Background(), eff.Target)
		return got != eff.Before, err
	}
	return false, nil
}

// Records each prepared effect with its state before, as the record's plan of steps.
func chefRecordEffects(rec *opRecord, p chefPrepared) error {
	rec.Effects = nil
	for i, eff := range p.Effects {
		before := eff.Before
		if before == "" {
			var err error
			if before, err = eff.State(); err != nil {
				return err
			}
		}
		rec.Effects = append(rec.Effects, opEffect{Step: i + 1, Kind: eff.Evidence.Kind, Target: eff.Target, Before: before, After: eff.After})
	}
	return nil
}

// Replaces a record file durably, or removes it, as "what durable means" sets out.
func chefWriteFile(path string, content []byte) error {
	dir := filepath.Dir(path)
	if content == nil {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return syncDir(dir)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(content)
	if err = errors.Join(err, tmp.Chmod(0600), fullSync(tmp), tmp.Close()); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return err
	}
	return syncDir(dir)
}
