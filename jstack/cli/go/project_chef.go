package main

// Chiperus's level-1 routes in the owner's installed broker (specifications/jstack/api-contract.md, "Level 1.
// Records"). Chipolata's executive chef mode runs `jstack __project-chef ROUTE` from the installation with one signed
// request on stdin:
//
//	{"signed": BODY, "signature": SIG}   BODY = {"route", "root", "key", "time", "request"}
//
// SIG is Chiperus's actor key's signature over BODY's bytes, and `key` is that key's public half. The root is mapped
// to its signed installation record by Git identity, so a kitchen's checkout never supplies the program that admits
// it. jstack then checks the request against the kitchen's current actor grant, which the chef signed: its role, its
// installation and kitchen, its key and a time within a minute. Every answer comes from the installation's own
// adapter, under a controlled environment.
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
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const projectChefInput = 64 << 10
const projectChefTimeout = 30 * time.Second

// How far a request's signed time may be from the broker's clock.
const chefClockSkew = time.Minute

// The jstack level this broker provides.
const chefLevel = 1

var chefOperation = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
var chefCard = regexp.MustCompile(`^[A-Z][A-Z0-9]*-[1-9][0-9]*$`)
var chefReserved = map[string]bool{"menus": true, "approvals": true, "proposals": true, "reports": true}

type chefRefusal struct {
	Code   string `json:"code"`
	Reason string `json:"reason"`
	Next   string `json:"next"`
}

func (r chefRefusal) Error() string { return r.Reason }

// A failure after a write may have begun: the caller repeats the request ID to finish or report it.
type chefUnknown struct{ err error }

func (u chefUnknown) Error() string { return u.err.Error() }

func runProjectChef(args []string) int {
	host, err := initInstalled()
	var reply json.RawMessage
	if err == nil && len(args) != 1 {
		err = chefRefusal{"bad-route", "Name one route", "Run jstack __project-chef ROUTE with one signed request on stdin."}
	}
	if err == nil {
		var input []byte
		input, err = io.ReadAll(io.LimitReader(os.Stdin, projectChefInput+1))
		if err == nil && len(input) > projectChefInput {
			err = chefRefusal{"bad-request", "The request exceeds 64 KiB", "Send a smaller request."}
		}
		if err == nil {
			ctx, stop := context.WithTimeout(context.Background(), projectChefTimeout)
			reply, err = execProjectChef(ctx, host, args[0], input, time.Now())
			stop()
		}
	}
	return writeProjectChef(os.Stdout, reply, err)
}

func writeProjectChef(out io.Writer, reply json.RawMessage, err error) int {
	var refused chefRefusal
	var unknown chefUnknown
	code := 0
	switch {
	case err == nil:
		var shape struct{ Status string }
		if json.Unmarshal(reply, &shape) == nil && shape.Status == "refused" {
			code = 3
		}
	case errors.As(err, &refused):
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

type chefEnvelope struct {
	Signed    string `json:"signed"`
	Signature []byte `json:"signature"`
}

type chefBody struct {
	Route   string          `json:"route"`
	Root    string          `json:"root"`
	Key     string          `json:"key"`
	Time    int64           `json:"time"`
	Request json.RawMessage `json:"request"`
}

func chefRequestPayload(signed string) []byte {
	return append([]byte("jstack-chiperus-request-v1\x00"), signed...)
}

// A signed request, verified: the kitchen's checkout, its installed routes and the actor who signed it.
type chefCall struct {
	host   initHost
	code   initCheckout
	routes string
	actor  chefActor
	now    time.Time
}

// The kitchen's ID, from the namespace the actor's grant names.
func (c chefCall) kitchen() string { return kitchenID(c.code, c.actor.Kitchen) }

// The broker-wide ID of one of Chiperus's operations in this kitchen. The caller part is the role, so a new grant
// generation keeps every ID it had.
func (c chefCall) key(id string) string { return operationKey(c.kitchen(), "chiperus", id) }

func execProjectChef(ctx context.Context, host initHost, route string, input []byte, now time.Time) (json.RawMessage, error) {
	handle, ok := map[string]func(context.Context, chefCall, []byte) (json.RawMessage, error){
		"kitchen":        chefKitchen,
		"kitchen_status": chefKitchenStatus,
		"trail_append":   chefTrailAppend,
		"read_trail":     chefReadTrail,
		"lookup":         chefLookup,
		"read_events":    chefReadEvents,
	}[route]
	if !ok {
		return nil, chefRefusal{"bad-route", "No route " + route, "Use kitchen, kitchen_status, trail_append, read_trail, lookup or read_events."}
	}
	var envelope chefEnvelope
	var body chefBody
	if chefDecode(input, &envelope) != nil || len(envelope.Signature) == 0 || chefDecode([]byte(envelope.Signed), &body) != nil || body.Route != route {
		return nil, chefRefusal{"unsigned", "The request is not a signed request for the " + route + " route",
			"Send the request as Chiperus does, signed with its actor key."}
	}
	code, routes, err := chefInstallation(host, body.Root)
	if err != nil {
		return nil, err
	}
	actor, err := chefAuthenticate(host, code, body, envelope, now)
	if err != nil {
		return nil, err
	}
	return handle(ctx, chefCall{host, code, routes, actor, now}, body.Request)
}

// The kitchen is the installation whose signed record names this exact main checkout. The path only finds it.
func chefInstallation(host initHost, root string) (initCheckout, string, error) {
	notKitchen := chefRefusal{"not-a-kitchen", root + " is not the root of an installed kitchen's main checkout",
		"Open a pane at the root of the kitchen's main checkout, installed with jstack init, and run chipolata --executive-chef there."}
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return initCheckout{}, "", notKitchen
	}
	c, err := initIdentity(root)
	if err != nil || c.Root != root || c.Worktree != root {
		return initCheckout{}, "", notKitchen
	}
	id := strings.TrimSuffix(filepath.Base(initRecord(c, host.Grants)), ".json")
	routes, err := installedProjectCheckouts(host, id)
	if err != nil || routes.Selected.Code != root {
		return initCheckout{}, "", chefRefusal{"no-installation", "This checkout has no current signed jstack installation",
			"Ask the chef to run jstack init in the kitchen's main checkout."}
	}
	data, err := json.Marshal(routes)
	return c, string(data), err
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

// The actor a request was verified as: Chiperus for one installation and kitchen, under one grant generation and key.
type chefActor struct {
	Role         string `json:"role"`
	Installation string `json:"installation"`
	Kitchen      string `json:"kitchen"`
	Generation   uint64 `json:"generation"`
	Key          string `json:"key"`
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

func chefAuthenticate(host initHost, c initCheckout, body chefBody, envelope chefEnvelope, now time.Time) (chefActor, error) {
	var actor chefActor
	grant, err := chefCurrentGrant(host, c)
	if err != nil {
		return actor, err
	}
	if grant.PublicKey == "" {
		return actor, chefRefusal{"revoked", fmt.Sprintf("The chef revoked Chiperus's actor grant at generation %d", grant.Generation), chefGrantNext}
	}
	if body.Key != grant.PublicKey {
		return actor, chefRefusal{"stale-grant", fmt.Sprintf("The request is signed with a key the current grant, generation %d, does not name", grant.Generation), chefGrantNext}
	}
	if skew := now.Sub(time.Unix(body.Time, 0)); skew > chefClockSkew || skew < -chefClockSkew {
		return actor, chefRefusal{"stale-request", "The request's signed time is more than a minute from jstack's clock", "Check the Mac's clock, then send the request again."}
	}
	public, err := hex.DecodeString(grant.PublicKey)
	if err != nil || len(public) != ed25519.PublicKeySize || !ed25519.Verify(ed25519.PublicKey(public), chefRequestPayload(envelope.Signed), envelope.Signature) {
		return actor, chefRefusal{"bad-signature", "The request is not signed by this kitchen's Chiperus", chefGrantNext}
	}
	return chefActor{grant.Role, grant.Installation, grant.Kitchen, grant.Generation, grant.PublicKey}, nil
}

// Checks again, under the event log lock that every grant write takes, that the grant an operation was admitted
// under is still the current one. A grant issued or revoked since refuses the effect, code revoked.
func chefGranted(c chefCall, admitted chefActor) error {
	grant, err := chefCurrentGrant(c.host, c.code)
	if err != nil {
		return err
	}
	if grant.Generation != admitted.Generation || grant.PublicKey != admitted.Key {
		return chefRefusal{"revoked", fmt.Sprintf("The actor grant moved to generation %d after this request was verified", grant.Generation), chefGrantNext}
	}
	return nil
}

func chefAdapter(ctx context.Context, host initHost, verb string, out any, args ...string) error {
	cmd, err := installedProjectCommand(ctx, host, append([]string{verb}, args...)...)
	if err != nil {
		return err
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	data, err := cmd.Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 3 {
		var refused chefRefusal
		if json.Unmarshal(data, &refused) == nil && refused.Code != "" {
			return refused
		}
	}
	if err != nil {
		return fmt.Errorf("installed adapter %s: %v %s", verb, err, strings.TrimSpace(stderr.String()))
	}
	return json.Unmarshal(data, out)
}

func chefWrongKitchen(actor chefActor) chefRefusal {
	return chefRefusal{"wrong-kitchen", "The actor grant names kitchen " + actor.Kitchen + ", not this checkout's binding", chefGrantNext}
}

// The adapter's report on the kitchen: its binding, settings and each problem that stops Chiperus starting.
type chefReport struct {
	Kitchen     *string         `json:"kitchen"`
	Checkout    string          `json:"checkout"`
	Grant       string          `json:"grant"`
	Plans       *string         `json:"plans"`
	Trail       *string         `json:"trail"`
	CookLimit   *int            `json:"cookLimit"`
	ParkMinutes *int            `json:"parkMinutes"`
	CookModel   *string         `json:"cookModel"`
	Problems    []chefRefusal   `json:"problems"`
	Raw         json.RawMessage `json:"-"`
}

func chefReadReport(ctx context.Context, c chefCall) (chefReport, error) {
	var raw json.RawMessage
	var report chefReport
	if err := chefAdapter(ctx, c.host, "chef-kitchen", &raw, c.routes); err != nil {
		return report, err
	}
	if err := json.Unmarshal(raw, &report); err != nil {
		return report, err
	}
	if report.Kitchen != nil && *report.Kitchen != c.actor.Kitchen {
		return report, chefWrongKitchen(c.actor)
	}
	report.Raw = raw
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
	return chefDone("", "", report.Raw), nil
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
}

// The kitchen's state. At level 1 nothing can be admitted, so the switch is off with no record of it, and no cook
// runs. The binding is named by the digest of its signed record.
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
	binding, err := os.ReadFile(filepath.Join(c.code.Common, "jstack", "spec-card-checkout.json"))
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(binding)
	epoch, seq, err := eventPlace(c.code)
	if err != nil {
		return nil, err
	}
	return chefDone("", "", chefStatus{
		Kitchen: c.kitchen(), Name: c.actor.Kitchen, Binding: hex.EncodeToString(digest[:]), Level: chefLevel,
		Switch: chefSwitch{State: "off"}, CookLimit: report.CookLimit, ParkMinutes: report.ParkMinutes,
		CookModel: report.CookModel, Epoch: epoch, Seq: seq,
	}), nil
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
