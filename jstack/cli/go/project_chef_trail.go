package main

// Chiperus's decision trail and its lookups (specifications/jstack/api-contract.md, "Replay"). A trail row is a write
// of its own: `trail_append` carries its own request ID, which keys the write, and names the subject operation the
// row is about and its phase, which key the row. `lookup` answers one of Chiperus's operations without repeating it,
// and fences a key it finds planned or unknown, so a request lost in flight can never take effect after Chiperus has
// decided afresh. `read_trail` reads the trail at the plans branch's tip.

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
)

// Where a trail row goes: the protected plans checkout and branch, and the bound namespace and trail folder.
type chefDestination struct {
	Plans     initCheckout `json:"plans"`
	Ref       string       `json:"ref"`
	Project   string       `json:"project"`
	Namespace string       `json:"namespace"`
	Trail     string       `json:"trail"`
}

// Resolves the binding as the kitchen identity check does: the binding names this code checkout and the actor's
// kitchen, and its plans checkout is a registered, protected plans destination with its branch checked out.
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
		return none, chefRefusal{"wrong-kitchen", "The binding names kitchen " + scope.Project + ", not " + kitchen, chefGrantNext}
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
	events, err := eventLockOpen(code)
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

// Whether commit is on the branch at tip. Git's "no" is exit 1; anything else is an error to report, never a "no".
func chefOnBranch(ctx context.Context, plans initCheckout, commit, tip string) (bool, error) {
	err := initLandingRefGit(ctx, plans, "merge-base", "--is-ancestor", commit, tip).Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return false, nil
	}
	return err == nil, err
}

// One trail row as trail_append takes it, and as the operation record stores it.
type chefRow struct {
	Request   string `json:"request"`
	Operation string `json:"operation"`
	Phase     string `json:"phase"`
	Card      string `json:"card"`
	Decision  string `json:"decision"`
	Why       string `json:"why"`
	Evidence  string `json:"evidence"`
	Result    string `json:"result"`
}

func chefCheckRow(r chefRow) error {
	if !chefOperation.MatchString(r.Request) || !chefOperation.MatchString(r.Operation) {
		return chefRefusal{"bad-operation", "A request ID and an operation ID are each 1 to 128 letters, digits, dots, dashes or underscores", "Choose IDs of that form."}
	}
	if r.Card != "" && !chefCard.MatchString(r.Card) {
		return chefRefusal{"outside-grant", r.Card + " is not a card ID", "Name the card's ID, such as CHP-9, or leave card empty for the kitchen's own trail."}
	}
	planned := r.Phase == "planned"
	if (!planned && r.Phase != "result") || planned != (r.Result == "") {
		return chefRefusal{"bad-request", "phase is planned, with an empty result, or result, with the result", "Write the planned row before acting, and the result row after."}
	}
	for _, text := range []string{r.Decision, r.Why, r.Evidence} {
		if strings.TrimSpace(text) == "" {
			return chefRefusal{"bad-request", "decision, why and evidence each need words", "Say what was decided, why, and on what evidence."}
		}
	}
	return nil
}

// The trail file for a card, or the kitchen's own trail for none.
func chefTrailFile(dest chefDestination, card string) string {
	if card == "" {
		card = "kitchen"
	}
	return dest.Trail + "/" + card + ".tsv"
}

// The reply once a row's commit is on the branch, the same for the first answer and every repeat.
func chefRowDone(c chefCall, row chefRow, commit string) json.RawMessage {
	return chefDone(row.Request, c.key(row.Request), map[string]any{"row": map[string]string{"operation": row.Operation, "phase": row.Phase}, "commit": commit})
}

// One trail row, written by the Plans writer as one commit. A repeat of its request ID answers from the record: its
// receipt, open while a live process carries it, or recovered from the record alone. A new request is admitted under
// the plans and event log locks: the grant is checked again, then the writer's tip, the card and the row's key, then
// the record is created, exclusively, before the branch moves.
func chefTrailAppend(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var row chefRow
	if err := chefFields(input, &row, "request", "operation", "phase", "card", "decision", "why", "evidence", "result"); err != nil {
		return nil, err
	}
	if err := chefCheckRow(row); err != nil {
		return nil, err
	}
	key := c.key(row.Request)
	request, _ := json.Marshal(row)
	digest := opDigest(request)
	dir := opKitchenDir(c.code)
	answer := func(record *opRecord) (json.RawMessage, bool) {
		switch opReplay(record, digest, c.now) {
		case opAnswered:
			return record.Receipt, true
		case opOpen:
			return chefReply(row.Request, key, "open", map[string]any{}), true
		case opFenced:
			return chefRefused(row.Request, key, chefRefusal{"fenced", "A lookup fenced request " + row.Request + " before it arrived", "Decide afresh under a new request ID."}), true
		case opConflict:
			return chefRefused(row.Request, key, chefRefusal{"conflict", "Request " + row.Request + " already ran with other input", "Use a new request ID for a different row."}), true
		}
		return nil, false
	}
	record, err := opRead(dir, key)
	if err != nil {
		return nil, err
	}
	if reply, ok := answer(record); ok {
		return reply, nil
	}
	dest, err := chefAdmit(ctx, c.host, c.code, c.routes, c.actor.Kitchen)
	if err != nil {
		return nil, err
	}
	journal, unlock, err := chefLock(ctx, c.host, c.code, dest)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if record, err = opRead(dir, key); err != nil {
		return nil, err
	}
	if reply, ok := answer(record); ok {
		return reply, nil
	}
	if record == nil {
		// A new request: admitted under the grant it was verified under, and recorded before any effect, in one
		// exclusive create that a lookup's fence for the same key can't also win.
		if err := chefGranted(c, c.actor); err != nil {
			return nil, err
		}
		authority, _ := json.Marshal(c.actor)
		record = &opRecord{ID: key, Caller: "chiperus", Destination: c.kitchen(), Route: "trail_append", Request: request, Digest: digest,
			Authority: authority, Claim: opClaimNow(c.now)}
		created, err := opCreate(dir, *record)
		if err != nil {
			return nil, chefUnknown{err}
		}
		if !created {
			if record, err = opRead(dir, key); err != nil {
				return nil, err
			}
			if reply, ok := answer(record); ok {
				return reply, nil
			}
			return nil, errors.New("the operation record was created by another process and is not answerable")
		}
	}
	return chefCarryRow(ctx, c, dir, journal, dest, record)
}

// Carries a row's operation on from its record, under the plans and event log locks. A commit already on the branch
// finishes it, whatever the authority is now. Otherwise the effect needs the grant it was admitted under, a tip the
// writer made, the card and a row key no other request has used, and the record names the prepared commit before the
// branch moves. A refusal ends the operation with it, except a foreign commit, which a repeat tries again once the
// chef has adopted it.
func chefCarryRow(ctx context.Context, c chefCall, dir string, journal *os.Root, dest chefDestination, record *opRecord) (json.RawMessage, error) {
	if reply, done, err := chefFinishRow(ctx, c, dir, record, dest); err != nil || done {
		return reply, err
	}
	var row chefRow
	var admitted chefActor
	if json.Unmarshal(record.Request, &row) != nil || json.Unmarshal(record.Authority, &admitted) != nil {
		return nil, fmt.Errorf("operation record %s is unreadable", record.ID)
	}
	end := func(err error) (json.RawMessage, error) {
		var refused chefRefusal
		if errors.As(err, &refused) {
			return chefEndRow(dir, record, chefRefused(row.Request, record.ID, refused))
		}
		return nil, err
	}
	if err := chefGranted(c, admitted); err != nil {
		return end(err)
	}
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return nil, err
	}
	if err := initPlansWriterCheck(ctx, journal, dest.Plans, dest.Ref, tip); err != nil {
		return nil, err
	}
	prepared, err := chefPrepareRow(ctx, c, dest, tip, row, admitted)
	if err != nil {
		return end(err)
	}
	record.Expects = map[string]string{dest.Ref: tip}
	record.Effects = []opEffect{{Step: 1, Kind: "plans-commit", Target: dest.Plans.Root + " " + dest.Ref, Before: tip, After: prepared}}
	record.Claim = opClaimNow(c.now)
	if err := opReplace(dir, *record); err != nil {
		return nil, chefUnknown{err}
	}
	if err := initCommitProjectPublication(ctx, dest.Plans, dest.Ref, tip, prepared, journal, initCodeRefHold{}); err != nil {
		return nil, chefUnknown{err}
	}
	reply, done, err := chefFinishRow(ctx, c, dir, record, dest)
	if err == nil && !done {
		err = chefUnknown{errors.New("the trail commit is not on the plans branch after it moved")}
	}
	return reply, err
}

// Ends a row's operation with its receipt, which is also its outcome.
func chefEndRow(dir string, record *opRecord, reply json.RawMessage) (json.RawMessage, error) {
	record.Receipt, record.Outcome, record.Claim = reply, reply, nil
	if err := opReplace(dir, *record); err != nil {
		return nil, chefUnknown{err}
	}
	return reply, nil
}

// Finishes a row whose prepared commit is on the plans branch, from its record. It answers false when the commit is
// not there, and an error when Git cannot say.
func chefFinishRow(ctx context.Context, c chefCall, dir string, record *opRecord, dest chefDestination) (json.RawMessage, bool, error) {
	if len(record.Effects) == 0 {
		return nil, false, nil
	}
	prepared := record.Effects[0].After
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return nil, false, err
	}
	on, err := chefOnBranch(ctx, dest.Plans, prepared, tip)
	if err != nil || !on {
		return nil, false, err
	}
	var row chefRow
	if err := json.Unmarshal(record.Request, &row); err != nil {
		return nil, false, err
	}
	reply, err := chefEndRow(dir, record, chefRowDone(c, row, prepared))
	return reply, err == nil, err
}

// The commit that adds one row to its trail file at the tip. It is refused when the card is not in the bound
// namespace, the trail file is not a regular file, or another request already wrote the row's key.
func chefPrepareRow(ctx context.Context, c chefCall, dest chefDestination, tip string, row chefRow, actor chefActor) (string, error) {
	plans := dest.Plans
	if row.Card != "" {
		listed, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", "--name-only", tip, "--", dest.Namespace)
		if err != nil {
			return "", err
		}
		found := false
		for name := range strings.SplitSeq(listed, "\n") {
			rest, ok := strings.CutPrefix(name, dest.Namespace+"/")
			area, file, _ := strings.Cut(rest, "/")
			if ok && !chefReserved[area] && file == "cards/"+row.Card+".md" {
				found = true
				break
			}
		}
		if !found {
			return "", chefRefusal{"outside-grant", row.Card + " is not a card in this kitchen's plans", "Name a card of this kitchen, or leave card empty for the kitchen's own trail."}
		}
	}
	rows, err := chefTrailRows(ctx, c, dest, tip)
	if err != nil {
		return "", err
	}
	for _, r := range rows {
		if r.Operation == row.Operation && r.Phase == row.Phase {
			return "", chefRefusal{"conflict", "The trail already holds the " + row.Phase + " row for operation " + row.Operation + ", from request " + r.Request,
				"Write each decision's planned row and result row once, each under its own request ID."}
		}
	}
	file := chefTrailFile(dest, row.Card)
	entry, err := initLandingRefRead(ctx, plans, "ls-tree", tip, "--", file)
	if err != nil {
		return "", err
	}
	text := trailRequestHeader + "\n"
	if entry != "" {
		if !strings.HasPrefix(entry, "100644 blob ") {
			return "", chefRefusal{"bad-plans-path", file + " is not a regular trail file", "Move it aside in the plans checkout."}
		}
		if text, err = initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+file); err != nil {
			return "", err
		}
	}
	cells := []string{c.now.UTC().Format("2006-01-02T15:04:05+00:00"), row.Phase, row.Decision, row.Why, row.Evidence, row.Result, "", row.Operation, row.Request}
	for i, cell := range cells {
		cells[i] = trailEscape.Replace(cell)
	}
	tree, _, err := prepareProjectTree(ctx, plans, tip, file, text+strings.Join(cells, "\t")+"\n")
	if err != nil {
		return "", err
	}
	message := fmt.Sprintf("trail: %s %s %s\n\n%s\n\nPlans-Operation: %s\nPlans-Namespace: %s\nPlans-Actor: %s/%s generation %d\n",
		cmp.Or(row.Card, "kitchen"), row.Phase, row.Operation, strings.ReplaceAll(row.Decision, "\n", " "), c.key(row.Request), dest.Project,
		actor.Role, actor.Installation, actor.Generation)
	cmd := initLandingRefGit(ctx, plans, "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", tip, "-F", "-")
	cmd.Stdin = strings.NewReader(message)
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// One row as read_trail answers it.
type chefTrailRow struct {
	Request   string `json:"request"`
	Operation string `json:"operation"`
	Phase     string `json:"phase"`
	Card      string `json:"card"`
	Decision  string `json:"decision"`
	Why       string `json:"why"`
	Evidence  string `json:"evidence"`
	Result    string `json:"result"`
	Commit    string `json:"commit"`
	time      string
}

// Every row of the kitchen's trail at tip, read from Git's objects, never the checked-out files: each card's trail
// and the kitchen's own, in the order they were written. A row's commit is the one whose Plans-Operation trailer
// names its request.
func chefTrailRows(ctx context.Context, c chefCall, dest chefDestination, tip string) ([]chefTrailRow, error) {
	listed, err := initLandingRefRead(ctx, dest.Plans, "ls-tree", "-z", tip, "--", dest.Trail+"/")
	if err != nil {
		return nil, err
	}
	var rows []chefTrailRow
	for entry := range strings.SplitSeq(strings.TrimSuffix(listed, "\x00"), "\x00") {
		meta, name, ok := strings.Cut(entry, "\t")
		card, isTrail := strings.CutSuffix(path.Base(name), ".tsv")
		if !ok || !isTrail || (card != "kitchen" && !chefCard.MatchString(card)) {
			continue
		}
		if !strings.HasPrefix(meta, "100644 blob ") {
			return nil, chefRefusal{"bad-plans-path", name + " is not a regular trail file", "Move it aside in the plans checkout."}
		}
		text, err := initLandingRefRead(ctx, dest.Plans, "cat-file", "blob", tip+":"+name)
		if err != nil {
			return nil, err
		}
		if card == "kitchen" {
			card = ""
		}
		lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")
		for _, line := range lines[1:] {
			cells := strings.Split(line, "\t")
			for len(cells) < 9 {
				cells = append(cells, "")
			}
			for i, cell := range cells {
				cells[i] = trailUnescape.Replace(cell)
			}
			rows = append(rows, chefTrailRow{Request: cells[8], Operation: cells[7], Phase: cells[1], Card: card, Decision: cells[2],
				Why: cells[3], Evidence: cells[4], Result: cells[5], time: cells[0]})
		}
	}
	// The order rows were written in: by time, then by request, so two rows in one second keep one order.
	slices.SortStableFunc(rows, func(a, b chefTrailRow) int {
		return strings.Compare(a.time+"\x00"+a.Request, b.time+"\x00"+b.Request)
	})
	log, err := initLandingRefRead(ctx, dest.Plans, "log", "--format=%H%x00%(trailers:key=Plans-Operation,valueonly,separator=%x2C)", tip, "--", dest.Trail+"/")
	if err != nil {
		return nil, err
	}
	commits := map[string]string{}
	scan := bufio.NewScanner(strings.NewReader(log))
	for scan.Scan() {
		if hash, operation, ok := strings.Cut(scan.Text(), "\x00"); ok && operation != "" {
			commits[operation] = hash
		}
	}
	for i := range rows {
		if rows[i].Request != "" {
			rows[i].Commit = commits[c.key(rows[i].Request)]
		}
	}
	return rows, nil
}

// The trail at the plans branch's tip, newest first, for one card or, with an empty card, the whole kitchen. With
// unfinished, only the planned rows with no result row, oldest first. The cursor names the tip it read, so every
// page comes from one tip.
func chefReadTrail(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Card       string `json:"card"`
		After      string `json:"after"`
		Limit      int    `json:"limit"`
		Unfinished bool   `json:"unfinished"`
	}
	if err := chefFields(input, &req, "card", "after", "limit", "unfinished"); err != nil {
		return nil, err
	}
	badCursor := chefRefusal{"bad-request", "after is empty or a cursor from next, and limit is 1 to 100", "Send after as read_trail gave it in next."}
	if req.Limit < 1 || req.Limit > 100 || (req.Card != "" && !chefCard.MatchString(req.Card)) {
		return nil, badCursor
	}
	dest, err := chefAdmit(ctx, c.host, c.code, c.routes, c.actor.Kitchen)
	if err != nil {
		return nil, err
	}
	tip, offset := "", 0
	if req.After != "" {
		at, n, ok := strings.Cut(req.After, ":")
		if offset, err = strconv.Atoi(n); !ok || err != nil || offset < 0 || !initCommitID.MatchString(at) {
			return nil, badCursor
		}
		tip = at
	} else if tip, err = chefTip(ctx, dest); err != nil {
		return nil, err
	}
	rows, err := chefTrailRows(ctx, c, dest, tip)
	if err != nil {
		return nil, err
	}
	if req.Unfinished {
		rows = chefUnfinished(rows)
	} else {
		slices.Reverse(rows)
	}
	picked := []chefTrailRow{}
	for _, r := range rows {
		if req.Card == "" || r.Card == req.Card {
			picked = append(picked, r)
		}
	}
	page := picked[min(offset, len(picked)):min(offset+req.Limit, len(picked))]
	next := ""
	if offset+len(page) < len(picked) {
		next = tip + ":" + strconv.Itoa(offset+len(page))
	}
	return chefDone("", "", map[string]any{"tip": tip, "rows": page, "next": next}), nil
}

// The planned rows that have no result row for their operation, oldest first.
func chefUnfinished(rows []chefTrailRow) []chefTrailRow {
	closed := map[string]bool{}
	for _, r := range rows {
		if r.Phase == "result" {
			closed[r.Operation] = true
		}
	}
	var open []chefTrailRow
	for _, r := range rows {
		if r.Phase == "planned" && !closed[r.Operation] {
			open = append(open, r)
		}
	}
	return open
}

// What jstack knows of one of Chiperus's operations: done, with {state, id, receipt, outcome, fenced}. A key with no
// record is planned when the trail at the tip holds a planned row for it, and unknown otherwise, and either way the
// lookup fences it, under the event log lock, in one exclusive create. A record with no receipt and no live claim is
// recovered first, so the answer comes from what happened.
func chefLookup(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
	}
	if err := chefFields(input, &req, "operation"); err != nil {
		return nil, err
	}
	if !chefOperation.MatchString(req.Operation) {
		return nil, chefRefusal{"bad-operation", "An operation ID is 1 to 128 letters, digits, dots, dashes or underscores", "Look up an operation ID Chiperus chose."}
	}
	key, dir := c.key(req.Operation), opKitchenDir(c.code)
	dest, err := chefAdmit(ctx, c.host, c.code, c.routes, c.actor.Kitchen)
	if err != nil {
		return nil, err
	}
	record, err := opRead(dir, key)
	if err != nil {
		return nil, err
	}
	stranded := func(record *opRecord) bool {
		return record != nil && record.Receipt == nil && record.Route == "trail_append" && !record.Claim.live(c.now)
	}
	var unlock func()
	var journal *os.Root
	if stranded(record) {
		// Recovery takes the locks the operation needs, so it takes the plans lock first.
		journal, unlock, err = chefLock(ctx, c.host, c.code, dest)
	} else {
		var events *eventLog
		if events, err = eventLockOpen(c.code); err == nil {
			unlock = func() { events.Close() }
		}
	}
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := chefGranted(c, c.actor); err != nil {
		return nil, err
	}
	if record, err = opRead(dir, key); err != nil {
		return nil, err
	}
	if stranded(record) && journal != nil {
		if _, err := chefCarryRow(ctx, c, dir, journal, dest, record); err != nil {
			return nil, err
		}
	}
	state := ""
	if record == nil {
		tip, err := chefTip(ctx, dest)
		if err != nil {
			return nil, err
		}
		rows, err := chefTrailRows(ctx, c, dest, tip)
		if err != nil {
			return nil, err
		}
		state = "unknown"
		if slices.ContainsFunc(rows, func(r chefTrailRow) bool { return r.Phase == "planned" && r.Operation == req.Operation }) {
			state = "planned"
		}
		request, _ := json.Marshal(req)
		fence := opRecord{ID: key, Caller: "chiperus", Destination: c.kitchen(), Route: "fence", Request: request, Digest: opDigest(request), Receipt: json.RawMessage(`"fenced"`)}
		created, err := opCreate(dir, fence)
		if err != nil {
			return nil, err
		}
		if created {
			return chefDone(req.Operation, key, map[string]any{"state": state, "id": key, "receipt": nil, "outcome": nil, "fenced": true}), nil
		}
		// The request created its record first: answer its state.
		if record, err = opRead(dir, key); err != nil {
			return nil, err
		}
	}
	var receipt, outcome any
	switch {
	case record.Route == "fence":
		state, receipt = "fenced", record.Receipt
	case record.Receipt == nil:
		state = "open"
	case record.Outcome == nil:
		state, receipt = "accepted", record.Receipt
	default:
		state, receipt, outcome = "answered", record.Receipt, record.Outcome
	}
	return chefDone(req.Operation, key, map[string]any{"state": state, "id": key, "receipt": receipt, "outcome": outcome, "fenced": state == "fenced"}), nil
}
