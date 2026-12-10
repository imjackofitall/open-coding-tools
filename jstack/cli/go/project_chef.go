package main

// Chiperus's level-1 routes in the owner's installed broker (specifications/jstack/api-contract.md, "Level 1.
// Records"). Chipolata's executive chef mode runs `jstack __project-chef ROUTE ROOT` from the installation, ROOT being
// the kitchen's main checkout, with one signed envelope on stdin:
//
//	{"envelope": {operation, destination, verb, request, time}, "signature": HEX}
//
// signed with Chiperus's actor key, Ed25519, over "jstack-chiperus-request-v1\x00" and the RFC 8785 canonical JSON of
// the envelope ("Settled while building"). The verb is the route. The destination is the kitchen's ID, as its
// binding names it. operation is the request's own ID for a write, the operation looked up for a lookup, and a fresh
// ID for a read. ROOT is mapped to its signed installation record by Git identity, so a kitchen's checkout never
// supplies the program that admits it, and the kitchen is resolved from its binding, .git/jstack/binding.json, as
// every route resolves one. jstack then checks the envelope against the kitchen's current actor grant, which the chef
// signed: its role, installation and kitchen, its key, and a time within a minute.
//
//	kitchen        {}                                          what stops Chiperus starting, for its launch
//	kitchen_status {}                                          the kitchen's state, done
//	trail_append   {request, operation, phase, card, decision, why, evidence, result}
//	read_trail     {card, after, limit, unfinished}
//	lookup         {operation}
//	read_events    {epoch, after, limit}
//
// Each answers one JSON object: done, open or refused, with the caller's operation and its broker-wide ID for a
// write. Exit 0 is done or open. Exit 3 is refused, and nothing changed. Exit 2 could not finish:
// {status: failed, code, reason, next}, where outcome-unknown means a write may have been made, and repeating the
// same request ID finishes or reports it.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const projectChefInput = 64 << 10
const projectChefTimeout = 30 * time.Second

// How far a request's signed time may be from the broker's clock.
const chefClockSkew = time.Minute

// The domain tag Chiperus's actor signatures carry, so no other signer's bytes verify as its request.
const chefActorDomain = "jstack-chiperus-request-v1\x00"

var chefOperation = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
var chefCard = regexp.MustCompile(`^[A-Z][A-Z0-9]*-[1-9][0-9]*$`)
var chefReserved = map[string]bool{"menus": true, "approvals": true, "proposals": true, "reports": true}

type chefRefusal struct {
	Code   string `json:"code"`
	Reason string `json:"reason"`
	Next   string `json:"next"`
}

func (r chefRefusal) Error() string { return r.Reason }

// A refusal from either refusal type the broker's code uses, as these routes answer one.
func chefAsRefusal(err error) (chefRefusal, bool) {
	var ours chefRefusal
	if errors.As(err, &ours) {
		return ours, true
	}
	var theirs refusal
	if errors.As(err, &theirs) {
		return chefRefusal{theirs.Code, theirs.Message, theirs.Fix}, true
	}
	return chefRefusal{}, false
}

// A failure after a write may have begun: the caller repeats the request ID to finish or report it.
type chefUnknown struct{ err error }

func (u chefUnknown) Error() string { return u.err.Error() }

func runProjectChef(args []string) int {
	host, err := initInstalled()
	var reply json.RawMessage
	if err == nil && len(args) != 2 {
		err = chefRefusal{"bad-route", "Name one route and the kitchen's main checkout", "Run jstack __project-chef ROUTE ROOT with one signed envelope on stdin."}
	}
	if err == nil {
		var input []byte
		input, err = io.ReadAll(io.LimitReader(os.Stdin, projectChefInput+1))
		if err == nil && len(input) > projectChefInput {
			err = chefRefusal{"bad-request", "The request exceeds 64 KiB", "Send a smaller request."}
		}
		if err == nil {
			ctx, stop := context.WithTimeout(context.Background(), projectChefTimeout)
			reply, err = execProjectChef(ctx, host, args[0], args[1], input, time.Now())
			stop()
		}
	}
	return writeProjectChef(os.Stdout, reply, err)
}

func writeProjectChef(out io.Writer, reply json.RawMessage, err error) int {
	var unknown chefUnknown
	code := 0
	refused, isRefusal := chefAsRefusal(err)
	switch {
	case err == nil:
		var shape struct{ Status string }
		if json.Unmarshal(reply, &shape) == nil && shape.Status == "refused" {
			code = 3
		}
	case isRefusal:
		reply, code = chefRefused("", "", refused), 3
	case errors.As(err, &unknown):
		reply, _ = json.Marshal(map[string]string{"status": "failed", "code": "outcome-unknown", "reason": unknown.Error(),
			"next": "Repeat the call with the same request ID: it finishes the write or answers with what happened."})
		code = 2
	default:
		reply, _ = json.Marshal(map[string]string{"status": "failed", "code": "could-not-run", "reason": err.Error(),
			"next": "Fix what the reason names, then retry. This route had not started a write."})
		code = 2
	}
	if _, werr := out.Write(append(reply, '\n')); werr != nil && code == 0 {
		code = 2
	}
	return code
}

// The four reply shapes. A read has no operation of its own, so its operation and ID are empty and left out.
func chefReply(operation, id, status string, fields map[string]any) json.RawMessage {
	if operation != "" {
		fields["operation"], fields["id"] = operation, id
	}
	fields["status"] = status
	data, _ := json.Marshal(fields)
	return data
}

func chefDone(operation, id string, result any) json.RawMessage {
	return chefReply(operation, id, "done", map[string]any{"result": result})
}

func chefRefused(operation, id string, r chefRefusal) json.RawMessage {
	return chefReply(operation, id, "refused", map[string]any{"code": r.Code, "reason": r.Reason, "next": r.Next})
}

// Decodes exactly one JSON value into out, refusing unknown fields and trailing data.
func chefDecode(data []byte, out any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("trailing data")
	}
	return nil
}

// The fields a route takes, exactly: a missing or unknown field, or one of the wrong type, refuses the request whole.
func chefFields(input []byte, out any, keys ...string) error {
	bad := chefRefusal{"bad-request", "The request must hold exactly " + strings.Join(keys, ", "), "Send every field the route names, and no other."}
	var fields map[string]json.RawMessage
	if json.Unmarshal(input, &fields) != nil || len(fields) != len(keys) {
		return bad
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return bad
		}
	}
	if len(keys) > 0 && chefDecode(input, out) != nil {
		return bad
	}
	return nil
}

// The bytes Chiperus's key signs: its domain tag and the envelope's canonical JSON.
func chefActorPayload(e chefEnvelopeSigned) ([]byte, error) {
	raw, err := json.Marshal(e)
	if err != nil {
		return nil, err
	}
	canonical, err := canonicalJSON(raw)
	if err != nil {
		return nil, err
	}
	return append([]byte(chefActorDomain), canonical...), nil
}

// A signed request, verified: the kitchen's checkout and binding, the owner account, and the actor who signed it.
type chefCall struct {
	host    initHost
	code    initCheckout
	account string
	binding *bindingFile
	actor   chefActor
	op      string
	now     time.Time
}

// The kitchen's ID, as its binding names it.
func (c chefCall) kitchen() string { return c.binding.Binding.Kitchen }

// The broker-wide ID of one of Chiperus's operations in this kitchen. The caller part is the role, so a new grant
// generation keeps every ID it had.
func (c chefCall) key(id string) string { return operationKey(c.kitchen(), "chiperus", id) }

func execProjectChef(ctx context.Context, host initHost, route, root string, input []byte, now time.Time) (json.RawMessage, error) {
	handle, ok := map[string]func(context.Context, chefCall, []byte) (json.RawMessage, error){
		"kitchen":        chefKitchen,
		"kitchen_status": chefKitchenStatus,
		"trail_append":   chefTrailAppend,
		"read_trail":     chefReadTrail,
		"lookup":         chefLookup,
		"read_events":    chefReadEvents,
		"read_board":     chefReadBoard,
		"get_record":     chefGetRecord,
		"open_cook":      chefOpenCook,
		"park_cook":      chefParkCook,
		"resume_cook":    chefResumeCook,
		"line_check":     chefLineCheck,
		"card_edit":      chefCardEdit,
		"publish_cards":  chefPublishCards,
		"admit_card":     chefAdmitCardRoute,
	}[route]
	if !ok && jstackLevel >= 3 {
		handle, ok = chefLevel3Routes[route]
	}
	if !ok {
		return nil, chefRefusal{"bad-route", "No route " + route, fmt.Sprintf("Use a route of jstack's level %d manifest.", jstackLevel)}
	}
	var wire chefSignedWire
	if strictDecode(input, &wire) != nil || wire.Signature == "" || wire.Envelope.Operation == "" || len(wire.Envelope.Request) == 0 || wire.Envelope.Verb != route {
		return nil, chefRefusal{"unsigned", "The request is not one envelope signed for the " + route + " route",
			"Send the request as Chiperus does: {envelope, signature}, signed with its actor key."}
	}
	code, err := chefInstallation(host, root)
	if err != nil {
		return nil, err
	}
	account := filepath.Dir(host.Grants)
	b, err := kitchenResolve(ctx, code, account)
	if err != nil {
		return nil, err
	}
	e := wire.Envelope
	if e.Destination != b.Binding.Kitchen {
		return nil, chefRefusal{"wrong-destination", "The envelope is signed for " + e.Destination + ", not this kitchen, " + b.Binding.Kitchen,
			"Sign the request for the kitchen the checkout's binding names."}
	}
	actor, request, err := chefAuthenticate(host, code, b, wire, now)
	if err != nil {
		return nil, err
	}
	// R-JSTK-33: no host call reads a run as running whose host is gone. R-JSTK-41: a pending check on main whose
	// run was lost then starts again.
	runsSettle(code)
	c := chefCall{host, code, account, b, actor, e.Operation, now}
	mainCheckResume(c)
	return handle(ctx, c, request)
}

// The kitchen is the installation whose signed record names this exact main checkout. The path only finds it.
func chefInstallation(host initHost, root string) (initCheckout, error) {
	notKitchen := chefRefusal{"not-a-kitchen", root + " is not the root of an installed kitchen's main checkout",
		"Open a pane at the root of the kitchen's main checkout, installed with jstack init, and run chipolata --executive-chef there."}
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return initCheckout{}, notKitchen
	}
	c, err := initIdentity(root)
	if err != nil || c.Root != root || c.Worktree != root {
		return initCheckout{}, notKitchen
	}
	id := strings.TrimSuffix(filepath.Base(initRecord(c, host.Grants)), ".json")
	routes, err := installedProjectCheckouts(host, id)
	if err != nil || routes.Selected.Code != root {
		return initCheckout{}, chefRefusal{"no-installation", "This checkout has no current signed jstack installation",
			"Ask the chef to run jstack init in the kitchen's main checkout."}
	}
	return c, nil
}

// The installation's signed record and the chef's key that signed it, which also signs the actor grant.
func chefOwner(host initHost, c initCheckout) (initSignedGrant, ed25519.PublicKey, error) {
	refused := chefRefusal{"no-installation", "This checkout's jstack installation does not verify", "Ask the chef to run jstack init in the kitchen's main checkout."}
	installed, err := initReadSignedGrant(c, host.Grants)
	if err != nil {
		return installed, nil, refused
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		return installed, nil, err
	}
	owner, err := initVerifyGrant(c, installed, host.Owner, program)
	if err != nil {
		return installed, nil, refused
	}
	return installed, owner, nil
}

// The actor a request was verified as: Chiperus for one installation and kitchen, under one grant generation and key,
// and the binding it was verified against, by digest and generation, which every effect up to its commit point
// checks again.
type chefActor struct {
	Role              string `json:"role"`
	Installation      string `json:"installation"`
	Kitchen           string `json:"kitchen"`
	Generation        uint64 `json:"generation"`
	Key               string `json:"key"`
	Binding           string `json:"binding"`
	BindingGeneration uint64 `json:"binding_generation"`
}

const chefGrantNext = "Ask the chef to run jstack actor grant with the public key Chiperus names, in the kitchen's main checkout, then start Chiperus again."

// The kitchen's current actor grant, verified against the chef's key.
func chefCurrentGrant(host initHost, c initCheckout) (chefActorGrant, error) {
	installed, owner, err := chefOwner(host, c)
	if err != nil {
		return chefActorGrant{}, err
	}
	signed, err := chefReadActorGrant(host, installed.Grant.Installation)
	if err != nil {
		return chefActorGrant{}, chefRefusal{"no-actor-grant", "This kitchen has no actor grant for Chiperus", chefGrantNext}
	}
	grant := signed.Grant
	if grant.Role != "chiperus" || grant.Installation != installed.Grant.Installation || !ed25519.Verify(owner, chefActorGrantPayload(grant), signed.Signature) {
		return grant, chefRefusal{"no-actor-grant", "This kitchen's actor grant is not the chef's grant for Chiperus here", chefGrantNext}
	}
	return grant, nil
}

// Checks the envelope against the current actor grant and answers the actor and the request, canonical.
func chefAuthenticate(host initHost, c initCheckout, b *bindingFile, wire chefSignedWire, now time.Time) (chefActor, json.RawMessage, error) {
	var actor chefActor
	grant, err := chefCurrentGrant(host, c)
	if err != nil {
		return actor, nil, err
	}
	if grant.PublicKey == "" {
		return actor, nil, chefRefusal{"revoked", fmt.Sprintf("The chef revoked Chiperus's actor grant at generation %d", grant.Generation), chefGrantNext}
	}
	if grant.Kitchen != b.Binding.Namespace {
		return actor, nil, chefRefusal{"wrong-kitchen", "The actor grant names kitchen " + grant.Kitchen + ", not this checkout's binding, " + b.Binding.Namespace, chefGrantNext}
	}
	e := wire.Envelope
	if skew := now.Sub(time.Unix(e.Time, 0)); skew > chefClockSkew || skew < -chefClockSkew {
		return actor, nil, chefRefusal{"stale-request", "The request's signed time is more than a minute from jstack's clock", "Check the Mac's clock, then send the request again."}
	}
	canonical, err := canonicalJSON(e.Request)
	if err != nil {
		return actor, nil, chefRefusal{"bad-request", "The request has no canonical JSON form: " + err.Error(), "Send strings, integers, booleans, arrays and objects only."}
	}
	e.Request = canonical
	payload, err := chefActorPayload(e)
	public, kerr := hex.DecodeString(grant.PublicKey)
	signature, serr := hex.DecodeString(wire.Signature)
	if err != nil || kerr != nil || serr != nil || len(public) != ed25519.PublicKeySize || !ed25519.Verify(ed25519.PublicKey(public), payload, signature) {
		return actor, nil, chefRefusal{"stale-grant", fmt.Sprintf("The request is not signed by the key the current grant, generation %d, names", grant.Generation), chefGrantNext}
	}
	return chefActor{grant.Role, grant.Installation, grant.Kitchen, grant.Generation, grant.PublicKey, b.Digest, b.Generation}, canonical, nil
}

// Checks again, under the event log lock that every grant write takes, that the actor grant and the binding an
// operation was admitted under are still the current ones. A grant issued or revoked since, or a binding revoked,
// replaced or rescoped since, refuses the effect, code revoked.
func chefGranted(ctx context.Context, c chefCall, admitted chefActor) error {
	grant, err := chefCurrentGrant(c.host, c.code)
	if err != nil {
		return err
	}
	if grant.Generation != admitted.Generation || grant.PublicKey != admitted.Key {
		return chefRefusal{"revoked", fmt.Sprintf("The actor grant moved to generation %d after this request was verified", grant.Generation), chefGrantNext}
	}
	b, err := kitchenResolve(ctx, c.code, c.account)
	if err != nil {
		if r, ok := chefAsRefusal(err); ok {
			return chefRefusal{"revoked", "The kitchen's binding no longer admits this request: " + r.Reason, r.Next}
		}
		return err
	}
	if b.Digest != admitted.Binding || b.Generation != admitted.BindingGeneration || b.State != bindingLive {
		return chefRefusal{"revoked", "The kitchen's binding changed after this request was verified", "Send the request again under a new request ID."}
	}
	return nil
}

// kitchen.config's [team] table, as plain key and value pairs. A value is a bare word or number, or a quoted string.
func chefTeamRead(file string) (map[string]string, error) {
	f, err := os.Open(file)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]string{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	team, in := map[string]string{}, false
	pair := regexp.MustCompile(`^([A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^#\s]+)\s*(?:#.*)?$`)
	lines := bufio.NewScanner(f)
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		if m := plansTableHeader.FindStringSubmatch(line); m != nil {
			in = strings.ReplaceAll(m[1], " ", "") == "team"
			continue
		}
		if m := pair.FindStringSubmatch(line); in && m != nil {
			value := m[2]
			if unquoted, err := strconv.Unquote(value); err == nil {
				value = unquoted
			} else {
				value = strings.Trim(value, "'")
			}
			team[m[1]] = value
		}
	}
	return team, lines.Err()
}

// The kitchen's report: its binding and settings, with each problem that stops Chiperus starting.
type chefReport struct {
	Kitchen     string        `json:"kitchen"`
	Checkout    string        `json:"checkout"`
	Binding     string        `json:"binding"`
	Plans       string        `json:"plans"`
	Trail       string        `json:"trail"`
	CookLimit   *int          `json:"cookLimit"`
	ParkMinutes *int          `json:"parkMinutes"`
	CookModel   *string       `json:"cookModel"`
	CookSpend   *float64      `json:"cookSpendUsd"`
	Problems    []chefRefusal `json:"problems"`
}

func chefReadReport(ctx context.Context, c chefCall) (chefReport, error) {
	report := chefReport{Kitchen: c.binding.Binding.Namespace, Checkout: c.code.Root, Binding: c.binding.State, Plans: c.binding.Binding.PlansRoot, Problems: []chefRefusal{}}
	team, err := chefTeamRead(filepath.Join(c.code.Root, plansConfigFile))
	if err != nil {
		return report, err
	}
	positive := func(key, fix string) *int {
		if n, err := strconv.Atoi(team[key]); err == nil && n > 0 && n < 1_000_000 {
			return &n
		}
		report.Problems = append(report.Problems, chefRefusal{"no-" + strings.ReplaceAll(key, "_", "-"), "kitchen.config sets no [team] " + key + ", a whole number", fix})
		return nil
	}
	report.CookLimit = positive("cook_limit", "Add cook_limit = 2 (or the most cooks this kitchen may run at once) under [team] in kitchen.config.")
	report.ParkMinutes = positive("park_minutes", "Add park_minutes = 10 (or how long a parked cook has to reach a safe point) under [team] in kitchen.config.")
	if model := team["cook_model"]; model != "" {
		report.CookModel = &model
	}
	// Optional: without it, the line check reports no spend fraction and judges a cook by its context alone.
	if usd, err := strconv.ParseFloat(team["cook_spend_usd"], 64); err == nil && usd > 0 {
		report.CookSpend = &usd
	}
	if c.binding.State != bindingLive {
		report.Problems = append(report.Problems, chefRefusal{"not-live", "The kitchen's binding is " + c.binding.State + ": its plans are not yet the kitchen's records",
			"Finish the cutover with jstack plans cutover, then start Chiperus again."})
		return report, nil
	}
	where, err := plansWhere(ctx, c.code, c.account)
	if r, ok := chefAsRefusal(err); ok {
		report.Problems = append(report.Problems, r)
		return report, nil
	}
	if err != nil {
		return report, err
	}
	if report.Trail = where.Shared["trail"]; report.Trail == "" {
		report.Problems = append(report.Problems, chefRefusal{"no-trail", "kitchen.config sets no [paths.shared] trail",
			"Add trail = \".plans/trail\" under [paths.shared] in kitchen.config."})
	}
	return report, nil
}

// What stops Chiperus starting, for its launch and --validate-config.
func chefKitchen(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	if err := chefFields(input, nil); err != nil {
		return nil, err
	}
	report, err := chefReadReport(ctx, c)
	if err != nil {
		return nil, err
	}
	return chefDone("", "", report), nil
}

type chefSwitch struct {
	State    string `json:"state"`
	Recorded bool   `json:"recorded"`
	Since    string `json:"since"`
}

type chefCooks struct {
	Working int `json:"working"`
	Quiet   int `json:"quiet"`
	Parked  int `json:"parked"`
	Stopped int `json:"stopped"`
}

type chefStatus struct {
	Kitchen     string     `json:"kitchen"`
	Name        string     `json:"name"`
	Binding     string     `json:"binding"`
	Level       int        `json:"level"`
	Switch      chefSwitch `json:"switch"`
	Cooks       chefCooks  `json:"cooks"`
	CookLimit   *int       `json:"cook_limit"`
	ParkMinutes *int       `json:"park_minutes"`
	CookModel   *string    `json:"cook_model"`
	Epoch       string     `json:"epoch"`
	Seq         uint64     `json:"seq"`
	Grant       chefGrant  `json:"grant"`
}

// The checkout grant, as the binding's managed scope holds it.
type chefGrant struct {
	Paths         []string `json:"paths"`
	Actions       []string `json:"actions"`
	CheckRevision string   `json:"check_revision"`
}

// The kitchen's state: the chef's switch, recorded once the chef first switches it, the cooks the kitchen's records
// hold by state, and the checkout grant. The binding is named by its ID, the digest of its signed request.
func chefKitchenStatus(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	if err := chefFields(input, nil); err != nil {
		return nil, err
	}
	report, err := chefReadReport(ctx, c)
	if err != nil {
		return nil, err
	}
	if len(report.Problems) > 0 {
		return chefRefused("", "", report.Problems[0]), nil
	}
	epoch, seq, err := eventPlace(c.code)
	if err != nil {
		return nil, err
	}
	s, recorded, err := switchRead(c.code)
	if err != nil {
		return nil, err
	}
	cooks, err := cookCounts(c.code)
	if err != nil {
		return nil, err
	}
	grant := chefGrant{Paths: []string{}, Actions: []string{}}
	if m := c.binding.Managed; m != nil {
		grant = chefGrant{m.Paths, m.Actions, m.CheckRevision}
	}
	return chefDone("", "", chefStatus{
		Kitchen: c.kitchen(), Name: c.binding.Binding.Namespace, Binding: c.binding.Digest, Level: jstackLevel,
		Switch: chefSwitch{State: s.State, Recorded: recorded, Since: s.Since}, Cooks: cooks, CookLimit: report.CookLimit,
		ParkMinutes: report.ParkMinutes, CookModel: report.CookModel, Epoch: epoch, Seq: seq, Grant: grant,
	}), nil
}

// The kitchen's cooks by state: working while a launch holds its slot, quiet once its heartbeat is 30 minutes old,
// and parked or stopped by its station's last reconcile.
func cookCounts(code initCheckout) (chefCooks, error) {
	var n chefCooks
	launches, err := launchAll(code)
	if err != nil {
		return n, err
	}
	live := map[string]bool{}
	for _, l := range launches {
		if !l.live() {
			continue
		}
		key := sliceKey(l.Card, l.Slice)
		live[key] = true
		st, _, _ := stationRead(code, key)
		if beat, err := time.Parse(time.RFC3339Nano, st.Heartbeat); err == nil && time.Since(beat) > 30*time.Minute {
			n.Quiet++
		} else {
			n.Working++
		}
	}
	stations, err := stationAll(code)
	for _, st := range stations {
		switch {
		case live[st.Slice]:
		case st.State == "parked":
			n.Parked++
		case st.State != "":
			n.Stopped++
		}
	}
	return n, err
}

// The kitchen's events after a place in one epoch. An epoch that is no longer the log's is refused, code
// epoch-changed, naming the new one, so the caller reads it from the start.
func chefReadEvents(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Epoch string `json:"epoch"`
		After uint64 `json:"after"`
		Limit int    `json:"limit"`
	}
	if err := chefFields(input, &req, "epoch", "after", "limit"); err != nil {
		return nil, err
	}
	if req.Limit < 1 || req.Limit > 500 || (req.Epoch == "" && req.After != 0) {
		return nil, chefRefusal{"bad-request", "limit is 1 to 500, and an empty epoch reads from the start, after 0", "Send the epoch and sequence number of the last event handled."}
	}
	epoch, events, err := eventRead(c.code, req.Epoch, req.After, req.Limit)
	var changed eventEpochChanged
	if errors.As(err, &changed) {
		return chefReply("", "", "refused", map[string]any{"code": "epoch-changed", "epoch": changed.Epoch,
			"reason": "The event log was reset: its epoch is now " + changed.Epoch,
			"next":   "Look up every planned row still open, then read the new epoch from its start."}), nil
	}
	if err != nil {
		return nil, err
	}
	next := req.After
	if len(events) > 0 {
		next = events[len(events)-1].Seq
	}
	if events == nil {
		events = []event{}
	}
	return chefDone("", "", map[string]any{"epoch": epoch, "events": events, "next": next}), nil
}
