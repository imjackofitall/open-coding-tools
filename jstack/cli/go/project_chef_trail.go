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
	"time"
)

// Where a trail row goes: the protected plans checkout and branch, and the bound namespace and trail folder.
type chefDestination struct {
	Plans     initCheckout `json:"plans"`
	Ref       string       `json:"ref"`
	Project   string       `json:"project"`
	Namespace string       `json:"namespace"`
	Trail     string       `json:"trail"`
}

// The kitchen's plans, as its live binding names them: the bound plans checkout, with its branch checked out, the
// namespace's folder in it and the trail folder kitchen.config's [paths.shared] trail resolves to. The binding was
// verified whole when the request was, by kitchenResolve; a binding not yet live leaves the old in-repo board the
// kitchen's records, so Chiperus's routes refuse it.
func chefPlans(ctx context.Context, c chefCall) (chefDestination, error) {
	var none chefDestination
	b := c.binding.Binding
	if c.binding.State != bindingLive {
		return none, chefRefusal{"not-live", "The kitchen's binding is " + c.binding.State + ": its plans are not yet the kitchen's records",
			"Finish the cutover with jstack plans cutover, then start Chiperus again."}
	}
	where, err := plansWhere(ctx, c.code, c.account)
	if err != nil {
		return none, err
	}
	trail, err := filepath.Rel(b.PlansRoot, where.Shared["trail"])
	if where.Shared["trail"] == "" || err != nil || !filepath.IsLocal(trail) {
		return none, chefRefusal{"no-trail", "kitchen.config sets no [paths.shared] trail inside the plans checkout", "Add trail = \".plans/trail\" under [paths.shared] in kitchen.config."}
	}
	plans, err := initIdentity(b.PlansRoot)
	if err != nil || plans.Root != b.PlansRoot || plans.Worktree != plans.Root {
		return none, chefRefusal{"no-plans", "The bound plans checkout is not the root of its own checkout", "Ask the chef to sign the binding again."}
	}
	if err := initCheckLandingCheckoutBranch(ctx, plans, b.PlansBranch); err != nil {
		return none, chefRefusal{"no-plans", "The plans checkout does not have its plans branch checked out", "Check out " + b.PlansBranch + " in the plans checkout."}
	}
	return chefDestination{plans, b.PlansBranch, b.Kitchen, ".plans/" + b.Namespace, filepath.ToSlash(trail)}, nil
}

// The plans lock, then the publication journal with any unconfirmed commit finished or undone, then the event log
// lock: the architecture's order. Then every stranded Plans writer operation is recovered, as the chef's writer does,
// before the trail checks the writer's tip. The returned function releases all three locks.
func chefLock(ctx context.Context, c chefCall, dest chefDestination) (*os.Root, func(), error) {
	plans, err := initCheckoutLock(dest.Plans, syscall.LOCK_EX)
	if err != nil {
		return nil, nil, err
	}
	journal, err := initOpenProjectPublishJournal(ctx, c.host, dest.Plans, dest.Ref)
	if err != nil {
		plans.Close()
		return nil, nil, err
	}
	events, err := eventLockOpen(c.code)
	if err != nil {
		journal.Close()
		plans.Close()
		return nil, nil, err
	}
	unlock := func() { events.Close(); journal.Close(); plans.Close() }
	w := plansWriter{place: chefPlace{ctx, c.code, c.account, c.host}, host: c.host, apply: installedPlansApply(c.host)}
	if err := w.recoverStranded(c.binding, dest.Plans, journal, events, c.now); err != nil {
		unlock()
		return nil, nil, err
	}
	return journal, unlock, nil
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
	if c.op != row.Request {
		return nil, chefRefusal{"bad-request", "A trail_append's envelope names the row's request ID as its operation", "Sign the row with operation set to its request ID."}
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
	dest, err := chefPlans(ctx, c)
	if err != nil {
		return nil, err
	}
	journal, unlock, err := chefLock(ctx, c, dest)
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
		// A new request: admitted under the grant and binding it was verified under, and recorded before any
		// effect, in one exclusive create that a lookup's fence for the same key can't also win. The record's
		// authority pins both, so every later step checks them again.
		if err := chefGranted(ctx, c, c.actor); err != nil {
			return nil, err
		}
		authority, _ := json.Marshal(c.actor)
		record = &opRecord{ID: key, Caller: "chiperus", Destination: c.kitchen(), Route: "trail_append", Request: request, Digest: digest,
			Authority: authority, Claim: opClaimNow(c.now)}
		created, err := opCreate(dir, *record)
		if err != nil {
			return nil, chefUnknown{err}
		}
		crashPoint("chiperus-recorded")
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
		if refused, ok := chefAsRefusal(err); ok {
			return chefEndRow(dir, record, chefRefused(row.Request, record.ID, refused))
		}
		return nil, err
	}
	if err := chefGranted(ctx, c, admitted); err != nil {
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
// namespace, by the namespace's one layout, the trail file is not a regular file, or another request already wrote
// the row's key.
func chefPrepareRow(ctx context.Context, c chefCall, dest chefDestination, tip string, row chefRow, actor chefActor) (string, error) {
	plans := dest.Plans
	if row.Card != "" {
		layout, err := chefNamespaceLayout(ctx, dest, tip)
		if err != nil {
			return "", err
		}
		if !layout.Cards[row.Card] {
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
		text = chefTrailUpgrade(text)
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
	at        time.Time
}

// The trail's escapes, removed, so any backslash left is one no writer makes.
var chefKnownEscapes = strings.NewReplacer(`\\`, "", `\t`, "", `\n`, "", `\r`, "")

// The bound namespace's one layout at tip, which adoption checks and trail_append finds cards by: either the
// namespace is one area, with README.md and cards/ directly in it, or each folder with a README.md or cards/ that is
// not a reserved one or the trail is an area. A namespace that mixes the two is refused. Cards holds every card ID
// the layout reaches.
type chefLayout struct {
	Pilot bool
	Areas map[string]bool
	Cards map[string]bool
}

func chefNamespaceLayout(ctx context.Context, dest chefDestination, tip string) (chefLayout, error) {
	listed, err := initLandingRefRead(ctx, dest.Plans, "ls-tree", "-r", "-z", "--name-only", tip, "--", dest.Namespace+"/")
	if err != nil {
		return chefLayout{}, err
	}
	l := chefLayout{Areas: map[string]bool{}, Cards: map[string]bool{}}
	direct, inAreas := map[string]bool{}, map[string]bool{}
	for name := range strings.SplitSeq(strings.TrimSuffix(listed, "\x00"), "\x00") {
		rel, ok := strings.CutPrefix(name, dest.Namespace+"/")
		first, rest, nested := strings.Cut(rel, "/")
		switch {
		case !ok || strings.HasPrefix(name, dest.Trail+"/"):
		case rel == "README.md" || (nested && first == "cards"):
			l.Pilot = true
			if card, ok := strings.CutSuffix(rest, ".md"); ok && first == "cards" && chefCard.MatchString(card) {
				direct[card] = true
			}
		case nested && !chefReserved[first] && (rest == "README.md" || strings.HasPrefix(rest, "cards/")):
			l.Areas[first] = true
			if card, ok := strings.CutSuffix(strings.TrimPrefix(rest, "cards/"), ".md"); ok && rest != "README.md" && chefCard.MatchString(card) {
				inAreas[card] = true
			}
		}
	}
	if l.Pilot && len(l.Areas) > 0 {
		return l, chefRecordsBroken(tip, "the namespace holds cards both directly and in areas")
	}
	l.Cards = inAreas
	if l.Pilot {
		l.Cards = direct
	}
	return l, nil
}

func chefRecordsBroken(tip, why string) error {
	return chefRefusal{"records-broken", "The kitchen's records at " + tip + " do not pass: " + why, "Fix the records with a commit, then adopt that commit."}
}

var chefTrailHeaders = map[string]int{trailOldHeader: 6, trailSliceHeader: 7, trailHeader: 8, trailRequestHeader: 9}

// A trail file under an older header, its rows already checked, gains the request header, each row padded with
// empty cells, so a new nine-column row matches the header it sits under.
func chefTrailUpgrade(text string) string {
	header, rest, _ := strings.Cut(text, "\n")
	pad := chefTrailHeaders[trailRequestHeader] - chefTrailHeaders[header]
	if pad == 0 {
		return text
	}
	var b strings.Builder
	b.WriteString(trailRequestHeader + "\n")
	for line := range strings.SplitSeq(rest, "\n") {
		if line != "" {
			b.WriteString(line + strings.Repeat("\t", pad) + "\n")
		}
	}
	return b.String()
}

// One trail file's rows, checked whole: a known header, then rows of exactly its columns, each escape a known one,
// each time a full timestamp with its zone, and each row the broker wrote a planned or result row with a valid
// operation and request.
func chefParseTrail(name, card, text string) ([]chefTrailRow, error) {
	broken := func(line int, why string) error {
		return chefRefusal{"records-broken", fmt.Sprintf("%s line %d %s", name, line, why), "Fix the trail file with a commit, then adopt that commit."}
	}
	lines := strings.Split(text, "\n")
	if lines[len(lines)-1] != "" {
		return nil, broken(len(lines), "does not end with a newline")
	}
	columns, ok := chefTrailHeaders[lines[0]]
	if !ok {
		return nil, broken(1, "is not a trail header")
	}
	var rows []chefTrailRow
	for i, line := range lines[1 : len(lines)-1] {
		cells := strings.Split(line, "\t")
		if len(cells) != columns {
			return nil, broken(i+2, fmt.Sprintf("has %d columns, not %d", len(cells), columns))
		}
		for j, cell := range cells {
			if strings.Contains(chefKnownEscapes.Replace(cell), `\`) {
				return nil, broken(i+2, "has an unknown escape")
			}
			cells[j] = trailUnescape.Replace(cell)
		}
		at, err := time.Parse(time.RFC3339, cells[0])
		if err != nil {
			return nil, broken(i+2, "has no full timestamp with its zone")
		}
		for len(cells) < 9 {
			cells = append(cells, "")
		}
		r := chefTrailRow{Request: cells[8], Operation: cells[7], Phase: cells[1], Card: card, Decision: cells[2],
			Why: cells[3], Evidence: cells[4], Result: cells[5], at: at}
		if r.Request != "" && chefCheckRow(chefRow{r.Request, r.Operation, r.Phase, card, r.Decision, r.Why, r.Evidence, r.Result}) != nil {
			return nil, broken(i+2, "is not a whole planned or result row")
		}
		rows = append(rows, r)
	}
	return rows, nil
}

// Every row of the kitchen's trail at tip, read from Git's objects, never the checked-out files: each card's trail
// and the kitchen's own, checked whole, in the order they were written.
func chefTrailFiles(ctx context.Context, dest chefDestination, tip string) ([]chefTrailRow, error) {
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
		file, err := chefParseTrail(name, card, text)
		if err != nil {
			return nil, err
		}
		rows = append(rows, file...)
	}
	// The order rows were written in: by time, then by request, so two rows in one second keep one order.
	slices.SortStableFunc(rows, func(a, b chefTrailRow) int {
		return cmp.Or(a.at.Compare(b.at), strings.Compare(a.Request, b.Request))
	})
	return rows, nil
}

// The kitchen's trail at tip, with each row's commit: the one whose Plans-Operation trailer names its request.
func chefTrailRows(ctx context.Context, c chefCall, dest chefDestination, tip string) ([]chefTrailRow, error) {
	rows, err := chefTrailFiles(ctx, dest, tip)
	if err != nil {
		return nil, err
	}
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
// unfinished, only the planned rows with no result row, oldest first. The cursor names the tip it read, the offset
// into it and the read it pages, so every page comes from one tip of the bound branch and one read.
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
	badCursor := chefRefusal{"bad-request", "after is empty or a cursor from this read's next, and limit is 1 to 100", "Send after as read_trail gave it in next, with the same card and unfinished."}
	if req.Limit < 1 || req.Limit > 100 || (req.Card != "" && !chefCard.MatchString(req.Card)) {
		return nil, badCursor
	}
	dest, err := chefPlans(ctx, c)
	if err != nil {
		return nil, err
	}
	scope := cmp.Or(req.Card, "kitchen") + "/all"
	if req.Unfinished {
		scope = cmp.Or(req.Card, "kitchen") + "/unfinished"
	}
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return nil, err
	}
	offset := 0
	if req.After != "" {
		parts := strings.Split(req.After, ":")
		if len(parts) != 3 || parts[2] != scope || !initCommitID.MatchString(parts[0]) {
			return nil, badCursor
		}
		if offset, err = strconv.Atoi(parts[1]); err != nil || offset < 1 {
			return nil, badCursor
		}
		// The cursor's tip must be a commit of the bound plans branch, at its tip or behind it.
		if _, err := initLandingRefRead(ctx, dest.Plans, "cat-file", "-e", parts[0]+"^{commit}"); err != nil {
			return nil, badCursor
		}
		on, err := chefOnBranch(ctx, dest.Plans, parts[0], tip)
		if err != nil {
			return nil, err
		}
		if !on {
			return nil, badCursor
		}
		tip = parts[0]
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
	if offset > len(picked) {
		return nil, badCursor
	}
	page := picked[offset : offset+min(req.Limit, len(picked)-offset)]
	next := ""
	if end := offset + len(page); end < len(picked) {
		next = tip + ":" + strconv.Itoa(end) + ":" + scope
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
	if c.op != req.Operation {
		return nil, chefRefusal{"bad-request", "A lookup's envelope names the operation it looks up", "Sign the lookup with operation set to the operation ID."}
	}
	key, dir := c.key(req.Operation), opKitchenDir(c.code)
	dest, err := chefPlans(ctx, c)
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
		journal, unlock, err = chefLock(ctx, c, dest)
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
	if err := chefGranted(ctx, c, c.actor); err != nil {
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
