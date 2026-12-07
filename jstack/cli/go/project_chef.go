package main

// Chiperus's level-1 routes in the owner's installed broker. Chipolata's executive chef mode runs
// `jstack __project-chef ROUTE` from the installation with one signed request on stdin:
//
//	{"signed": BODY, "signature": SIG}   BODY = {"route", "root", "generation", "time", "request"}
//
// SIG is Chiperus's actor key's signature over BODY's bytes. The root is mapped to its signed installation record by
// Git identity, so a kitchen's checkout never supplies the program that admits it. jstack then checks the request
// against the kitchen's current actor grant, which the chef signed: its role, its installation and kitchen, its
// generation and a time within a minute. Every answer comes from the installation's own adapter, under a controlled
// environment.
//
//	kitchen {}                                                  the kitchen report, and what stops a start
//	trail   {operation, trail, phase, decision, why, evidence, result}
//	                                                            one trail row, one commit on the plans branch
//	lookup  {operation}                                         planned or unknown, after recovering the row
//
// Exit 0 answers one JSON object. Exit 3 is a refusal that changed nothing: {status: refused, code, reason, next}.
// Exit 2 could not finish: {status: failed, code, reason, next}, where outcome-unknown means a write may have been
// made, and repeating the same operation ID finishes or reports it.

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
	"syscall"
	"time"
)

const projectChefInput = 64 << 10
const projectChefTimeout = 30 * time.Second

// How far a request's signed time may be from the broker's clock.
const chefClockSkew = time.Minute

var chefOperation = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
var chefTrailName = regexp.MustCompile(`^(?:kitchen|[A-Z][A-Z0-9]*-[1-9][0-9]*)$`)
var chefReserved = map[string]bool{"menus": true, "approvals": true, "proposals": true, "reports": true}

type chefRefusal struct {
	Code   string `json:"code"`
	Reason string `json:"reason"`
	Next   string `json:"next"`
}

func (r chefRefusal) Error() string { return r.Reason }

// A failure after a write may have begun: the caller repeats the operation ID to finish or report it.
type chefUnknown struct{ err error }

func (u chefUnknown) Error() string { return u.err.Error() }

func runProjectChef(args []string) int {
	host, err := initInstalled()
	var reply any
	if err == nil && len(args) != 1 {
		err = chefRefusal{"bad-route", "Name one route: kitchen, trail or lookup", "Run jstack __project-chef ROUTE with one signed request on stdin."}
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

func writeProjectChef(out io.Writer, reply any, err error) int {
	var refused chefRefusal
	var unknown chefUnknown
	code := 0
	switch {
	case err == nil:
	case errors.As(err, &refused):
		reply, code = map[string]string{"status": "refused", "code": refused.Code, "reason": refused.Reason, "next": refused.Next}, 3
	case errors.As(err, &unknown):
		reply, code = map[string]string{"status": "failed", "code": "outcome-unknown", "reason": unknown.Error(),
			"next": "Repeat the call with the same operation ID: it finishes the write or answers with what happened."}, 2
	default:
		reply, code = map[string]string{"status": "failed", "code": "could-not-run", "reason": err.Error(),
			"next": "Fix what the reason names, then retry. This route had not started a write."}, 2
	}
	if json.NewEncoder(out).Encode(reply) != nil && code == 0 {
		code = 2
	}
	return code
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

// The fields a route takes, exactly: a missing, empty or unknown field refuses the request whole.
func chefRequest(input []byte, keys ...string) (map[string]string, error) {
	var fields map[string]string
	bad := chefRefusal{"bad-request", "The request must hold exactly " + strings.Join(keys, ", ") + ", each a non-empty string", "Send every field the route names, and no other."}
	if json.Unmarshal(input, &fields) != nil || len(fields) != len(keys) {
		return nil, bad
	}
	for _, key := range keys {
		if strings.TrimSpace(fields[key]) == "" {
			return nil, bad
		}
	}
	return fields, nil
}

type chefEnvelope struct {
	Signed    string `json:"signed"`
	Signature []byte `json:"signature"`
}

type chefBody struct {
	Route      string          `json:"route"`
	Root       string          `json:"root"`
	Generation uint64          `json:"generation"`
	Time       int64           `json:"time"`
	Request    json.RawMessage `json:"request"`
}

func chefRequestPayload(signed string) []byte {
	return append([]byte("jstack-chiperus-request-v1\x00"), signed...)
}

func execProjectChef(ctx context.Context, host initHost, route string, input []byte, now time.Time) (any, error) {
	keys, ok := map[string][]string{
		"kitchen": {},
		"trail":   {"operation", "trail", "phase", "decision", "why", "evidence", "result"},
		"lookup":  {"operation"},
	}[route]
	if !ok {
		return nil, chefRefusal{"bad-route", "No route " + route, "Use kitchen, trail or lookup."}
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
	req, err := chefRequest(body.Request, keys...)
	if err != nil {
		return nil, err
	}
	switch route {
	case "kitchen":
		var report json.RawMessage
		if err := chefAdapter(ctx, host, "chef-kitchen", &report, routes); err != nil {
			return nil, err
		}
		var named struct{ Kitchen *string }
		if err := json.Unmarshal(report, &named); err != nil {
			return nil, err
		}
		if named.Kitchen != nil && *named.Kitchen != actor.Kitchen {
			return nil, chefWrongKitchen(actor)
		}
		return report, nil
	case "trail":
		return chefTrail(ctx, host, code, routes, actor, req)
	default:
		return chefLookup(ctx, host, code, actor, req["operation"])
	}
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

// The actor a request was verified as: Chiperus for one installation and kitchen, under one grant generation.
type chefActor struct {
	Role         string `json:"role"`
	Installation string `json:"installation"`
	Kitchen      string `json:"kitchen"`
	Generation   uint64 `json:"generation"`
	Key          string `json:"key"`
}

func chefWrongKitchen(actor chefActor) chefRefusal {
	return chefRefusal{"wrong-kitchen", "The actor grant names kitchen " + actor.Kitchen + ", not this checkout's binding",
		"Ask the chef to run jstack chiperus grant in this kitchen's main checkout."}
}

func chefAuthenticate(host initHost, c initCheckout, body chefBody, envelope chefEnvelope, now time.Time) (chefActor, error) {
	var actor chefActor
	next := "Ask the chef to run jstack chiperus grant in the kitchen's main checkout, then start Chiperus again."
	installed, owner, err := chefOwner(host, c)
	if err != nil {
		return actor, err
	}
	signed, err := chefReadActorGrant(host, installed.Grant.Installation)
	if err != nil {
		return actor, chefRefusal{"no-actor-grant", "This kitchen has no actor grant for Chiperus", next}
	}
	grant := signed.Grant
	public, err := hex.DecodeString(grant.PublicKey)
	if err != nil || len(public) != ed25519.PublicKeySize || grant.Role != "chiperus" || grant.Installation != installed.Grant.Installation ||
		!ed25519.Verify(owner, chefActorGrantPayload(grant), signed.Signature) {
		return actor, chefRefusal{"no-actor-grant", "This kitchen's actor grant is not the chef's grant for Chiperus here", next}
	}
	if body.Generation != grant.Generation {
		return actor, chefRefusal{"stale-grant", fmt.Sprintf("The request is signed under grant generation %d; the current one is %d", body.Generation, grant.Generation), next}
	}
	if skew := now.Sub(time.Unix(body.Time, 0)); skew > chefClockSkew || skew < -chefClockSkew {
		return actor, chefRefusal{"stale-request", "The request's signed time is more than a minute from jstack's clock", "Check the Mac's clock, then send the request again."}
	}
	if !ed25519.Verify(ed25519.PublicKey(public), chefRequestPayload(envelope.Signed), envelope.Signature) {
		return actor, chefRefusal{"bad-signature", "The request is not signed by this kitchen's Chiperus", next}
	}
	key := sha256.Sum256(public)
	return chefActor{grant.Role, grant.Installation, grant.Kitchen, grant.Generation, hex.EncodeToString(key[:])}, nil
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

// Where a trail row goes: the protected plans checkout and branch, and the bound namespace and trail folder.
type chefDestination struct {
	Plans     initCheckout `json:"plans"`
	Ref       string       `json:"ref"`
	Project   string       `json:"project"`
	Namespace string       `json:"namespace"`
	Trail     string       `json:"trail"`
}

// Resolves the binding for a write as the kitchen identity check does: the binding names this code checkout and the
// actor's kitchen, and its plans checkout is a registered, protected plans destination with its branch checked out.
func chefAdmit(ctx context.Context, host initHost, code initCheckout, routes, kitchen string) (chefDestination, error) {
	var none chefDestination
	var scope struct{ Code, Plans, Project, Namespace, Trail string }
	if err := chefAdapter(ctx, host, "chef-trail", &scope, routes); err != nil {
		return none, err
	}
	if scope.Code != code.Root {
		return none, chefRefusal{"no-grant", "The binding names a different code checkout", "Ask the chef to sign this checkout's binding again."}
	}
	if scope.Project != kitchen {
		return none, chefRefusal{"wrong-kitchen", "The binding names kitchen " + scope.Project + ", not " + kitchen,
			"Ask the chef to run jstack chiperus grant in this kitchen's main checkout."}
	}
	var destination struct {
		State       string
		Destination struct{ Kind, Root, Common, Device, Inode, Ref string }
	}
	if err := chefAdapter(ctx, host, "destination", &destination, scope.Plans, filepath.Dir(host.Grants)); err != nil {
		return none, err
	}
	d := destination.Destination
	plans, err := initIdentity(scope.Plans)
	if err != nil || destination.State != "protected" || d.Kind != "plans" || d.Root != scope.Plans || plans.Root != scope.Plans ||
		plans.Worktree != plans.Root || d.Common != plans.Common || d.Device != fmt.Sprint(plans.Device) || d.Inode != fmt.Sprint(plans.Inode) {
		return none, chefRefusal{"no-plans", "The bound plans checkout is not a registered, protected plans destination", "Ask the chef to register the plans checkout as a protected destination."}
	}
	if err := initCheckLandingCheckoutBranch(ctx, plans, d.Ref); err != nil {
		return none, chefRefusal{"no-plans", "The plans checkout does not have its plans branch checked out", "Check out " + d.Ref + " in the plans checkout."}
	}
	return chefDestination{plans, d.Ref, scope.Project, scope.Namespace, scope.Trail}, nil
}

// The kitchen's records, in its main checkout's Git folder, which no station or sandbox reaches.
func chefRecords(code initCheckout) string { return filepath.Join(code.Common, "jstack", "operations") }

// An operation is keyed by its caller, its destination and its ID together.
func chefRecordPath(code initCheckout, actor chefActor, id string) string {
	sum := sha256.Sum256([]byte(actor.Role + "/" + actor.Installation + "\x00" + actor.Installation + "/" + actor.Kitchen + "\x00" + id))
	return filepath.Join(chefRecords(code), hex.EncodeToString(sum[:])+".json")
}

// A trail row's operation record, whose ID is the operation ID and planned or result. It holds the request and its
// destination, so a recovery finishes a committed row without fresh input. A fence is a record with only its ID.
type chefRowRecord struct {
	ID          string            `json:"id"`
	Operation   string            `json:"operation"`
	Actor       chefActor         `json:"actor"`
	Digest      string            `json:"digest,omitempty"`
	Request     map[string]string `json:"request,omitempty"`
	Destination *chefDestination  `json:"destination,omitempty"`
	Base        string            `json:"base,omitempty"`
	Prepared    string            `json:"prepared,omitempty"`
	Reply       json.RawMessage   `json:"reply,omitempty"`
}

func chefRead(code initCheckout, actor chefActor, id string) (*chefRowRecord, error) {
	data, err := os.ReadFile(chefRecordPath(code, actor, id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var record chefRowRecord
	if err := json.Unmarshal(data, &record); err != nil || record.ID != id {
		return nil, fmt.Errorf("operation record %s is unreadable", id)
	}
	return &record, nil
}

func chefWrite(code initCheckout, record chefRowRecord) error {
	dir := chefRecords(code)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	data, err := json.Marshal(record)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".record-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := errors.Join(tmp.Sync(), tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), chefRecordPath(code, record.Actor, record.ID))
}

// The event log lock guards operation records. It is a kernel lock, so a stopped holder never leaves it held.
func chefEventLock(code initCheckout) (*os.File, error) {
	dir := filepath.Join(code.Common, "jstack")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "events.lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		lock.Close()
		return nil, err
	}
	return lock, nil
}

// The plans lock, then the publication journal with any unconfirmed commit finished or undone, then the event log
// lock: the architecture's order. The returned function releases all three.
func chefLock(ctx context.Context, host initHost, code initCheckout, dest chefDestination) (*os.Root, func(), error) {
	plans, err := initCheckoutLock(dest.Plans, syscall.LOCK_EX)
	if err != nil {
		return nil, nil, err
	}
	journal, err := initOpenProjectPublishJournal(ctx, host, dest.Plans, dest.Ref)
	if err != nil {
		plans.Close()
		return nil, nil, err
	}
	events, err := chefEventLock(code)
	if err != nil {
		journal.Close()
		plans.Close()
		return nil, nil, err
	}
	return journal, func() { events.Close(); journal.Close(); plans.Close() }, nil
}

func chefTip(ctx context.Context, dest chefDestination) (string, error) {
	tip, err := initLandingRefRead(ctx, dest.Plans, "show-ref", "--verify", "--hash", "--", dest.Ref)
	return strings.TrimSpace(tip), err
}

// Finishes a row whose commit is on the plans branch, from its record alone, whatever the authority is now. It
// answers false when the row has no committed effect. Called with the plans lock held and the journal recovered.
func chefFinish(ctx context.Context, code initCheckout, record *chefRowRecord) (json.RawMessage, bool, error) {
	if record.Reply != nil {
		return record.Reply, true, nil
	}
	if record.Prepared == "" || record.Destination == nil {
		return nil, false, nil
	}
	tip, err := chefTip(ctx, *record.Destination)
	if err != nil {
		return nil, false, err
	}
	if initLandingRefGit(ctx, record.Destination.Plans, "merge-base", "--is-ancestor", record.Prepared, tip).Run() != nil {
		return nil, false, nil
	}
	record.Reply, _ = json.Marshal(map[string]any{"operation": record.Operation, "status": "done",
		"result": map[string]string{"trail": record.Request["trail"], "row": strings.TrimPrefix(record.ID, record.Operation+":"), "commit": record.Prepared}})
	if err := chefWrite(code, *record); err != nil {
		return nil, false, chefUnknown{err}
	}
	return record.Reply, true, nil
}

// One trail row, written by the Plans writer. A repeat first finishes a row already committed, from its record.
// Otherwise, under the plans lock, the authority is checked against current records, the writer's tip and the fence
// are checked, the operation record is written with its request and destination, and one commit moves the branch.
func chefTrail(ctx context.Context, host initHost, code initCheckout, routes string, actor chefActor, req map[string]string) (any, error) {
	op, trail := req["operation"], req["trail"]
	if !chefOperation.MatchString(op) {
		return nil, chefRefusal{"bad-operation", "An operation ID is 1 to 128 letters, digits, dots, dashes or underscores", "Choose a new operation ID for this decision."}
	}
	if !chefTrailName.MatchString(trail) {
		return nil, chefRefusal{"outside-grant", trail + " is not a card ID or the kitchen's own trail", "Name the card's ID, such as CHP-9, or kitchen for a decision made before any card exists."}
	}
	row := "result"
	if req["result"] == "planned" {
		row = "planned"
	}
	input, _ := json.Marshal([]string{trail, req["phase"], req["decision"], req["why"], req["evidence"], req["result"]})
	digest := fmt.Sprintf("%x", sha256.Sum256(input))
	id := op + ":" + row
	conflict := chefRefusal{"operation-conflict", "Operation " + op + " already wrote its " + row + " row with other words", "Use a new operation ID for a different decision."}

	// The record names the destination it was prepared for; a fresh row resolves it now, to know which lock to take.
	record, err := chefRead(code, actor, id)
	if err != nil {
		return nil, err
	}
	if record != nil && record.Digest != digest {
		return nil, conflict
	}
	var dest chefDestination
	if record != nil && record.Destination != nil {
		dest = *record.Destination
	} else if dest, err = chefAdmit(ctx, host, code, routes, actor.Kitchen); err != nil {
		return nil, err
	}
	journal, unlock, err := chefLock(ctx, host, code, dest)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if record, err = chefRead(code, actor, id); err != nil {
		return nil, err
	}
	if record != nil && record.Digest != digest {
		return nil, conflict
	}
	if record != nil {
		if reply, done, err := chefFinish(ctx, code, record); err != nil || done {
			return reply, err
		}
	}

	// Nothing was committed: the write needs current authority, a tip the writer made, and an unfenced key.
	current, err := chefAdmit(ctx, host, code, routes, actor.Kitchen)
	if err != nil {
		return nil, err
	}
	if current != dest {
		return nil, chefRefusal{"no-grant", "The binding changed since this row was prepared", "Retry with the same operation ID."}
	}
	if row == "planned" {
		// A fenced key takes no new planned row, since its caller has decided afresh. Its result row still lands, so
		// the trail can close the decision as never sent.
		if err := chefUnfenced(code, actor, op); err != nil {
			return nil, err
		}
	}
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return nil, err
	}
	if err := chefWriterTip(ctx, journal, dest, tip); err != nil {
		return nil, err
	}
	// The commit is prepared before the record names it, so a refusal changes nothing.
	candidate, err := chefPrepareRow(ctx, dest, tip, actor, trail, op, row, req)
	if err != nil {
		return nil, err
	}
	record = &chefRowRecord{ID: id, Operation: op, Actor: actor, Digest: digest, Request: req, Destination: &dest, Base: tip, Prepared: candidate}
	if err := chefWrite(code, *record); err != nil {
		return nil, chefUnknown{err}
	}
	if err := initCommitProjectPublication(ctx, dest.Plans, dest.Ref, tip, candidate, journal, initCodeRefHold{}); err != nil {
		return nil, chefUnknown{err}
	}
	reply, done, err := chefFinish(ctx, code, record)
	if err == nil && !done {
		err = chefUnknown{errors.New("the trail commit is not on the plans branch after it moved")}
	}
	return reply, err
}

// Refuses a write when the plans branch tip is not the one the writer last recorded: someone else moved it.
func chefWriterTip(ctx context.Context, journal *os.Root, dest chefDestination, tip string) error {
	recorded, err := initReadWriterTip(journal, dest.Ref)
	if err != nil || recorded == tip {
		return err
	}
	foreign := []string{tip}
	if recorded != "" {
		listed, err := initLandingRefRead(ctx, dest.Plans, "rev-list", "--max-count=10", recorded+".."+tip, "--")
		if err != nil {
			return err
		}
		if fields := strings.Fields(listed); len(fields) > 0 {
			foreign = fields
		}
	}
	return chefRefusal{"foreign-commit", "The plans branch holds commits the Plans writer did not make: " + strings.Join(foreign, ", "),
		"Move the plans branch back, or run jstack plans adopt " + tip + " --owner ACCOUNT in the kitchen's main checkout."}
}

// The commit that adds one row to the trail file at the tip, refused when the card is not in the bound namespace or
// the trail file is not a regular file.
func chefPrepareRow(ctx context.Context, dest chefDestination, tip string, actor chefActor, trail, op, row string, req map[string]string) (string, error) {
	plans := dest.Plans
	if trail != "kitchen" {
		listed, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", "--name-only", tip, "--", dest.Namespace)
		if err != nil {
			return "", err
		}
		found := false
		for _, name := range strings.Split(listed, "\n") {
			rest, ok := strings.CutPrefix(name, dest.Namespace+"/")
			area, file, _ := strings.Cut(rest, "/")
			if ok && !chefReserved[area] && file == "cards/"+trail+".md" {
				found = true
				break
			}
		}
		if !found {
			return "", chefRefusal{"outside-grant", trail + " is not a card in this kitchen's plans", "Name a card of this kitchen, or kitchen for a decision made before any card exists."}
		}
	}
	path := dest.Trail + "/" + trail + ".tsv"
	entry, err := initLandingRefRead(ctx, plans, "ls-tree", tip, "--", path)
	if err != nil {
		return "", err
	}
	text := trailHeader + "\n"
	if entry != "" {
		if !strings.HasPrefix(entry, "100644 blob ") {
			return "", chefRefusal{"bad-plans-path", path + " is not a regular trail file", "Move it aside in the plans checkout."}
		}
		if text, err = initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+path); err != nil {
			return "", err
		}
		for _, line := range strings.Split(text, "\n")[1:] {
			cells := strings.Split(line, "\t")
			if len(cells) > 7 && cells[7] == op && (cells[5] == "planned") == (row == "planned") {
				return "", chefRefusal{"operation-conflict", "The trail already holds this operation's " + row + " row without its record", "Use a new operation ID."}
			}
		}
	}
	cells := []string{time.Now().UTC().Format("2006-01-02T15:04:05+00:00"), req["phase"], req["decision"], req["why"], req["evidence"], req["result"], "", op}
	for i, cell := range cells {
		cells[i] = trailEscape.Replace(cell)
	}
	tree, _, err := prepareProjectTree(ctx, plans, tip, path, text+strings.Join(cells, "\t")+"\n")
	if err != nil {
		return "", err
	}
	message := fmt.Sprintf("trail: %s %s %s\n\n%s\n\nPlans-Operation: %s:%s\nPlans-Namespace: %s\nPlans-Actor: %s/%s generation %d\n",
		trail, row, op, strings.ReplaceAll(req["decision"], "\n", " "), op, row, dest.Project, actor.Role, actor.Installation, actor.Generation)
	cmd := initLandingRefGit(ctx, plans, "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", tip, "-F", "-")
	cmd.Stdin = strings.NewReader(message)
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// What jstack knows of one of the caller's operations. It first recovers the planned row from its record and the
// plans branch, so a row already committed answers planned even if its reply was never stored. Then it answers
// planned or unknown, and fences the key under the event log lock, so a planned row for it lost in flight is refused
// when it arrives. Level 1 has no action routes, so open and answered arrive with level 2.
func chefLookup(ctx context.Context, host initHost, code initCheckout, actor chefActor, op string) (any, error) {
	if !chefOperation.MatchString(op) {
		return nil, chefRefusal{"bad-operation", "An operation ID is 1 to 128 letters, digits, dots, dashes or underscores", "Look up an operation ID Chiperus chose."}
	}
	id := op + ":planned"
	planned, err := chefRead(code, actor, id)
	if err != nil {
		return nil, err
	}
	var unlock func()
	if planned != nil && planned.Reply == nil && planned.Destination != nil {
		_, unlock, err = chefLock(ctx, host, code, *planned.Destination)
	} else {
		var events *os.File
		events, err = chefEventLock(code)
		unlock = func() { events.Close() }
	}
	if err != nil {
		return nil, err
	}
	defer unlock()
	if planned, err = chefRead(code, actor, id); err != nil {
		return nil, err
	}
	state := "unknown"
	if planned != nil {
		_, done, err := chefFinish(ctx, code, planned)
		if err != nil {
			return nil, err
		}
		if done {
			state = "planned"
		}
	}
	fence := op + ":fence"
	existing, err := chefRead(code, actor, fence)
	if err == nil && existing == nil {
		err = chefWrite(code, chefRowRecord{ID: fence, Operation: op, Actor: actor})
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"operation": op, "status": "done", "state": state}, nil
}

// Refuses an operation a lookup has fenced.
func chefUnfenced(code initCheckout, actor chefActor, op string) error {
	fence, err := chefRead(code, actor, op+":fence")
	if err == nil && fence != nil {
		err = chefRefusal{"fenced", "A lookup answered for operation " + op + " before this request arrived, so it is fenced",
			"Decide afresh and use a new operation ID. A result row for " + op + " can still close it."}
	}
	return err
}
