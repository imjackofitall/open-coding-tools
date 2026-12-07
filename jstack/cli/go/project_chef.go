package main

// Chiperus's level-1 routes in the owner's installed broker. Chipolata's executive chef mode runs
// `jstack __project-chef ROUTE` from the installation with one JSON request on stdin. The request's root is mapped to
// its signed installation record by Git identity, so a kitchen's checkout never supplies the program that admits it,
// and every answer comes from the installation's own adapter under a controlled environment.
//
//	kitchen {root}                                                    the kitchen report, and what stops a start
//	trail   {root, operation, trail, phase, decision, why, evidence, result}
//	                                                                  one trail row, one commit on the plans branch
//	lookup  {root, operation}                                         planned, open, done or unknown
//	record  {root, record}                                            get_record: the operation record by its ID
//	push    {root}                                                    sends unacknowledged notifications
//
// Exit 0 answers one JSON object. Exit 3 is a refusal that changed nothing: {status: refused, code, reason, next}.
// Exit 2 could not finish: {status: failed, code, reason, next}, where outcome-unknown means a write may have been
// made, and repeating the same operation ID finishes or reports it.

import (
	"bytes"
	"context"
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
		err = chefRefusal{"bad-route", "Name one route: kitchen, trail, lookup, record or push", "Run jstack __project-chef ROUTE with one JSON request on stdin."}
	}
	if err == nil {
		var input []byte
		input, err = io.ReadAll(io.LimitReader(os.Stdin, projectChefInput+1))
		if err == nil && len(input) > projectChefInput {
			err = chefRefusal{"bad-request", "The request exceeds 64 KiB", "Send a smaller request."}
		}
		if err == nil {
			ctx, stop := context.WithTimeout(context.Background(), projectChefTimeout)
			reply, err = execProjectChef(ctx, host, args[0], input)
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

func execProjectChef(ctx context.Context, host initHost, route string, input []byte) (any, error) {
	keys := map[string][]string{
		"kitchen": {"root"},
		"trail":   {"root", "operation", "trail", "phase", "decision", "why", "evidence", "result"},
		"lookup":  {"root", "operation"},
		"record":  {"root", "record"},
		"push":    {"root"},
	}[route]
	if keys == nil {
		return nil, chefRefusal{"bad-route", "No route " + route, "Use kitchen, trail, lookup, record or push."}
	}
	req, err := chefRequest(input, keys...)
	if err != nil {
		return nil, err
	}
	code, routes, err := chefInstallation(host, req["root"])
	if err != nil {
		return nil, err
	}
	switch route {
	case "kitchen":
		var report json.RawMessage
		err := chefAdapter(ctx, host, "chef-kitchen", nil, &report, routes)
		return report, err
	case "trail":
		return chefTrail(ctx, host, code, routes, req)
	case "lookup":
		return chefLookup(code, req["operation"])
	case "record":
		return chefRecord(code, req["record"])
	default:
		var sent json.RawMessage
		err := chefAdapter(ctx, host, "chef-push", chefPaneEnv(), &sent, routes, filepath.Join(host.Home, ".chipolata-sessions"))
		return sent, err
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

// Only the pane host's coordinates pass to the adapter, for push delivery.
func chefPaneEnv() []string {
	var env []string
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "NODETERM_") {
			env = append(env, kv)
		}
	}
	return env
}

func chefAdapter(ctx context.Context, host initHost, verb string, env []string, out any, args ...string) error {
	cmd, err := installedProjectCommand(ctx, host, append([]string{verb}, args...)...)
	if err != nil {
		return err
	}
	cmd.Env = append(cmd.Env, env...)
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

// The kitchen's records, in its main checkout's Git folder, which no station or sandbox reaches.
func chefRecords(code initCheckout) string { return filepath.Join(code.Common, "jstack", "operations") }

func chefRecordPath(code initCheckout, id string) string {
	sum := sha256.Sum256([]byte(id))
	return filepath.Join(chefRecords(code), hex.EncodeToString(sum[:])+".json")
}

// An operation record: an action's own, or one trail row's, whose ID is the operation ID and planned or result.
type chefRecordFile struct {
	ID        string          `json:"id"`
	Operation string          `json:"operation"`
	Route     string          `json:"route"`
	Actor     string          `json:"actor"`
	Digest    string          `json:"digest"`
	Base      string          `json:"base,omitempty"`
	Prepared  string          `json:"prepared,omitempty"`
	Reply     json.RawMessage `json:"reply,omitempty"`
}

func chefRead(code initCheckout, id string) (*chefRecordFile, error) {
	data, err := os.ReadFile(chefRecordPath(code, id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var record chefRecordFile
	if err := json.Unmarshal(data, &record); err != nil || record.ID != id {
		return nil, fmt.Errorf("operation record %s is unreadable", id)
	}
	return &record, nil
}

func chefWrite(code initCheckout, record chefRecordFile) error {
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
	return os.Rename(tmp.Name(), chefRecordPath(code, record.ID))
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

type chefTrailScope struct {
	Code      string `json:"code"`
	Plans     string `json:"plans"`
	Project   string `json:"project"`
	Namespace string `json:"namespace"`
	Trail     string `json:"trail"`
}

// One trail row, written by the Plans writer: the binding resolved and the card found in the bound namespace, then
// under the plans lock the authority checked again, the operation record written, and one commit moved onto the
// plans branch with its record of base and prepared commit, so a repeat finishes or returns it.
func chefTrail(ctx context.Context, host initHost, code initCheckout, routes string, req map[string]string) (any, error) {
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

	var scope chefTrailScope
	admit := func() (chefTrailScope, error) {
		var s chefTrailScope
		err := chefAdapter(ctx, host, "chef-trail", nil, &s, routes)
		if err == nil && s.Code != code.Root {
			err = chefRefusal{"no-grant", "The binding names a different code checkout", "Ask the chef to sign this checkout's binding again."}
		}
		return s, err
	}
	scope, err := admit()
	if err != nil {
		return nil, err
	}
	var destination struct {
		State       string
		Destination struct{ Kind, Root, Common, Device, Inode, Ref string }
	}
	if err := chefAdapter(ctx, host, "destination", nil, &destination, scope.Plans, filepath.Dir(host.Grants)); err != nil {
		return nil, err
	}
	d := destination.Destination
	plans, err := initIdentity(scope.Plans)
	if err != nil || destination.State != "protected" || d.Kind != "plans" || d.Root != scope.Plans || plans.Root != scope.Plans ||
		plans.Worktree != plans.Root || d.Common != plans.Common || d.Device != fmt.Sprint(plans.Device) || d.Inode != fmt.Sprint(plans.Inode) {
		return nil, chefRefusal{"no-plans", "The bound plans checkout is not a registered, protected plans destination", "Ask the chef to register the plans checkout as a protected destination."}
	}

	lock, err := initCheckoutLock(plans, syscall.LOCK_EX)
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	if err := initCheckLandingCheckoutBranch(ctx, plans, d.Ref); err != nil {
		return nil, chefRefusal{"no-plans", "The plans checkout does not have its plans branch checked out", "Check out " + d.Ref + " in the plans checkout."}
	}
	if again, err := admit(); err != nil {
		return nil, err
	} else if again != scope {
		return nil, chefRefusal{"no-grant", "The binding changed while the row was being written", "Retry with the same operation ID."}
	}
	journal, err := initOpenProjectPublishJournal(ctx, host, plans, d.Ref)
	if err != nil {
		return nil, err
	}
	defer journal.Close()
	events, err := chefEventLock(code)
	if err != nil {
		return nil, err
	}
	defer events.Close()

	record, err := chefRead(code, id)
	if err != nil {
		return nil, err
	}
	if record != nil && record.Digest != digest {
		return nil, chefRefusal{"operation-conflict", "Operation " + op + " already wrote its " + row + " row with other words", "Use a new operation ID for a different decision."}
	}
	if record != nil && record.Reply != nil {
		return record.Reply, nil
	}
	// A fenced key takes no new planned row, since its caller has decided afresh. Its result row still lands, so the
	// trail can close the decision as never sent.
	if record == nil && row == "planned" {
		if err := chefUnfenced(code, op); err != nil {
			return nil, err
		}
	}
	tip, err := initLandingRefRead(ctx, plans, "show-ref", "--verify", "--hash", "--", d.Ref)
	if err != nil {
		return nil, err
	}
	tip = strings.TrimSpace(tip)
	reply := func(commit string) (json.RawMessage, error) {
		data, _ := json.Marshal(map[string]any{"operation": op, "status": "done", "result": map[string]string{"trail": trail, "row": row, "commit": commit}})
		record.Reply = data
		if err := chefWrite(code, *record); err != nil {
			return nil, chefUnknown{err}
		}
		return data, nil
	}
	if record != nil && record.Prepared != "" && initLandingRefGit(ctx, plans, "merge-base", "--is-ancestor", record.Prepared, tip).Run() == nil {
		return reply(record.Prepared)
	}
	// The commit is prepared before the record is written, so a refusal changes nothing. Once the record names it, a
	// failure is answered by repeating the same operation ID.
	candidate, err := chefPrepareRow(ctx, plans, tip, scope, trail, op, row, req)
	if err != nil {
		return nil, err
	}
	if record == nil {
		record = &chefRecordFile{ID: id, Operation: op, Route: "trail", Actor: "executive-chef", Digest: digest}
	}
	record.Base, record.Prepared = tip, candidate
	if err := chefWrite(code, *record); err != nil {
		return nil, chefUnknown{err}
	}
	if err := initCommitProjectPublication(ctx, plans, d.Ref, tip, candidate, journal, initCodeRefHold{}); err != nil {
		return nil, chefUnknown{err}
	}
	return reply(candidate)
}

// The commit that adds one row to the trail file at the tip, refused when the card is not in the bound namespace or
// the trail file is not a regular file.
func chefPrepareRow(ctx context.Context, plans initCheckout, tip string, scope chefTrailScope, trail, op, row string, req map[string]string) (string, error) {
	if trail != "kitchen" {
		listed, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", "--name-only", tip, "--", scope.Namespace)
		if err != nil {
			return "", err
		}
		found := false
		for _, name := range strings.Split(listed, "\n") {
			rest, ok := strings.CutPrefix(name, scope.Namespace+"/")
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
	path := scope.Trail + "/" + trail + ".tsv"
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
	message := fmt.Sprintf("trail: %s %s %s\n\n%s\n\nPlans-Operation: %s:%s\nPlans-Namespace: %s\nPlans-Actor: executive-chef\n",
		trail, row, op, strings.ReplaceAll(req["decision"], "\n", " "), op, row, scope.Project)
	cmd := initLandingRefGit(ctx, plans, "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", tip, "-F", "-")
	cmd.Stdin = strings.NewReader(message)
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// What jstack knows of an operation, in the replay table's states: answered with its reply once its action has one,
// open while its action's record has none, planned while only its planned trail row exists, and unknown when nothing
// has that ID. Answering planned or unknown fences the key, under the event lock, so a request for it lost in
// flight is refused when it arrives.
func chefLookup(code initCheckout, op string) (any, error) {
	if !chefOperation.MatchString(op) {
		return nil, chefRefusal{"bad-operation", "An operation ID is 1 to 128 letters, digits, dots, dashes or underscores", "Look up an operation ID Chiperus chose."}
	}
	events, err := chefEventLock(code)
	if err != nil {
		return nil, err
	}
	defer events.Close()
	answer := func(state string) map[string]any {
		return map[string]any{"operation": op, "status": "done", "state": state}
	}
	action, err := chefRead(code, op)
	if err != nil {
		return nil, err
	}
	if action != nil && action.Reply != nil {
		reply := answer("answered")
		reply["reply"] = action.Reply
		return reply, nil
	}
	if action != nil {
		return answer("open"), nil
	}
	planned, err := chefRead(code, op+":planned")
	if err != nil {
		return nil, err
	}
	state := "unknown"
	if planned != nil && planned.Reply != nil {
		state = "planned"
	}
	fence := chefRecordFile{ID: op + ":fence", Operation: op, Route: "lookup", Actor: "executive-chef"}
	if fenced, err := chefRead(code, fence.ID); err != nil || fenced != nil {
		return answer(state), err
	}
	return answer(state), chefWrite(code, fence)
}

// Refuses an operation a lookup has fenced.
func chefUnfenced(code initCheckout, op string) error {
	fence, err := chefRead(code, op+":fence")
	if err == nil && fence != nil {
		err = chefRefusal{"fenced", "A lookup answered for operation " + op + " before this request arrived, so it is fenced",
			"Decide afresh and use a new operation ID. A result row for " + op + " can still close it."}
	}
	return err
}

// Records an action's operation before it acts, the first step of every action route, under the event lock. A
// repeat returns the existing record, whose reply the caller returns if it has one; other words under the same ID
// are a conflict; a fenced key is refused.
func chefBegin(code initCheckout, op, route, digest string) (*chefRecordFile, error) {
	record, err := chefRead(code, op)
	if err != nil {
		return nil, err
	}
	if record != nil && record.Digest != digest {
		return nil, chefRefusal{"operation-conflict", "Operation " + op + " already ran with other input", "Use a new operation ID for a different request."}
	}
	if record != nil {
		return record, nil
	}
	if err := chefUnfenced(code, op); err != nil {
		return nil, err
	}
	record = &chefRecordFile{ID: op, Operation: op, Route: route, Actor: "executive-chef", Digest: digest}
	return record, chefWrite(code, *record)
}

// get_record: an operation record by its ID, an action's operation ID or a trail row's operation:planned or
// operation:result. An ID that never arrived says so.
func chefRecord(code initCheckout, id string) (any, error) {
	op, row, _ := strings.Cut(id, ":")
	if !chefOperation.MatchString(op) || (row != "" && row != "planned" && row != "result") {
		return nil, chefRefusal{"bad-record", "A record ID is an operation ID, optionally followed by :planned or :result", "Ask for a record an event or a trail row names."}
	}
	record, err := chefRead(code, id)
	if err != nil {
		return nil, err
	}
	if record == nil {
		return map[string]string{"record": id, "state": "unknown", "reason": "jstack has no record with this ID"}, nil
	}
	return record, nil
}
