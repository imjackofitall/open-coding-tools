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
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// One effect of a route: what it changes, its state after, how to read its state now, and how to make it.
type chefEffect struct {
	Target   string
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
}

// The reply every managed route gives, as api-contract.md "The CLI" sets out.
type chefReply struct {
	Operation string  `json:"operation"`
	ID        string  `json:"id"`
	Status    string  `json:"status"`
	Result    any     `json:"result,omitempty"`
	Code      string  `json:"code,omitempty"`
	Reason    string  `json:"reason,omitempty"`
	Next      string  `json:"next,omitempty"`
	Events    []event `json:"events,omitempty"`
}

func chefRefusedReply(op, id string, r refusal) chefReply {
	return chefReply{Operation: op, ID: id, Status: "refused", Code: r.Code, Reason: r.Message, Next: r.Fix}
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
func chefRun(r chefRoute, signed []byte, e chefEnvelopeSigned, now time.Time) (chefReply, error) {
	id := operationKey(r.Destination, "chef", e.Operation)
	if e.Destination != r.Destination {
		return chefRefusedReply(e.Operation, id, refusal{"wrong-destination", "The envelope is signed for " + e.Destination + ", not " + r.Destination,
			"Sign the request for this kitchen, as jstack does when you run the verb in its main checkout."}), nil
	}
	unlock, log, err := chefLock(r)
	if err != nil {
		return chefReply{}, err
	}
	defer unlock()
	rec, err := opRead(r.Records, id)
	if err != nil {
		return chefReply{}, err
	}
	switch opReplay(rec, opDigest(e.Request), now) {
	case opAnswered:
		var reply chefReply
		return reply, json.Unmarshal(rec.Receipt, &reply)
	case opOpen:
		return chefReply{Operation: e.Operation, ID: id, Status: "open"}, nil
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
		return chefReply{}, err
	}
	rec = &opRecord{ID: id, Caller: "chef", Destination: r.Destination, Route: r.Verb, Request: e.Request,
		Digest: opDigest(e.Request), Claim: opClaimNow(now), Authority: authority}
	p, err := r.Prepare(e, authority, false)
	var refused refusal
	if errors.As(err, &refused) {
		return chefFinish(r, rec, chefRefusedReply(e.Operation, id, refused), true)
	}
	if err != nil {
		return chefReply{}, err
	}
	for i, eff := range p.Effects {
		before, err := eff.State()
		if err != nil {
			return chefReply{}, err
		}
		rec.Effects = append(rec.Effects, opEffect{Step: i + 1, Kind: eff.Evidence.Kind, Target: eff.Target, Before: before, After: eff.After})
	}
	for _, ev := range p.Events {
		rec.Events = append(rec.Events, opEventPlan{Step: p.Commit + 1, Kind: ev.Kind})
	}
	won, err := opCreate(r.Records, *rec)
	if err != nil {
		return chefReply{}, err
	}
	if !won {
		return chefReply{}, errors.New("operation " + id + " was created by another request meanwhile; repeat it")
	}
	crashPoint("chef-recorded")
	return chefApply(r, log, rec, e.Operation, p, now)
}

func compactJSON(data []byte) (json.RawMessage, error) {
	var out bytes.Buffer
	err := json.Compact(&out, data)
	return out.Bytes(), err
}

// Takes the lock a route's records live under: the kitchen's event log lock, which drains its pending marker, or the
// owner account's operations lock.
func chefLock(r chefRoute) (func(), *eventLog, error) {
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
func chefApply(r chefRoute, log *eventLog, rec *opRecord, op string, p chefPrepared, now time.Time) (chefReply, error) {
	for i, eff := range p.Effects {
		if got, err := eff.State(); err != nil {
			return chefReply{}, err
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
			return chefReply{}, err
		}
	}
	crashPoint("chef-receipt")
	reply := chefReply{Operation: op, ID: rec.ID, Status: "done", Result: r.Result(*rec), Events: chefEvents(log, rec.ID)}
	return chefFinish(r, rec, reply, false)
}

// The events the log holds for an operation, as its reply names them.
func chefEvents(log *eventLog, id string) []event {
	if log == nil {
		return nil
	}
	_, all, err := eventReadLocked(log)
	if err != nil {
		return nil
	}
	var mine []event
	for _, ev := range all {
		if ev.Operation == id {
			mine = append(mine, ev)
		}
	}
	return mine
}

// Writes the receipt, which is also the outcome of a route that answers done or refused, and ends the claim.
func chefFinish(r chefRoute, rec *opRecord, reply chefReply, create bool) (chefReply, error) {
	data, err := json.Marshal(reply)
	if err != nil {
		return chefReply{}, err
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
		return chefReply{}, err
	}
	crashPoint("chef-reply")
	return reply, nil
}

// Recovers an operation with no receipt and no live claim, from its record and the authority it was admitted with.
func chefRecover(r chefRoute, log *eventLog, rec *opRecord, now time.Time) (chefReply, error) {
	rec.Claim = opClaimNow(now)
	if err := opReplace(r.Records, *rec); err != nil {
		return chefReply{}, err
	}
	var wire chefSignedWire
	if err := json.Unmarshal(rec.Authority, &wire); err != nil {
		return chefReply{}, fmt.Errorf("operation %s's authority is unreadable: %w", rec.ID, err)
	}
	e := wire.Envelope
	e.Request = rec.Request
	// A record whose effects are all files already done needs nothing built again: its effects stand, whatever the
	// authority is now.
	done := true
	for _, eff := range rec.Effects {
		got, err := fileDigest(eff.Target)
		if err != nil {
			return chefReply{}, err
		}
		done = done && eff.Kind == "file" && got == eff.After
	}
	if done {
		reply := chefReply{Operation: e.Operation, ID: rec.ID, Status: "done", Result: r.Result(*rec), Events: chefEvents(log, rec.ID)}
		return chefFinish(r, rec, reply, false)
	}
	// Otherwise the commit effect's target says whether the commit point passed. Past it, the effects left are
	// finished as recorded, with no authority asked for again.
	p, err := r.Prepare(e, rec.Authority, true)
	committed := err == nil && len(p.Effects) == len(rec.Effects)
	if committed {
		state, err := p.Effects[p.Commit].State()
		if err != nil {
			return chefReply{}, err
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
			return chefReply{}, err
		}
		same := len(p.Effects) == len(rec.Effects)
		for i := 0; same && i < len(p.Effects); i++ {
			same = p.Effects[i].Target == rec.Effects[i].Target && p.Effects[i].After == rec.Effects[i].After
		}
		if !same {
			return chefFinish(r, rec, chefRefusedReply(e.Operation, rec.ID, refusal{"changed",
				"What this operation would write changed since it was recorded, and nothing of it was done",
				"Sign the request again under a new operation ID."}), false)
		}
	}
	return chefApply(r, log, rec, e.Operation, p, now)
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
