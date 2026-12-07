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
// card's {area, title, kind, body} for kind create.
type plansMutation struct {
	Kind    string            `json:"kind"`
	Card    json.RawMessage   `json:"card"`
	Version string            `json:"version,omitempty"`
	By      string            `json:"by"`
	Actions []json.RawMessage `json:"actions,omitempty"`
}

type plansWriteRequest struct {
	Mutations []plansMutation `json:"mutations"`
}

// One record a call writes, as a path in the plans repository and its new bytes.
type plansFile struct {
	Path    string `json:"path"`
	Text    string `json:"text"`
	Kind    string `json:"kind"`
	Subject string `json:"subject"`
	Outcome string `json:"outcome"`
	// Delete removes the record: a cutover copy again replaces its earlier copy whole.
	Delete bool `json:"-"`
}

// A kitchen's plans as a writer reaches them: the place the verb runs, the host whose owner account holds the plans
// journal, and the card rules, which run in TypeScript (jstack/cli/plans-apply.ts).
type plansWriter struct {
	place chefPlace
	host  initHost
	apply func(ctx context.Context, call []byte) ([]byte, error)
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
// commit finished and its recorded tip recovered. The binding is read without being resolved: a route's own
// preparation checks its authority, so a recovery past a commit point still finishes after a revocation.
func (w plansWriter) locked(fn func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error)) (opReply, error) {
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
	return fn(b, plans, journal)
}

// jstack plans write: the chef's signed typed call, from the CLI or the kitchen display.
func (w plansWriter) write(signed []byte, now time.Time) (opReply, error) {
	e, err := chefSigned(w.place.code, signed, "plans write", now)
	if err != nil {
		return opReply{}, err
	}
	return w.locked(func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error) {
		route := w.commitRoute("plans write", b, plans, journal, func(e chefEnvelopeSigned, tip string) ([]plansFile, error) {
			current, err := kitchenResolve(w.place.ctx, w.place.code, w.place.account)
			if err != nil {
				return nil, err
			}
			if current.State != bindingLive {
				return nil, refuse("not-live", "The binding is "+current.State+": only its cutover's copy writes the plans until it is live",
					"Finish the cutover with jstack plans cutover.")
			}
			return w.cards(e, plans, current, tip)
		})
		return chefRun(route, signed, e, now)
	})
}

// The route of one plans commit. build checks the call's authority and works out its files at the tip; the route
// checks the writer's tip and every path, and prepares the commit. A recovery that finds the commit not on the branch
// prepares it again at the current tip from the stored request.
func (w plansWriter) commitRoute(verb string, b *bindingFile, plans initCheckout, journal *os.Root,
	build func(e chefEnvelopeSigned, tip string) ([]plansFile, error)) chefRoute {
	ctx, ref := w.place.ctx, b.Binding.PlansBranch
	r := w.place.kitchenRoute(verb, b.Binding.Kitchen)
	r.Redo = true
	r.Result = func(rec opRecord) any { return map[string]string{"commit": rec.Effects[0].After, "branch": ref} }
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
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
		id := operationKey(b.Binding.Kitchen, "chef", e.Operation)
		candidate, err := plansCommit(ctx, plans, tip, files, plansMessage(id, b.Binding.Namespace, files), time.Unix(e.Time, 0))
		if err != nil {
			return chefPrepared{}, err
		}
		effect := chefEffect{Target: plans.Root + "#" + ref, After: candidate,
			State: func() (string, error) { return plansHolds(ctx, plans, ref, candidate) },
			Do: func() error {
				return initCommitProjectPublication(ctx, plans, ref, tip, candidate, journal, initCodeRefHold{})
			},
			Evidence: eventEvidence{Kind: "commit", Target: plans.Root, Name: ref, After: candidate}}
		var events []event
		for _, f := range files {
			if f.Kind == "card" || f.Kind == "menu" {
				events = append(events, event{Kind: f.Kind, Subject: f.Subject, Outcome: f.Outcome, Record: f.Path, Final: true})
			}
		}
		return chefPrepared{Effects: []chefEffect{effect}, Events: events}, nil
	}
	return r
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
	var mutations []map[string]any
	for _, m := range req.Mutations {
		if strings.TrimSpace(m.By) == "" {
			return nil, refuse("bad-request", "Each mutation names who made it, as by", "Send the chef's name as by.")
		}
		switch m.Kind {
		case "card":
			var id string
			if json.Unmarshal(m.Card, &id) != nil || byID[id] == "" {
				return nil, refuse("no-card", string(m.Card)+" is not a card in this kitchen's plans", "Read the board again and name one of its cards.")
			}
			current, err := initLandingRefRead(ctx, plans, "rev-parse", tip+":"+byID[id])
			if err != nil {
				return nil, err
			}
			if current = strings.TrimSpace(current); current != m.Version {
				return nil, refuse("conflict", fmt.Sprintf("%s changed: you read version %s and it is now %s", id, m.Version, current),
					"Read the card again and send a new call.")
			}
			text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", current)
			if err != nil {
				return nil, err
			}
			records[byID[id]] = text
			mutations = append(mutations, map[string]any{"kind": "card", "card": id, "version": m.Version, "by": m.By, "actions": m.Actions})
		case "create":
			var card struct{ Area string }
			if json.Unmarshal(m.Card, &card) != nil {
				return nil, refuse("bad-request", "A create names {area, title, kind, body}", "See jstack/cli/CONTRACT.md, plans write.")
			}
			readme, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+dir+"/"+card.Area+"/README.md")
			if err != nil {
				return nil, refuse("no-area", card.Area+" is not an area of this kitchen's plans", "Name an area that has a README.md with its prefix.")
			}
			areaInfo[card.Area] = map[string]any{"readme": readme, "names": append([]string{}, areas[card.Area]...)}
			mutations = append(mutations, map[string]any{"kind": "create", "by": m.By, "card": m.Card})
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
