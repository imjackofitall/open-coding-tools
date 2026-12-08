package main

// jstack plans cutover: the fenced, drained move of a kitchen's in-repo board into its bound namespace
// (specifications/jstack/plans.md, "Cutover from today's board"). Each step is the chef's signed operation.
//
//	copy    one Plans writer call that copies the old source at one pinned revision into the namespace, with
//	        cutover.json; the only call a pending binding allows, and allowed again while switching
//	fence   takes the old source lock alone, which waits for every old writer past its binding check, and under it
//	        records the binding switching, so every old writer refuses from then on
//	live    checks the old source still matches the copy, then makes the binding live with the old source retired;
//	        at jstack level 1 only a fixture binding
//
// A stop before the fence leaves the binding pending and the old source writable. A stop at or after it leaves the
// binding switching with old writers fenced, and the next live step resumes at the check of the copy.

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"
)

// The request of jstack plans cutover: one step, copy, fence or live, and the old source's revision it is pinned to.
type cutoverRequest struct {
	Step           string `json:"step"`
	SourceRevision string `json:"source_revision"`
}

// The old board: a nested .plans repository, or the .plans files the code repository tracks.
type cutoverSource struct {
	Nested   bool
	Repo     initCheckout
	Identity string
}

// cutover.json, the record of the copy that filled the namespace.
type cutoverRecord struct {
	Source         string             `json:"source"`
	Identity       string             `json:"identity"`
	SourceRevision string             `json:"source_revision"`
	Files          []cutoverRecordRow `json:"files"`
}

type cutoverRecordRow struct {
	Old       string `json:"old"`
	Blob      string `json:"blob"`
	New       string `json:"new"`
	Rewritten bool   `json:"rewritten,omitempty"`
}

func (w plansWriter) source(ctx context.Context) (cutoverSource, error) {
	nested := filepath.Join(w.place.code.Root, ".plans")
	if info, err := os.Lstat(filepath.Join(nested, ".git")); err == nil && info.IsDir() {
		repo, err := initIdentity(nested)
		if err != nil {
			return cutoverSource{}, err
		}
		return cutoverSource{true, repo, codeIdentity(repo)}, nil
	}
	return cutoverSource{false, w.place.code, codeIdentity(w.place.code)}, nil
}

// The prefix .plans takes in the source's own tree.
func (s cutoverSource) prefix() string {
	if s.Nested {
		return ""
	}
	return ".plans/"
}

// The board within the source's tree, as a Git pathspec.
func (s cutoverSource) pathspec() string {
	if s.Nested {
		return "."
	}
	return ".plans"
}

func (w plansWriter) cutover(signed []byte, now time.Time) (opReply, error) {
	e, err := chefSigned(w.place.code, signed, "plans cutover", now)
	if err != nil {
		return opReply{}, err
	}
	var req cutoverRequest
	if strictDecode(e.Request, &req) != nil || !initCommitID.MatchString(req.SourceRevision) {
		return opReply{}, refuse("bad-request", "A cutover step is {step, source_revision}, a full commit ID", "Run jstack plans cutover --step STEP --source-revision SHA.")
	}
	switch req.Step {
	case "copy":
		return w.locked(now, func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error) {
			return chefRun(w.copyRoute(b, plans, journal, req), signed, e, now)
		})
	case "fence", "live":
		// The lock order is the old source lock, the plans lock, the event log lock. Taking the old source lock alone
		// waits for every old writer that passed its binding check, and no new one can start until the binding record
		// below is written. The plans lock holds the copy still while it is checked.
		hold, err := oldSourceExclusive(w.place.code.Common)
		if err != nil {
			return opReply{}, err
		}
		defer hold.Close()
		return w.locked(now, func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error) {
			return chefRun(w.switchRoute(b, req, plans, journal), signed, e, now)
		})
	}
	return opReply{}, refuse("bad-request", req.Step+" is not a cutover step", "Use copy, fence or live.")
}

func oldSourceExclusive(common string) (*os.File, error) {
	dir := filepath.Join(common, "jstack")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "old-source.lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		lock.Close()
		return nil, err
	}
	return lock, nil
}

func (w plansWriter) copyRoute(b *bindingFile, plans initCheckout, journal *os.Root, req cutoverRequest) chefRoute {
	return w.commitRoute("plans cutover", b, plans, journal, func(e chefEnvelopeSigned, tip string) ([]plansFile, error) {
		return w.copyFiles(req, plans, tip)
	})
}

// The fence and live steps: one binding record write each, under the old source lock held alone and the plans lock.
// A fence or live step stranded earlier is recovered first, as only this call holds the locks it needs.
func (w plansWriter) switchRoute(b *bindingFile, req cutoverRequest, plans initCheckout, journal *os.Root) chefRoute {
	r := w.place.kitchenRoute("plans cutover", b.Binding.Kitchen)
	r.Stranded = func(rec opRecord) (chefRoute, bool) {
		var other cutoverRequest
		if rec.Route == "plans cutover" && json.Unmarshal(rec.Request, &other) == nil && (other.Step == "fence" || other.Step == "live") {
			stranded := w.switchRoute(b, other, plans, journal)
			stranded.Stranded = nil
			return stranded, stranded.Destination == rec.Destination
		}
		return w.place.stranded(rec)
	}
	r.Result = w.place.bindingResult
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		ctx := w.place.ctx
		current, err := w.place.currentBinding()
		if err != nil {
			return chefPrepared{}, err
		}
		if !committed {
			if _, err := kitchenResolve(ctx, w.place.code, w.place.account); err != nil {
				return chefPrepared{}, err
			}
			if err := w.copied(ctx, current, req.SourceRevision, plans, journal); err != nil {
				return chefPrepared{}, err
			}
		}
		next, err := bindingApply(current, e, signed)
		if err != nil {
			return chefPrepared{}, err
		}
		if req.Step == "live" {
			source, err := w.source(ctx)
			if err != nil {
				return chefPrepared{}, err
			}
			if !committed {
				if err := w.unmoved(ctx, source, current, req.SourceRevision); err != nil {
					return chefPrepared{}, err
				}
			}
			next.Retired = &bindingRetired{Identity: source.Identity, SourceRevision: req.SourceRevision}
		}
		data, err := bindingMarshal(*next)
		if err != nil {
			return chefPrepared{}, err
		}
		bindingEffect := chefFileEffect(bindingRecordPath(w.place.code.Common), data)
		if req.Step != "live" {
			return chefPrepared{Effects: []chefEffect{bindingEffect}}, nil
		}
		// Going live writes the kitchen's first switch record, off, so a kitchen starts off until the chef switches
		// it on. It comes before the binding's write, the commit point, and is harmless to write again.
		off, _ := json.Marshal(kitchenSwitch{"off", time.Unix(e.Time, 0).UTC().Format(time.RFC3339), e.Operation, signed})
		return chefPrepared{Effects: []chefEffect{chefFileEffect(switchFile(w.place.code), off), bindingEffect}, Commit: 1}, nil
	}
	return r
}

// Refuses a fence or live step unless the plans branch, at the tip this writer recorded, holds exactly this cutover's
// copy of revision: cutover.json names this source and revision, every file of the source at revision has its row
// and its content at the row's path, and the namespace holds nothing else.
func (w plansWriter) copied(ctx context.Context, b *bindingFile, revision string, plans initCheckout, journal *os.Root) error {
	notCopied := func(why string) error {
		return refuse("not-copied", "The namespace does not hold this cutover's copy of "+revision+": "+why,
			"Copy that revision first with jstack plans cutover --step copy.")
	}
	ref, ns := b.Binding.PlansBranch, ".plans/"+b.Binding.Namespace
	tip, err := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", ref+"^{commit}")
	if err != nil {
		return notCopied("the plans branch has no commit")
	}
	tip = strings.TrimSpace(tip)
	if err := initPlansWriterCheck(ctx, journal, plans, ref, tip); err != nil {
		return asRefusal(err)
	}
	text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+ns+"/cutover.json")
	var record cutoverRecord
	if err != nil || json.Unmarshal([]byte(text), &record) != nil || record.SourceRevision != revision {
		return notCopied("cutover.json names another revision, or none")
	}
	source, err := w.source(ctx)
	if err != nil {
		return err
	}
	if record.Identity != source.Identity || record.Source != map[bool]string{true: "nested", false: "tracked"}[source.Nested] {
		return notCopied("cutover.json names another old board")
	}
	listed, err := initLandingRefRead(ctx, source.Repo, "ls-tree", "-r", "-z", revision, "--", source.pathspec())
	if err != nil {
		return notCopied("the old board has no revision " + revision)
	}
	rows := map[string]cutoverRecordRow{}
	for _, row := range record.Files {
		rows[row.Old] = row
	}
	want := map[string]string{ns + "/cutover.json": ""}
	for _, entry := range strings.Split(listed, "\x00") {
		meta, name, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		row, ok := rows[name]
		fields := strings.Fields(meta)
		if !ok || len(fields) != 3 || row.Blob != fields[2] {
			return notCopied(name + " in the old board has no matching row")
		}
		delete(rows, name)
		blob := row.Blob
		if row.Rewritten {
			// The copy rewrote its links one folder deeper; the plans repository hashes what that gives.
			old, err := initLandingRefRead(ctx, source.Repo, "cat-file", "blob", row.Blob)
			if err != nil {
				return err
			}
			cmd := initLandingRefGit(ctx, plans, "hash-object", "--stdin")
			cmd.Stdin = strings.NewReader(cutoverLink.ReplaceAllString(old, "](../$1)"))
			out, err := cmd.Output()
			if err != nil {
				return err
			}
			blob = strings.TrimSpace(string(out))
		}
		want[row.New] = blob
	}
	if len(rows) > 0 {
		return notCopied("cutover.json has rows for files the old board does not hold")
	}
	held, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", "-z", tip, "--", ns)
	if err != nil {
		return err
	}
	for _, entry := range strings.Split(held, "\x00") {
		meta, name, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		blob, ok := want[name]
		if fields := strings.Fields(meta); !ok || len(fields) != 3 || (blob != "" && fields[2] != blob) {
			return notCopied(name + " in the namespace is not the copy's")
		}
		delete(want, name)
	}
	if len(want) > 0 {
		return notCopied("the namespace lacks files the copy wrote")
	}
	return nil
}

// Checks the old source still matches the copy: a nested repository's tip is still the revision; a tracked board's
// .plans tree is unchanged by every later commit on the integration ref but one that removes it whole, and the ref's
// tip tracks no .plans. A failure leaves the binding switching with old writers fenced.
func (w plansWriter) unmoved(ctx context.Context, s cutoverSource, b *bindingFile, revision string) error {
	moved := func(why string) error {
		return refuse("source-moved", "The old board moved after the copy: "+why,
			"Copy again naming the revision the cutover asks for, then run the live step again.")
	}
	if s.Nested {
		tip, err := initLandingRefRead(ctx, s.Repo, "rev-parse", "--verify", "-q", "HEAD")
		if err != nil || strings.TrimSpace(tip) != revision {
			return moved("its tip is no longer " + revision)
		}
		return nil
	}
	ref := b.Binding.IntegrationRef
	if plansTree(ctx, s.Repo, ref) != "" {
		return moved(ref + " still tracks .plans/; untrack it with an ordinary commit, which keeps the files on disk")
	}
	listed, err := initLandingRefRead(ctx, s.Repo, "rev-list", "--reverse", "--parents", revision+".."+ref)
	if err != nil {
		return moved(revision + " is not on " + ref)
	}
	want := plansTree(ctx, s.Repo, revision)
	removed := false
	for _, line := range strings.Split(strings.TrimSpace(listed), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		after := plansTree(ctx, s.Repo, fields[0])
		for _, parent := range fields[1:] {
			before := plansTree(ctx, s.Repo, parent)
			switch {
			case after == before:
			case after == "" && before == want && !removed:
				removed = true
			default:
				return moved(fields[0] + " changed .plans/ after " + revision)
			}
		}
	}
	if !removed {
		return moved("no commit after " + revision + " removes its .plans/ whole")
	}
	return nil
}

// The tree .plans has at rev, or "" when rev tracks none.
func plansTree(ctx context.Context, c initCheckout, rev string) string {
	out, err := initLandingRefRead(ctx, c, "rev-parse", "--verify", "-q", rev+":.plans")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

var cutoverLink = regexp.MustCompile(`\]\((\.\./[^)\s]*)\)`)

// The copy's files: every file of the old source at revision, at its path in the namespace, and cutover.json. The
// one-card pilot's shape, cards/ and README.md directly in the namespace, moves into an area named for it, with its
// relative links rewritten one folder deeper.
func (w plansWriter) copyFiles(req cutoverRequest, plans initCheckout, tip string) ([]plansFile, error) {
	ctx := w.place.ctx
	b, err := kitchenResolve(ctx, w.place.code, w.place.account)
	if err != nil {
		return nil, err
	}
	if b.State != bindingPending && b.State != bindingSwitching {
		return nil, refuse("not-cutting-over", "The binding is "+b.State+"; only a pending or switching binding takes a cutover copy", "Sign a new binding to cut a board over.")
	}
	source, err := w.source(ctx)
	if err != nil {
		return nil, err
	}
	if err := w.checkSource(ctx, source, b, req.SourceRevision); err != nil {
		return nil, err
	}
	ns := ".plans/" + b.Binding.Namespace
	existing, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", "--name-only", tip, "--", ns)
	if err != nil {
		return nil, err
	}
	earlier := map[string]bool{}
	if text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+ns+"/cutover.json"); err == nil {
		var record cutoverRecord
		if json.Unmarshal([]byte(text), &record) == nil {
			for _, row := range record.Files {
				earlier[row.New] = true
			}
			earlier[ns+"/cutover.json"] = true
		}
	}
	for _, name := range strings.Fields(existing) {
		if !earlier[name] {
			return nil, refuse("namespace-in-use", ns+" already holds "+name+", which no earlier cutover copied",
				"Choose an empty namespace, or move that record out of it.")
		}
	}
	listed, err := initLandingRefRead(ctx, source.Repo, "ls-tree", "-r", "-z", req.SourceRevision, "--", source.pathspec())
	if err != nil {
		return nil, err
	}
	pilot := false
	for _, entry := range strings.Split(listed, "\x00") {
		if _, name, ok := strings.Cut(entry, "\t"); ok {
			rel := strings.TrimPrefix(name, source.prefix())
			pilot = pilot || rel == b.Binding.Namespace+"/README.md" || strings.HasPrefix(rel, b.Binding.Namespace+"/cards/")
		}
	}
	record := cutoverRecord{Source: map[bool]string{true: "nested", false: "tracked"}[source.Nested], Identity: source.Identity, SourceRevision: req.SourceRevision}
	var files []plansFile
	written := map[string]bool{}
	for _, entry := range strings.Split(listed, "\x00") {
		meta, name, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		fields := strings.Fields(meta)
		if len(fields) != 3 || fields[1] != "blob" || (fields[0] != "100644" && fields[0] != "100755") {
			return nil, refuse("bad-source", name+" in the old board is not a regular file", "Replace it with a regular file in the old board, then copy again.")
		}
		rel := strings.TrimPrefix(name, source.prefix())
		text, err := initLandingRefRead(ctx, source.Repo, "cat-file", "blob", fields[2])
		if err != nil {
			return nil, err
		}
		row := cutoverRecordRow{Old: name, Blob: fields[2], New: ns + "/" + rel}
		if pilot && (rel == b.Binding.Namespace+"/README.md" || strings.HasPrefix(rel, b.Binding.Namespace+"/cards/")) {
			row.New = ns + "/" + b.Binding.Namespace + "/" + rel
			if next := cutoverLink.ReplaceAllString(text, "](../$1)"); next != text {
				text, row.Rewritten = next, true
			}
		}
		if err := cutoverCardReadable(row.New, text); err != nil {
			return nil, err
		}
		record.Files = append(record.Files, row)
		files = append(files, plansFile{Path: row.New, Text: text, Kind: "record", Subject: row.New, Outcome: "copied"})
		written[row.New] = true
	}
	// A copy again, of a newer revision while switching, replaces the earlier copy whole.
	for name := range earlier {
		if !written[name] && name != ns+"/cutover.json" {
			files = append(files, plansFile{Path: name, Delete: true, Kind: "record", Subject: name, Outcome: "removed"})
		}
	}
	data, _ := json.MarshalIndent(record, "", "  ")
	files = append(files, plansFile{Path: ns + "/cutover.json", Text: string(data) + "\n", Kind: "cutover", Subject: b.Binding.Kitchen, Outcome: "copied"})
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files, nil
}

var cutoverCardID = regexp.MustCompile(`(?m)^id:\s*["']?([A-Z][A-Z0-9]*-[1-9][0-9]*)["']?\s*$`)

// A copied card must be readable and carry the ID its file names. Admission rules are checked only when work starts.
func cutoverCardReadable(path, text string) error {
	dir, file := filepath.Split(path)
	if filepath.Base(dir) != "cards" || !strings.HasSuffix(file, ".md") {
		return nil
	}
	front, ok := strings.CutPrefix(text, "---\n")
	end := strings.Index(front, "\n---")
	if !ok || end < 0 {
		return refuse("bad-card", path+" has no front matter", "Fix the card in the old board, then copy again.")
	}
	if m := cutoverCardID.FindStringSubmatch(front[:end]); m == nil || m[1]+".md" != file {
		return refuse("bad-card", path+" does not carry the ID its file names", "Fix the card in the old board, then copy again.")
	}
	return nil
}

// The cutover's first check, and the revision rule: the old source has no unsaved changes, no station holds a lease,
// cooks' to-do lists are not under .plans/, and the revision is the one the step may copy.
func (w plansWriter) checkSource(ctx context.Context, s cutoverSource, b *bindingFile, revision string) error {
	status, err := initLandingRefRead(ctx, s.Repo, "status", "--porcelain=v1", "--untracked-files=all", "--", s.pathspec())
	if err != nil {
		return err
	}
	if strings.TrimSpace(status) != "" {
		return refuse("source-unsaved", "The old board has unsaved changes", "Commit or discard them in "+filepath.Join(w.place.code.Root, ".plans")+", then copy again.")
	}
	if leases, _ := filepath.Glob(filepath.Join(w.place.code.Common, "worktrees", "*", "jstack-lease.json")); len(leases) > 0 {
		return refuse("station-lease", "A station holds a lease: "+filepath.Base(filepath.Dir(leases[0])), "Finish or release every station first.")
	}
	shared, err := plansSharedRead(filepath.Join(w.place.code.Root, "kitchen.config"))
	if err != nil {
		return err
	}
	for _, kv := range shared {
		if kv[0] == "todos" && strings.HasPrefix(kv[1], ".plans/") {
			return refuse("todos-in-plans", "[paths.shared] todos is under .plans/, and cooks' to-do lists are not records", "Move todos into the code checkout, such as .scratch/todos.")
		}
	}
	if s.Nested {
		tip, err := initLandingRefRead(ctx, s.Repo, "rev-parse", "--verify", "-q", "HEAD")
		if err != nil || strings.TrimSpace(tip) != revision {
			return refuse("bad-revision", "A nested board is copied at its tip", "Name the old board's tip.")
		}
		return nil
	}
	ref := b.Binding.IntegrationRef
	if initLandingRefGit(ctx, s.Repo, "merge-base", "--is-ancestor", revision, ref).Run() != nil || plansTree(ctx, s.Repo, revision) == "" {
		return refuse("bad-revision", revision+" is not a commit on "+ref+" that tracks .plans/", "Name a commit on the integration ref whose tree tracks .plans/.")
	}
	if b.State == bindingSwitching {
		// While switching, the copy must be the newest commit on the ref that still tracks .plans/.
		newest, err := initLandingRefRead(ctx, s.Repo, "log", "--format=%H", "-1", ref, "--", ".plans")
		if err != nil {
			return err
		}
		newest = strings.TrimSpace(newest)
		if plansTree(ctx, s.Repo, newest) == "" {
			// The newest commit touching .plans/ is the one that untracked it, so its parent is the copy.
			parent, err := initLandingRefRead(ctx, s.Repo, "rev-parse", newest+"^")
			if err != nil {
				return err
			}
			newest = strings.TrimSpace(parent)
		}
		if newest != revision {
			return refuse("bad-revision", fmt.Sprintf("While switching, the copy must be %s, the newest commit on %s that still tracks .plans/", newest, ref),
				"Copy "+newest+".")
		}
	}
	return nil
}
