package main

// The Plans writer's typed calls (specifications/jstack/plans.md, "The Plans writer"), as the chef's signed
// `jstack plans write`, and the core the cutover's copy uses too. One call is one operation and one commit on the plans
// branch. Under the plans lock the writer recovers its journal, refuses a tip it did not make, reads every record the
// call names from the branch tip (never the checked-out files), checks each named version, works the records out with
// the card library's rules, checks every path, and moves the branch in one compare-and-swap, its commit point, passed
// under the event log lock with a `card` event for each record. The checked-out files follow the branch path by path.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

// One typed mutation, as jstack/cli/CONTRACT.md "plans write" sets out. card is a card ID for kind card, and the new
// card's {area, title, kind, body} for kind create. Kind plan is publish_cards' own, never the chef's: key, plan, and
// card's ID with its version, or the area of a new card.
type plansMutation struct {
	Kind    string            `json:"kind"`
	Card    json.RawMessage   `json:"card,omitempty"`
	Version string            `json:"version,omitempty"`
	By      string            `json:"by"`
	Actions []json.RawMessage `json:"actions,omitempty"`
	Key     string            `json:"key,omitempty"`
	Area    string            `json:"area,omitempty"`
	Plan    map[string]any    `json:"plan"`
}

type plansWriteRequest struct {
	Mutations []plansMutation `json:"mutations"`
}

// One record a call writes, as a path in the plans repository and its new bytes. Key is the publish_cards key of a
// card a plan wrote.
type plansFile struct {
	Path    string `json:"path"`
	Text    string `json:"text"`
	Kind    string `json:"kind"`
	Subject string `json:"subject"`
	Outcome string `json:"outcome"`
	Key     string `json:"key,omitempty"`
	// Delete removes the record: a cutover copy again replaces its earlier copy whole.
	Delete bool `json:"-"`
}

// A kitchen's plans as a writer reaches them: the place the verb runs, the host whose owner account holds the plans
// journal, and the card rules, which run in TypeScript (jstack/cli/plans-apply.ts). actor is who the card rules act
// as: empty for the chef's signed writes, or jstack, chef (Chiperus) or agent (a cook) for the broker's own writes.
type plansWriter struct {
	place chefPlace
	host  initHost
	apply func(ctx context.Context, call []byte) ([]byte, error)
	actor string
}

// The installed card rules, run by the installed Bun under a controlled environment.
func installedPlansApply(host initHost) func(context.Context, []byte) ([]byte, error) {
	return func(ctx context.Context, call []byte) ([]byte, error) {
		cmd, err := installedProjectCommand(ctx, host, "plans-apply")
		if err != nil {
			return nil, err
		}
		cmd.Stdin = bytes.NewReader(call)
		return cmd.Output()
	}
}

// The plans of a kitchen whose binding names them, with the plans lock held and the journal open, its unconfirmed
// commit finished, and every stranded Plans writer operation recovered first, so a call never starts at a tip an
// earlier call moved but did not record. The binding is read without being resolved: a route's own preparation
// checks its authority, so a recovery past a commit point still finishes after a revocation.
func (w plansWriter) locked(now time.Time, fn func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error)) (opReply, error) {
	b, err := bindingRead(w.place.code)
	if err != nil {
		return opReply{}, refuse("bad-binding", err.Error(), "Sign the binding again with jstack binding sign.")
	}
	if b == nil {
		return opReply{}, refuse("not-a-kitchen", w.place.code.Root+" has no binding", "Sign one with jstack binding sign in the kitchen's main checkout.")
	}
	plans, err := initIdentity(b.Binding.PlansRoot)
	if err != nil || plans.Root != b.Binding.PlansRoot || codeIdentity(plans) != b.Binding.PlansIdentity {
		return opReply{}, refuse("bad-plans", "The bound plans checkout is not the one the binding names", "Restore the plans checkout, or sign a new binding.")
	}
	lock, err := initCheckoutLock(plans, syscall.LOCK_EX)
	if err != nil {
		return opReply{}, err
	}
	defer lock.Close()
	journal, err := initOpenProjectPublishJournal(w.place.ctx, w.host, plans, b.Binding.PlansBranch)
	if err != nil {
		return opReply{}, err
	}
	defer journal.Close()
	log, err := eventLockOpen(w.place.code)
	if err != nil {
		return opReply{}, err
	}
	err = w.recoverStranded(b, plans, journal, log, now)
	log.Close()
	if err != nil {
		return opReply{}, err
	}
	return fn(b, plans, journal)
}

// Recovers every stranded Plans writer operation of the kitchen, under the plans lock with the journal open and the
// event log lock held. Every writer of the plans branch, the chef's and Chiperus's trail, runs it before it checks the
// writer's tip, so a chef call stopped after its compare-and-swap and before its tip was recorded is finished, never
// taken for a foreign commit.
//
// Requirement: PLANS-2 Every plans writer finishes a stopped chef call before it checks the writer's tip
// The chef's writer and Chiperus's trail SHALL each recover the kitchen's stranded Plans writer operations under the
// plans lock before they compare the branch tip with the writer's recorded tip, so a chef call that moved the branch
// and stopped is finished by whichever writer comes next, and MUST NOT be refused as a foreign commit.
// Scenario: WHEN the chef's writer dies after its compare-and-swap and trail_append is the next call THEN the chef's
// call is finished from its record and the trail row lands on top of it.
// Relied on: PLANS-2 trail_append, first after the chef's writer died past its compare-and-swap, finishes that call and writes its row
func (w plansWriter) recoverStranded(b *bindingFile, plans initCheckout, journal *os.Root, log *eventLog, now time.Time) error {
	probe := chefRoute{Records: opKitchenDir(w.place.code), Stranded: func(rec opRecord) (chefRoute, bool) { return w.plansRoute(rec, b, plans, journal) }}
	return chefRecoverStranded(probe, log, now)
}

// The route of a stranded Plans writer operation, built from its record under the plans lock.
func (w plansWriter) plansRoute(rec opRecord, b *bindingFile, plans initCheckout, journal *os.Root) (chefRoute, bool) {
	var r chefRoute
	switch rec.Route {
	case "plans write":
		r = w.writeRoute(b, plans, journal)
	case "plans adopt":
		r = w.adoptRoute(b, plans, journal)
	case "plans cutover":
		var req cutoverRequest
		if json.Unmarshal(rec.Request, &req) != nil || req.Step != "copy" {
			return chefRoute{}, false
		}
		r = w.copyRoute(b, plans, journal, req)
	case "plans publish":
		r = w.publishRoute(b, plans, journal, nil)
	default:
		return chefRoute{}, false
	}
	r.Stranded = nil
	return r, r.Destination == rec.Destination
}

// jstack plans write: the chef's signed typed call, from the CLI or the kitchen display.
func (w plansWriter) write(signed []byte, now time.Time) (opReply, error) {
	e, err := chefSigned(w.place.code, signed, "plans write", now)
	if err != nil {
		return opReply{}, err
	}
	return w.locked(now, func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error) {
		return chefRun(w.writeRoute(b, plans, journal), signed, e, now)
	})
}

// __project-publish in a live kitchen: one Plans writer call that commits a publication's card and menu, its files
// worked out by the installed planner at the tip. A recovery before its commit point has no planner, so it ends
// refused, with nothing written, and the chef publishes again.
//
// Requirement: PLANS-4 A live kitchen's publication is one Plans writer call
// __project-publish in a kitchen whose binding is live SHALL write through the one Plans writer, from level 1: one
// operation, one commit of the card and its menu, the writer's tip and trailers, and a card or menu event for each
// record. An unbound kitchen keeps the settled two-commit route until level 4.
// Scenario: WHEN a live kitchen publishes a menu THEN its commit carries Plans-Operation and the log holds its event.
// Relied on: PLANS-4 managed publication requires current approval, resumes the scoped menu after abrupt exit, and is one Plans writer call once live
// Relied on: PLANS-4 a live kitchen publishes a new card and its menu as one Plans writer commit, operation and event pair
func (w plansWriter) publishRoute(b *bindingFile, plans initCheckout, journal *os.Root, files func(tip string) ([]plansFile, error)) chefRoute {
	return w.commitRoute("plans publish", b, plans, journal, func(e chefEnvelopeSigned, tip string) ([]plansFile, error) {
		if files == nil {
			return nil, refuse("publish-stopped", "A publication stopped before its commit, and nothing of it was written", "Run the publication again.")
		}
		return files(tip)
	})
}

func (w plansWriter) writeRoute(b *bindingFile, plans initCheckout, journal *os.Root) chefRoute {
	return w.commitRoute("plans write", b, plans, journal, func(e chefEnvelopeSigned, tip string) ([]plansFile, error) {
		current, err := kitchenResolve(w.place.ctx, w.place.code, w.place.account)
		if err != nil {
			return nil, err
		}
		if current.State != bindingLive {
			return nil, refuse("not-live", "The binding is "+current.State+": only its cutover's copy writes the plans until it is live",
				"Finish the cutover with jstack plans cutover.")
		}
		if err := displayDone(w, e, plans, current, tip); err != nil {
			return nil, err
		}
		return w.cards(e, plans, current, tip)
	})
}

// The route of one plans commit. build checks the call's authority and works out its files at the tip; the route
// checks the writer's tip and every path, and prepares the commit. Its effects, in order:
//
//	commit   the compare-and-swap of the plans branch, the commit point, with the call's events
//	sync     the ref and its reflog synced, so a power cut cannot take the commit back
//	tip      the writer's recorded tip, so the next call does not take its own commit for a foreign one
//	view     each touched path of the checkout, one effect each: a path holding its content before is brought up to
//	         date, and any other content is someone else's edit, left as it is and named in the reply
//
// A recovery past the commit point builds the same effects from the record, so it never prepares again at a tip the
// commit moved. One before it prepares again at the current tip from the stored request.
func (w plansWriter) commitRoute(verb string, b *bindingFile, plans initCheckout, journal *os.Root,
	build func(e chefEnvelopeSigned, tip string) ([]plansFile, error)) chefRoute {
	ctx, ref := w.place.ctx, b.Binding.PlansBranch
	r := w.place.kitchenRoute(verb, b.Binding.Kitchen)
	r.Redo = true
	r.Result = func(rec opRecord) any {
		var left []string
		for _, eff := range rec.Effects {
			if eff.Kind == "view" {
				if got, _ := plansViewBlob(ctx, eff.Target); got != eff.After {
					left = append(left, plansViewPath(eff.Target))
				}
			}
		}
		return map[string]any{"commit": rec.Effects[0].After, "branch": ref, "left": left}
	}
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		id := operationKey(b.Binding.Kitchen, "chef", e.Operation)
		if committed {
			rec, err := opRead(r.Records, id)
			if err != nil || rec == nil || len(rec.Effects) < 3 {
				return chefPrepared{}, fmt.Errorf("operation %s has no recorded commit", id)
			}
			var views []opEffect
			for _, eff := range rec.Effects[3:] {
				views = append(views, eff)
			}
			return w.commitEffects(plans, ref, journal, rec.Effects[1].Before, rec.Effects[0].After, views), nil
		}
		tip, err := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", ref+"^{commit}")
		if err != nil {
			return chefPrepared{}, refuse("bad-plans", "The plans branch "+ref+" has no commit", "Make the plans branch's first commit.")
		}
		tip = strings.TrimSpace(tip)
		if err := initPlansWriterCheck(ctx, journal, plans, ref, tip); err != nil {
			return chefPrepared{}, asRefusal(err)
		}
		files, err := build(e, tip)
		if err != nil {
			return chefPrepared{}, err
		}
		if err := plansCheckPaths(ctx, plans, b.Binding.Namespace, tip, files); err != nil {
			return chefPrepared{}, err
		}
		candidate, err := plansCommit(ctx, plans, tip, files, plansMessage(id, b.Binding.Namespace, files), time.Unix(e.Time, 0))
		if err != nil {
			return chefPrepared{}, err
		}
		var views []opEffect
		for _, f := range files {
			before, _ := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", tip+":"+f.Path)
			after, _ := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", candidate+":"+f.Path)
			views = append(views, opEffect{Kind: "view", Target: plans.Root + "#view#" + f.Path, Before: strings.TrimSpace(before), After: strings.TrimSpace(after)})
		}
		p := w.commitEffects(plans, ref, journal, tip, candidate, views)
		for _, f := range files {
			if f.Kind == "card" || f.Kind == "menu" {
				p.Events = append(p.Events, event{Kind: f.Kind, Subject: f.Subject, Outcome: f.Outcome, Record: f.Path, Final: true})
			}
		}
		return p, nil
	}
	return r
}

// The effects of one plans commit from tip to candidate, as commitRoute sets them out.
//
// Requirement: PLANS-3 A plans commit's events are never durable before its ref move is synced
// The commit effect SHALL sync the ref and its reflog inside the effect the event log's pending marker covers, so its
// events are appended only after the move they record is durable, and a drain that finds the move made MUST sync it
// before it appends the events the marker names.
// Scenario: WHEN a plans write commits, or a drain finds a marked commit made THEN the ref is synced while the log
// does not yet hold its events.
// Relied on: PLANS-3 TestPLANS_3SyncsTheRefBeforeItsEventsAreDurable
func (w plansWriter) commitEffects(plans initCheckout, ref string, journal *os.Root, tip, candidate string, views []opEffect) chefPrepared {
	ctx := w.place.ctx
	tipRecord, _ := json.Marshal(initPlansWriterTip{ref, candidate})
	tipFile := filepath.Join(journal.Name(), initWriterTip)
	effects := []chefEffect{
		{Target: plans.Root + "#" + ref, After: candidate,
			State: func() (string, error) { return plansHolds(ctx, plans, ref, candidate) },
			Do: func() error {
				// The reflog message names the operation's commit, so a move by someone else to the same commit is told apart.
				if err := initLandingRefGit(ctx, plans, "update-ref", "-m", "jstack plans "+candidate, ref, candidate, tip).Run(); err != nil {
					return err
				}
				// The ref and its reflog are synced inside the effect the pending marker covers, so the commit's events
				// are never durable before the move they record.
				return syncLandingRef(plans, ref)
			},
			Evidence: eventEvidence{Kind: "commit", Target: plans.Root, Name: ref, After: candidate}},
		// The record keeps the tip the commit was made on as this effect's state before, for a recovery to read. Its
		// sync repeats the commit effect's, for a recovery that finds the commit already made.
		{Target: plans.Root + "#sync#" + ref, Before: tip, After: "synced",
			State:    func() (string, error) { return "", nil },
			Do:       func() error { return syncLandingRef(plans, ref) },
			Evidence: eventEvidence{Kind: "sync"}},
		{Target: tipFile, After: contentDigest(tipRecord),
			State:    func() (string, error) { return fileDigest(tipFile) },
			Do:       func() error { return initRecordWriterTip(journal, ref, candidate) },
			Evidence: eventEvidence{Kind: "file", Target: tipFile, After: contentDigest(tipRecord)}},
	}
	for _, v := range views {
		effects = append(effects, plansViewEffect(ctx, plans, v))
	}
	return chefPrepared{Effects: effects}
}

// One touched path of the plans checkout's view. It is done once the path holds anything but its content before:
// its content after, or someone else's edit, which is left as it is.
func plansViewEffect(ctx context.Context, plans initCheckout, v opEffect) chefEffect {
	path := plansViewPath(v.Target)
	return chefEffect{Target: v.Target, Before: v.Before, After: v.After,
		State: func() (string, error) {
			got, err := plansViewBlob(ctx, v.Target)
			if err == nil && got != v.Before {
				return v.After, nil
			}
			return got, err
		},
		Do: func() error {
			file := filepath.Join(plans.Root, path)
			if v.After == "" {
				if err := os.Remove(file); err != nil && !errors.Is(err, os.ErrNotExist) {
					return err
				}
				return initLandingRefGit(ctx, plans, "update-index", "--force-remove", "--", path).Run()
			}
			text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", v.After)
			if err != nil {
				return err
			}
			if err := chefWriteFile(file, []byte(text)); err != nil {
				return err
			}
			return initLandingRefGit(ctx, plans, "update-index", "--add", "--cacheinfo", "100644,"+v.After+","+path).Run()
		},
		Evidence: eventEvidence{Kind: "view"}}
}

func plansViewPath(target string) string {
	_, path, _ := strings.Cut(target, "#view#")
	return path
}

// The blob ID of a view path's content now, or "" when it holds none.
func plansViewBlob(ctx context.Context, target string) (string, error) {
	root, path, _ := strings.Cut(target, "#view#")
	file := filepath.Join(root, path)
	if _, err := os.Lstat(file); errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	plans, err := initIdentity(root)
	if err != nil {
		return "", err
	}
	out, err := initLandingRefRead(ctx, plans, "hash-object", "--no-filters", "--", path)
	return strings.TrimSpace(out), err
}

// commit when ref holds it, or "" when it does not.
func plansHolds(ctx context.Context, plans initCheckout, ref, commit string) (string, error) {
	tip, err := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", ref)
	if err != nil {
		return "", nil
	}
	err = initLandingRefGit(ctx, plans, "merge-base", "--is-ancestor", commit, strings.TrimSpace(tip)).Run()
	if initLandingRefExitOne(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return commit, nil
}

// A chiperus-1 refusal, as this slice's routes answer one.
func asRefusal(err error) error {
	var theirs chefRefusal
	if errors.As(err, &theirs) {
		return refusal{theirs.Code, theirs.Reason, theirs.Next}
	}
	return err
}

// The commit message: the call's subject, and its operation and namespace as trailers.
func plansMessage(id, namespace string, files []plansFile) string {
	var said []string
	for _, f := range files {
		said = append(said, f.Subject+" "+f.Outcome)
	}
	return fmt.Sprintf("plans: %s\n\nPlans-Operation: %s\nPlans-Namespace: %s\nPlans-Actor: chef\n", strings.Join(said, ", "), id, namespace)
}

// Builds the commit holding files on top of tip, without touching the plans checkout's index. The time is the signed
// request's, so the same call at the same tip always prepares the same commit.
func plansCommit(ctx context.Context, plans initCheckout, tip string, files []plansFile, message string, at time.Time) (string, error) {
	dir, err := os.MkdirTemp("", "jstack-plans-*.noindex")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	date := fmt.Sprintf("%d +0000", at.Unix())
	env := []string{"GIT_INDEX_FILE=" + filepath.Join(dir, "index"), "GIT_AUTHOR_NAME=jstack Plans writer", "GIT_AUTHOR_EMAIL=plans@jstack.invalid",
		"GIT_COMMITTER_NAME=jstack Plans writer", "GIT_COMMITTER_EMAIL=plans@jstack.invalid", "GIT_AUTHOR_DATE=" + date, "GIT_COMMITTER_DATE=" + date}
	run := func(stdin string, args ...string) (string, error) {
		cmd := initLandingRefGit(ctx, plans, args...)
		cmd.Env = append(cmd.Env, env...)
		cmd.Stdin = strings.NewReader(stdin)
		out, err := cmd.Output()
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			err = fmt.Errorf("git %s: %s", args[0], strings.TrimSpace(string(exit.Stderr)))
		}
		return strings.TrimSpace(string(out)), err
	}
	if _, err := run("", "read-tree", tip); err != nil {
		return "", err
	}
	for _, f := range files {
		if f.Delete {
			if _, err := run("", "update-index", "--force-remove", "--", f.Path); err != nil {
				return "", err
			}
			continue
		}
		blob, err := run(f.Text, "hash-object", "-w", "--stdin")
		if err != nil {
			return "", err
		}
		if _, err := run("", "update-index", "--add", "--cacheinfo", "100644,"+blob+","+f.Path); err != nil {
			return "", err
		}
	}
	tree, err := run("", "write-tree")
	if err != nil {
		return "", err
	}
	return run(message, "commit-tree", tree, "-p", tip, "-F", "-")
}

// Refuses a call that writes outside its namespace, under .git, a path the plans repository ignores, a symbolic link,
// a submodule or anything but a regular file at the tip, or a path with unsaved changes in the plans checkout.
func plansCheckPaths(ctx context.Context, plans initCheckout, namespace, tip string, files []plansFile) error {
	bad := func(path, why string) error {
		return refuse("bad-plans-path", path+" "+why, "Write only regular files inside .plans/"+namespace+"/ of the plans repository.")
	}
	for _, f := range files {
		p := f.Path
		if filepath.Clean(p) != p || !strings.HasPrefix(p, ".plans/"+namespace+"/") || strings.Contains("/"+p+"/", "/.git/") {
			return bad(p, "is outside the namespace")
		}
		entry, err := initLandingRefRead(ctx, plans, "ls-tree", tip, "--", p)
		if err != nil {
			return err
		}
		if entry != "" && !strings.HasPrefix(entry, "100644 blob ") {
			return bad(p, "is not a regular file on the plans branch")
		}
		if initLandingRefGit(ctx, plans, "check-ignore", "-q", "--no-index", "--", p).Run() == nil {
			return bad(p, "is ignored by the plans repository")
		}
		if info, err := os.Lstat(filepath.Join(plans.Root, p)); err == nil && !info.Mode().IsRegular() {
			return bad(p, "is not a regular file in the plans checkout")
		}
		status, err := initLandingRefRead(ctx, plans, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", p)
		if err != nil {
			return err
		}
		if status != "" {
			return refuse("unsaved", p+" has unsaved changes in the plans checkout", "Commit or move aside the change at "+p+" in "+plans.Root+", then write again.")
		}
	}
	return nil
}

// The files a plans write leaves: each card mutation's card read from the tip, its named version checked, then the card
// rules applied to them all in turn.
func (w plansWriter) cards(e chefEnvelopeSigned, plans initCheckout, b *bindingFile, tip string) ([]plansFile, error) {
	ctx := w.place.ctx
	var req plansWriteRequest
	if err := strictDecode(e.Request, &req); err != nil || len(req.Mutations) == 0 {
		return nil, refuse("bad-request", "A plans write is {mutations}, each a typed mutation", "See jstack/cli/CONTRACT.md, plans write.")
	}
	dir := ".plans/" + b.Binding.Namespace
	listed, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", "--name-only", tip, "--", dir)
	if err != nil {
		return nil, err
	}
	byID, areas := map[string]string{}, map[string][]string{}
	for _, name := range strings.Split(strings.TrimSpace(listed), "\n") {
		rest, ok := strings.CutPrefix(name, dir+"/")
		area, file, _ := strings.Cut(rest, "/")
		if !ok || chefReservedArea(area) {
			continue
		}
		if card, ok := strings.CutPrefix(file, "cards/"); ok && strings.HasSuffix(card, ".md") && !strings.Contains(card, "/") {
			byID[strings.TrimSuffix(card, ".md")] = name
			areas[area] = append(areas[area], card)
		}
	}
	records := map[string]string{}
	call := map[string]any{"dir": dir, "at": time.Unix(e.Time, 0).UTC().Format("2006-01-02T15:04:05Z"), "records": records}
	areaInfo := map[string]any{}
	// A named card, read from the tip at the version the call names.
	load := func(raw json.RawMessage, version string) (string, error) {
		var id string
		if json.Unmarshal(raw, &id) != nil || byID[id] == "" {
			return "", refuse("no-card", string(raw)+" is not a card in this kitchen's plans", "Read the board again and name one of its cards.")
		}
		current, err := initLandingRefRead(ctx, plans, "rev-parse", tip+":"+byID[id])
		if err != nil {
			return "", err
		}
		if current = strings.TrimSpace(current); current != version {
			return "", refuse("conflict", fmt.Sprintf("%s changed: you read version %s and it is now %s", id, version, current),
				"Read the card again and send a new call.")
		}
		text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", current)
		records[byID[id]] = text
		return id, err
	}
	// An area a new card goes in, with the names its cards take.
	area := func(name string) error {
		readme, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+dir+"/"+name+"/README.md")
		if err != nil {
			return refuse("no-area", name+" is not an area of this kitchen's plans", "Name an area that has a README.md with its prefix.")
		}
		areaInfo[name] = map[string]any{"readme": readme, "names": append([]string{}, areas[name]...)}
		return nil
	}
	var mutations []map[string]any
	for _, m := range req.Mutations {
		if strings.TrimSpace(m.By) == "" {
			return nil, refuse("bad-request", "Each mutation names who made it, as by", "Send the chef's name as by.")
		}
		switch m.Kind {
		case "card":
			id, err := load(m.Card, m.Version)
			if err != nil {
				return nil, err
			}
			if err := inlineEvidence(m.Actions); err != nil {
				return nil, err
			}
			mutation := map[string]any{"kind": "card", "card": id, "version": m.Version, "by": m.By, "actions": m.Actions}
			if w.actor != "" {
				mutation["actor"] = w.actor
			}
			mutations = append(mutations, mutation)
		case "create":
			var card struct{ Area string }
			if json.Unmarshal(m.Card, &card) != nil {
				return nil, refuse("bad-request", "A create names {area, title, kind, body}", "See jstack/cli/CONTRACT.md, plans write.")
			}
			if err := area(card.Area); err != nil {
				return nil, err
			}
			mutations = append(mutations, map[string]any{"kind": "create", "by": m.By, "card": m.Card})
		case "plan":
			if w.actor != "chef" {
				return nil, refuse("bad-request", "A plan is Chiperus's publish_cards, not a plans write", "Use card or create.")
			}
			mutation := map[string]any{"kind": "plan", "by": m.By, "actor": w.actor, "key": m.Key, "plan": m.Plan}
			if m.Card != nil {
				id, err := load(m.Card, m.Version)
				if err != nil {
					return nil, err
				}
				mutation["card"] = id
			} else {
				if err := area(m.Area); err != nil {
					return nil, err
				}
				mutation["area"] = m.Area
			}
			mutations = append(mutations, mutation)
		case "split", "merge", "undo":
			return nil, refuse("level", m.Kind+" arrives with jstack level 4", "Wait for jstack level 4.")
		default:
			return nil, refuse("bad-request", m.Kind+" is not a mutation kind", "Use card or create.")
		}
	}
	call["mutations"], call["areas"] = mutations, areaInfo
	input, err := json.Marshal(call)
	if err != nil {
		return nil, err
	}
	out, err := w.apply(ctx, input)
	if err != nil {
		return nil, fmt.Errorf("the card rules could not run: %w", err)
	}
	var result struct {
		Files   []plansFile `json:"files"`
		Refused *refusal    `json:"refused"`
	}
	if err := json.Unmarshal(out, &result); err != nil {
		return nil, fmt.Errorf("the card rules answered %q", out)
	}
	if result.Refused != nil {
		return nil, refuse(result.Refused.Code, result.Refused.Message, "Read the card again, and send a call its rules allow.")
	}
	sort.Slice(result.Files, func(i, j int) bool { return result.Files[i].Path < result.Files[j].Path })
	return result.Files, nil
}

// An area may not be named for the namespace's other records.
func chefReservedArea(area string) bool {
	switch area {
	case "menus", "approvals", "proposals", "reports":
		return true
	}
	return false
}
