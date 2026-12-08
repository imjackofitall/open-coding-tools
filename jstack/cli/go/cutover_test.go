package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A signed wire envelope for the fixture's kitchen.
func (f *chefFixture) sign(verb, op string, request any) []byte {
	f.t.Helper()
	b, _ := bindingRead(f.place.code)
	body, _ := json.Marshal(request)
	return chefTestSign(f.t, f.key, chefEnvelopeSigned{Operation: op, Destination: b.Binding.Kitchen, Verb: verb, Request: body, Time: f.now.Unix()})
}

// The Plans writer of the fixture, with the card rules run from this checkout's source by Bun.
func (f *chefFixture) writer() plansWriter {
	grants := filepath.Join(f.place.account, "grants")
	os.MkdirAll(grants, 0700)
	apply := func(ctx context.Context, call []byte) ([]byte, error) {
		source, _ := filepath.Abs("../plans-apply.ts")
		cmd := exec.CommandContext(ctx, "bun", "--no-install", "--no-env-file", source)
		cmd.Stdin = strings.NewReader(string(call))
		return cmd.Output()
	}
	return plansWriter{place: f.place, host: initHost{Grants: grants, Owner: uint32(os.Getuid())}, apply: apply}
}

// The dashboard fixture's studio area, committed to the code checkout as today's tracked board. Returns the commit.
func (f *chefFixture) oldBoard() string {
	f.t.Helper()
	src, _ := filepath.Abs("../../dashboard/fixtures/kitchen/.plans/studio")
	dst := filepath.Join(f.place.code.Root, ".plans", "studio")
	os.MkdirAll(filepath.Join(dst, "cards"), 0700)
	for _, name := range []string{"README.md", "cards/PS-3.md", "cards/PS-6.md"} {
		data, err := os.ReadFile(filepath.Join(src, name))
		if err != nil {
			f.t.Fatal(err)
		}
		os.WriteFile(filepath.Join(dst, name), data, 0600)
	}
	chefTestGit(f.t, "-C", f.place.code.Root, "add", ".plans")
	chefTestGit(f.t, "-C", f.place.code.Root, "commit", "-qm", "board")
	return strings.TrimSpace(chefTestGit(f.t, "-C", f.place.code.Root, "rev-parse", "HEAD"))
}

func (f *chefFixture) plansTip() string {
	return strings.TrimSpace(chefTestGit(f.t, "-C", f.plans.Root, "rev-parse", "refs/heads/plans"))
}

func (f *chefFixture) must(reply opReply, err error) opReply {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
	return reply
}

// Binds the fixture, adopts the plans branch's first commit and copies, fences and switches the old board live.
func (f *chefFixture) cutOver() (plansWriter, string) {
	f.t.Helper()
	rev := f.oldBoard()
	f.bind("fixture")
	w := f.writer()
	if r := f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now)); r.Status != "done" {
		f.t.Fatalf("adopt: %+v", r)
	}
	for _, step := range []string{"copy", "fence"} {
		if r := f.must(w.cutover(f.sign("plans cutover", step+"-1", cutoverRequest{step, rev}), f.now)); r.Status != "done" {
			f.t.Fatalf("%s: %+v", step, r)
		}
	}
	chefTestGit(f.t, "-C", f.place.code.Root, "rm", "-rq", "--cached", ".plans")
	chefTestGit(f.t, "-C", f.place.code.Root, "commit", "-qm", "untrack the board")
	if r := f.must(w.cutover(f.sign("plans cutover", "live-1", cutoverRequest{"live", rev}), f.now)); r.Status != "done" {
		f.t.Fatalf("live: %+v", r)
	}
	return w, rev
}

// R-PLANS-18, R-PLANS-19, R-PLANS-20: the copy lands whole in one commit at the pinned revision, the fence stops old
// writers, a moved board keeps the binding switching, and the switch goes live once the board is untracked.
func TestCutoverTrackedBoard(t *testing.T) {
	f := newChefFixture(t)
	rev := f.oldBoard()
	f.bind("fixture")
	w := f.writer()
	first := f.plansTip()

	// The writer made no commit yet, so the plans branch's first commit is foreign until the chef adopts it.
	if r := f.must(w.cutover(f.sign("plans cutover", "copy-0", cutoverRequest{"copy", rev}), f.now)); r.Code != "foreign-commit" {
		t.Fatalf("copy before adoption = %+v, want foreign-commit", r)
	}
	f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": first}), f.now))

	// R-PLANS-23: unsaved changes in the old board refuse the copy, and copy nothing.
	card := filepath.Join(f.place.code.Root, ".plans/studio/cards/PS-3.md")
	was, _ := os.ReadFile(card)
	os.WriteFile(card, append(was, []byte("edited\n")...), 0600)
	if r := f.must(w.cutover(f.sign("plans cutover", "copy-dirty", cutoverRequest{"copy", rev}), f.now)); r.Code != "source-unsaved" || f.plansTip() != first {
		t.Fatalf("copy over unsaved changes = %+v, want source-unsaved and no commit", r)
	}
	os.WriteFile(card, was, 0600)

	r := f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
	if r.Status != "done" {
		t.Fatalf("copy: %+v", r)
	}
	tip := f.plansTip()
	if count := strings.TrimSpace(chefTestGit(t, "-C", f.plans.Root, "rev-list", "--count", first+".."+tip)); count != "1" {
		t.Fatalf("the copy made %s commits, want 1", count)
	}
	for _, name := range []string{"README.md", "cards/PS-3.md", "cards/PS-6.md"} {
		got := chefTestGit(t, "-C", f.plans.Root, "show", tip+":.plans/demo/studio/"+name)
		want := chefTestGit(t, "-C", f.place.code.Root, "show", rev+":.plans/studio/"+name)
		if got != want {
			t.Fatalf("%s was not copied byte for byte", name)
		}
	}
	var record cutoverRecord
	json.Unmarshal([]byte(chefTestGit(t, "-C", f.plans.Root, "show", tip+":.plans/demo/cutover.json")), &record)
	if record.SourceRevision != rev || len(record.Files) != 3 || record.Source != "tracked" {
		t.Fatalf("cutover.json = %+v", record)
	}
	// A repeat writes nothing new.
	f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
	if f.plansTip() != tip {
		t.Fatal("a repeated copy made another commit")
	}

	if r := f.must(w.cutover(f.sign("plans cutover", "fence-1", cutoverRequest{"fence", rev}), f.now)); r.Status != "done" {
		t.Fatalf("fence: %+v", r)
	}
	if _, err := oldSourceHold(f.place.code.Common, "card move"); err == nil || err.(refusal).Code != "cutover" {
		t.Fatalf("an old writer after the fence got %v, want refused cutover", err)
	}

	// While .plans/ is still tracked the switch finds the board moved past the copy, and stays switching.
	if r := f.must(w.cutover(f.sign("plans cutover", "live-early", cutoverRequest{"live", rev}), f.now)); r.Code != "source-moved" {
		t.Fatalf("live while tracked = %+v, want source-moved", r)
	}
	if b, _ := bindingRead(f.place.code); b.State != bindingSwitching {
		t.Fatalf("binding after a refused live = %s, want switching", b.State)
	}
	chefTestGit(t, "-C", f.place.code.Root, "rm", "-rq", "--cached", ".plans")
	chefTestGit(t, "-C", f.place.code.Root, "commit", "-qm", "untrack the board")
	if r := f.must(w.cutover(f.sign("plans cutover", "live-1", cutoverRequest{"live", rev}), f.now)); r.Status != "done" {
		t.Fatalf("live: %+v", r)
	}
	b, _ := bindingRead(f.place.code)
	if b.State != bindingLive || b.Retired == nil || b.Retired.SourceRevision != rev || b.Retired.Identity != codeIdentity(f.place.code) {
		t.Fatalf("binding after live = %+v", b)
	}
	if _, err := oldSourceHold(f.place.code.Common, "card move"); err == nil || err.(refusal).Code != "bound" {
		t.Fatalf("an old writer after live got %v, want refused bound", err)
	}
}

// The fence checks the whole copy at the writer's tip, not only cutover.json's revision: a namespace holding a file
// the copy did not write is not this revision's copy, and the binding stays pending.
func TestCutoverFenceChecksTheWholeCopy(t *testing.T) {
	f := newChefFixture(t)
	rev := f.oldBoard()
	f.bind("fixture")
	w := f.writer()
	f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
	f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
	extra := filepath.Join(f.plans.Root, ".plans/demo/studio/cards/PS-9.md")
	six, _ := os.ReadFile(filepath.Join(f.plans.Root, ".plans/demo/studio/cards/PS-6.md"))
	os.WriteFile(extra, []byte(strings.ReplaceAll(string(six), "PS-6", "PS-9")), 0600)
	chefTestGit(t, "-C", f.plans.Root, "add", ".plans")
	chefTestGit(t, "-C", f.plans.Root, "commit", "-qm", "a card by hand")
	if r := f.must(w.adopt(f.sign("plans adopt", "adopt-2", map[string]string{"commit": f.plansTip()}), f.now)); r.Status != "done" {
		t.Fatalf("adopting the hand-made commit: %+v", r)
	}
	if r := f.must(w.cutover(f.sign("plans cutover", "fence-1", cutoverRequest{"fence", rev}), f.now)); r.Code != "not-copied" {
		t.Fatalf("fence over a namespace with a file the copy did not write = %+v, want not-copied", r)
	}
	if state, _ := bindingStateAt(f.place.code.Common); state != bindingPending {
		t.Fatalf("binding %s, want pending", state)
	}
}

// A tracked board goes live only once a commit after the copied revision removes its .plans/ whole: an integration
// ref moved back to before the board, which tracks no .plans/ either, keeps the binding switching.
func TestCutoverLiveNeedsTheBoardRemoved(t *testing.T) {
	f := newChefFixture(t)
	rev := f.oldBoard()
	f.bind("fixture")
	w := f.writer()
	f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
	f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
	f.must(w.cutover(f.sign("plans cutover", "fence-1", cutoverRequest{"fence", rev}), f.now))
	chefTestGit(t, "-C", f.place.code.Root, "reset", "-q", "--hard", rev+"~1")
	chefTestGit(t, "-C", f.place.code.Root, "commit", "-qm", "after the board, without it", "--allow-empty")
	if r := f.must(w.cutover(f.sign("plans cutover", "live-1", cutoverRequest{"live", rev}), f.now)); r.Code != "source-moved" {
		t.Fatalf("live with no commit removing the board = %+v, want source-moved", r)
	}
	if state, _ := bindingStateAt(f.place.code.Common); state != bindingSwitching {
		t.Fatalf("binding %s, want switching", state)
	}
}

// At jstack level 1 only a fixture binding goes live.
func TestCutoverLiveOnlyForAFixture(t *testing.T) {
	f := newChefFixture(t)
	rev := f.oldBoard()
	f.bind("planning-only")
	w := f.writer()
	f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
	f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
	f.must(w.cutover(f.sign("plans cutover", "fence-1", cutoverRequest{"fence", rev}), f.now))
	chefTestGit(t, "-C", f.place.code.Root, "rm", "-rq", "--cached", ".plans")
	chefTestGit(t, "-C", f.place.code.Root, "commit", "-qm", "untrack")
	if r := f.must(w.cutover(f.sign("plans cutover", "live-1", cutoverRequest{"live", rev}), f.now)); r.Code != "level" {
		t.Fatalf("live for a planning-only binding = %+v, want refused level", r)
	}
}

// R-PLANS-6, R-PLANS-9 and R-PLANS-11: a typed call is one commit of exactly its records, a stale version refuses the
// whole call, and a commit the writer did not make refuses every call until the chef adopts it.
func TestPlansWrite(t *testing.T) {
	f := newChefFixture(t)
	w, _ := f.cutOver()
	codeHead := chefTestGit(t, "-C", f.place.code.Root, "rev-parse", "HEAD")
	tip := f.plansTip()
	path := ".plans/demo/studio/cards/PS-3.md"
	version := strings.TrimSpace(chefTestGit(t, "-C", f.plans.Root, "rev-parse", tip+":"+path))
	call := plansWriteRequest{[]plansMutation{
		{Kind: "card", Card: json.RawMessage(`"PS-3"`), Version: version, By: "Ben", Actions: []json.RawMessage{json.RawMessage(`{"do":"priority","priority":"P1"}`)}},
		{Kind: "create", Card: json.RawMessage(`{"area":"studio","title":"A new idea"}`), By: "Ben"},
	}}
	r := f.must(w.write(f.sign("plans write", "write-1", call), f.now))
	if r.Status != "done" || len(r.Events) != 2 || r.Events[0].Kind != "card" {
		t.Fatalf("plans write = %+v, want done with two card events", r)
	}
	after := f.plansTip()
	changed := strings.Fields(chefTestGit(t, "-C", f.plans.Root, "diff", "--name-only", tip, after))
	if len(changed) != 2 || changed[0] != ".plans/demo/studio/cards/PS-3.md" || changed[1] != ".plans/demo/studio/cards/PS-7.md" {
		t.Fatalf("the call's commit changed %v", changed)
	}
	message := chefTestGit(t, "-C", f.plans.Root, "log", "-1", "--format=%B", after)
	if !strings.Contains(message, "Plans-Operation: "+r.ID) || !strings.Contains(message, "Plans-Namespace: demo") {
		t.Fatalf("commit message lacks its trailers:\n%s", message)
	}
	if chefTestGit(t, "-C", f.place.code.Root, "rev-parse", "HEAD") != codeHead {
		t.Fatal("a plans write moved the code ref")
	}
	// The checked-out view follows the branch.
	if view, _ := os.ReadFile(filepath.Join(f.plans.Root, path)); !strings.Contains(string(view), "priority: P1") {
		t.Fatalf("the plans checkout's view was not brought up to date:\n%s", view)
	}

	// The same version again is stale now: the whole call is refused and nothing is written.
	stale := plansWriteRequest{[]plansMutation{{Kind: "card", Card: json.RawMessage(`"PS-3"`), Version: version, By: "Ben",
		Actions: []json.RawMessage{json.RawMessage(`{"do":"priority","priority":"P2"}`)}}}}
	if r := f.must(w.write(f.sign("plans write", "write-2", stale), f.now)); r.Code != "conflict" || f.plansTip() != after {
		t.Fatalf("a stale version = %+v, want conflict with nothing written", r)
	}

	// A commit made around the writer refuses the next call, until the chef adopts it.
	os.WriteFile(filepath.Join(f.plans.Root, "note.md"), []byte("hand edit\n"), 0600)
	chefTestGit(t, "-C", f.plans.Root, "add", "note.md")
	chefTestGit(t, "-C", f.plans.Root, "commit", "-qm", "by hand")
	foreign := f.plansTip()
	current := strings.TrimSpace(chefTestGit(t, "-C", f.plans.Root, "rev-parse", foreign+":"+path))
	next := plansWriteRequest{[]plansMutation{{Kind: "card", Card: json.RawMessage(`"PS-3"`), Version: current, By: "Ben",
		Actions: []json.RawMessage{json.RawMessage(`{"do":"priority","priority":"P2"}`)}}}}
	if r := f.must(w.write(f.sign("plans write", "write-3", next), f.now)); r.Code != "foreign-commit" || f.plansTip() != foreign {
		t.Fatalf("after a foreign commit = %+v, want foreign-commit", r)
	}
	f.must(w.adopt(f.sign("plans adopt", "adopt-2", map[string]string{"commit": foreign}), f.now))
	if r := f.must(w.write(f.sign("plans write", "write-4", next), f.now)); r.Status != "done" {
		t.Fatalf("after adoption = %+v, want done", r)
	}
}

// The lines of the kitchen's event log now.
func plansLogLines(f *chefFixture) int {
	data, _ := os.ReadFile(filepath.Join(eventDir(f.place.code), "log.jsonl"))
	return strings.Count(string(data), "\n")
}

func TestPLANS_3SyncsTheRefBeforeItsEventsAreDurable(t *testing.T) {
	f := newChefFixture(t)
	w, _ := f.cutOver()
	// Each sync notes how many events the log held when it ran.
	var seen []int
	was := syncLandingRef
	syncLandingRef = func(c initCheckout, ref string) error { seen = append(seen, plansLogLines(f)); return was(c, ref) }
	t.Cleanup(func() { syncLandingRef = was })

	before := plansLogLines(f)
	tip := f.plansTip()
	version := strings.TrimSpace(chefTestGit(t, "-C", f.plans.Root, "rev-parse", tip+":.plans/demo/studio/cards/PS-3.md"))
	call := plansWriteRequest{[]plansMutation{{Kind: "card", Card: json.RawMessage(`"PS-3"`), Version: version, By: "Ben",
		Actions: []json.RawMessage{json.RawMessage(`{"do":"priority","priority":"P1"}`)}}}}
	if r := f.must(w.write(f.sign("plans write", "write-1", call), f.now)); r.Status != "done" || plansLogLines(f) != before+1 {
		t.Fatalf("plans write = %+v, log %d lines, want done with one event", r, plansLogLines(f))
	}
	if len(seen) == 0 || seen[0] != before {
		t.Fatalf("the ref was first synced with %v events logged, want %d: its event was durable before the move it records", seen, before)
	}

	// A stop after the move and before its events: the drain syncs the ref before it publishes them.
	after := f.plansTip()
	ev := event{Kind: "card", Subject: "PS-3", Outcome: "changed", Final: true}
	marker := eventMarker{Operation: "demo/chef/stopped", Step: 1, Time: f.now.UTC().Format(time.RFC3339),
		Evidence: eventEvidence{Kind: "commit", Target: f.plans.Root, Name: "refs/heads/plans", After: after}, Events: []event{ev}}
	marker.Events[0].Operation, marker.Events[0].Step, marker.Events[0].Time = marker.Operation, marker.Step, marker.Time
	if err := durableWrite(eventDir(f.place.code), eventMarkerName, marker, false); err != nil {
		t.Fatal(err)
	}
	seen, before = nil, plansLogLines(f)
	log, err := eventLockOpen(f.place.code)
	if err != nil {
		t.Fatal(err)
	}
	log.Close()
	if len(seen) != 1 || seen[0] != before || plansLogLines(f) != before+1 {
		t.Fatalf("the drain synced with %v events logged and left %d, want one sync at %d then %d", seen, plansLogLines(f), before, before+1)
	}
}

// R-PLANS-20: an old writer past its binding check when the fence is asked for finishes first, and none starts after.
func TestCutoverFenceDrainsOldWriters(t *testing.T) {
	f := newChefFixture(t)
	rev := f.oldBoard()
	f.bind("fixture")
	w := f.writer()
	f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
	f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
	release, err := oldSourceHold(f.place.code.Common, "card move")
	if err != nil {
		t.Fatal(err)
	}
	fenced := make(chan opReply)
	go func() {
		r, _ := w.cutover(f.sign("plans cutover", "fence-1", cutoverRequest{"fence", rev}), f.now)
		fenced <- r
	}()
	select {
	case r := <-fenced:
		t.Fatalf("the fence finished while an old writer held the board: %+v", r)
	case <-time.After(300 * time.Millisecond):
	}
	if b, _ := bindingRead(f.place.code); b.State != bindingPending {
		t.Fatalf("binding %s while the old writer still writes, want pending", b.State)
	}
	release()
	if r := <-fenced; r.Status != "done" {
		t.Fatalf("fence after the writer finished: %+v", r)
	}
	if _, err := oldSourceHold(f.place.code.Common, "card move"); err == nil {
		t.Fatal("an old writer started after the fence")
	}
}

// R-PLANS-18 for a nested board: its own repository, copied at its tip, and live while that tip has not moved.
func TestCutoverNestedBoard(t *testing.T) {
	f := newChefFixture(t)
	nested := filepath.Join(f.place.code.Root, ".plans")
	os.WriteFile(filepath.Join(f.place.code.Root, ".gitignore"), []byte(".plans/\n"), 0600)
	chefTestGit(t, "-C", f.place.code.Root, "add", ".gitignore")
	chefTestGit(t, "-C", f.place.code.Root, "commit", "-qm", "ignore the board")
	chefTestGit(t, "init", "-q", "--template=", "-b", "main", nested)
	src, _ := filepath.Abs("../../dashboard/fixtures/kitchen/.plans/studio")
	os.MkdirAll(filepath.Join(nested, "studio", "cards"), 0700)
	for _, name := range []string{"README.md", "cards/PS-3.md"} {
		data, _ := os.ReadFile(filepath.Join(src, name))
		os.WriteFile(filepath.Join(nested, "studio", name), data, 0600)
	}
	chefTestGit(t, "-C", nested, "add", ".")
	chefTestGit(t, "-C", nested, "commit", "-qm", "board")
	rev := strings.TrimSpace(chefTestGit(t, "-C", nested, "rev-parse", "HEAD"))
	f.bind("fixture")
	w := f.writer()
	f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
	for _, step := range []string{"copy", "fence", "live"} {
		if r := f.must(w.cutover(f.sign("plans cutover", step+"-1", cutoverRequest{step, rev}), f.now)); r.Status != "done" {
			t.Fatalf("%s: %+v", step, r)
		}
	}
	got := chefTestGit(t, "-C", f.plans.Root, "show", "refs/heads/plans:.plans/demo/studio/cards/PS-3.md")
	if want := chefTestGit(t, "-C", nested, "show", rev+":studio/cards/PS-3.md"); got != want {
		t.Fatal("the nested board's card was not copied byte for byte")
	}
	if b, _ := bindingRead(f.place.code); b.State != bindingLive || b.Retired.Identity == codeIdentity(f.place.code) {
		t.Fatalf("binding = %+v, want live with the nested repository retired", b)
	}
}
