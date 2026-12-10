package main

// The shared crash test for jstack's chef write routes at levels 1 and 2 (specifications/jstack/api-contract.md,
// "Acceptance by level", R-JSTK-40, R-JSTK-3, R-JSTK-10, R-JSTK-11). Each route runs in a child host process that kills itself with
// SIGKILL at one named point (crash.go): before each effect, between the pending marker, the effect, its events and
// the marker's removal, at each route's own commit point, and before the receipt and the reply. Every point a route
// names must be reached: a child that ends any other way fails the test.
//
// The parent then plays the host starting again. First the later calls that must recover a stranded operation before
// their own work run, and the record must then hold its receipt. Then the request is repeated with the same operation
// ID and input, and the test checks the end state against where the route commits: the reply is done and is the
// receipt the record holds, byte for byte; lookup answers it answered, with that receipt and outcome; the log holds
// exactly the route's events, once each, in this epoch or one a reset set aside; a second repeat answers the first
// receipt; a repeat with changed input is refused as a conflict; and the route's own state is as its check says. To
// add a route, add a crashRoute.
//
// Chiperus's slot routes run on a real kitchen, so their kills live in the harness: the level 2 launch routes in
// jstack/harness/level2-cases.ts (crash), and level 3's run_gates, request_review, request_repair, verify_card and
// card_edit's move to Done in jstack/harness/level3-cases.ts (crashes), with land's in landRecovery there.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
)

// The points every operation passes once it is recorded, and before it, the effects' points given per route.
var crashTail = []string{"chef-receipt", "chef-reply"}

// One route under the crash test. prepare runs in the parent before the child; run is the request, in the child and
// in each repeat; changed is the same operation ID with other input. points are the route's own kill points, each of
// which it reaches; events are the events its commit appends, as "kind subject outcome"; others are later calls that
// run before the repeat, and recovers says whether the operation must be answered once they ran; check proves the
// route's effect happened exactly once.
type crashRoute struct {
	name    string
	account bool
	points  []string
	events  []string
	prepare func(f *chefFixture)
	run     func(f *chefFixture, op string) (opReply, error)
	changed func(f *chefFixture, op string) (opReply, error)
	others  []crashOther
	check   func(t *testing.T, f *chefFixture, reply opReply)
}

type crashOther struct {
	name     string
	run      func(f *chefFixture) error
	recovers bool
}

// The fixture's places, handed to the child so it acts on the same kitchen.
type crashPlaces struct{ Code, Plans, Account string }

// A kitchen-record route's points: one per effect, then the commit's events when it has them.
func crashEffects(n int, events bool) []string {
	points := []string{"chef-recorded"}
	for i := 1; i <= n; i++ {
		points = append(points, fmt.Sprintf("chef-effect-%d", i))
	}
	if events {
		points = append(points, "event-marker", "event-effect", "event-append")
	}
	return append(points, crashTail...)
}

// A later chef call in the kitchen: a lookup of an unrelated operation, which takes the event log lock, and under a
// binding the plans lock too.
var crashLaterLookup = crashOther{"a later lookup", func(f *chefFixture) error {
	env := chefLookupExec(f.writer(), chefCLIArgs{verb: "lookup", operation: "unrelated", owner: "chef"}, f.now, chefTestSigner(f.key), nil, io.Discard)
	if env.Exit != 0 {
		return fmt.Errorf("lookup: %+v", env)
	}
	return nil
}, true}

// A reset of the event log: it sets the epoch aside, and the operation's receipt must still name its events.
var crashLaterReset = crashOther{"an events reset", func(f *chefFixture) error {
	b, _ := bindingRead(f.place.code)
	r, err := f.runSigned(f.place.eventsReset(b), "events reset", "reset-later", map[string]any{})
	if err == nil && r.Status != "done" {
		err = fmt.Errorf("events reset: %+v", r)
	}
	return err
}, false}

func crashEnvelopeReply(env envelope) (opReply, error) {
	if reply, ok := env.Data.(opReply); ok {
		return reply, nil
	}
	return opReply{}, fmt.Errorf("no reply: %+v", env)
}

func crashRoutes() []crashRoute {
	write := func(f *chefFixture, op, priority string) (opReply, error) {
		// The version the card was copied at, the same in the child and in every repeat, as a retried request is.
		original, _ := filepath.Abs("../../dashboard/fixtures/kitchen/.plans/studio/cards/PS-3.md")
		version := strings.TrimSpace(chefTestGit(f.t, "hash-object", original))
		call := plansWriteRequest{[]plansMutation{{Kind: "card", Card: json.RawMessage(`"PS-3"`), Version: version, By: "Ben",
			Actions: []json.RawMessage{json.RawMessage(`{"do":"priority","priority":"` + priority + `"}`)}}}}
		return f.writer().write(f.sign("plans write", op, call), f.now)
	}
	revision := func(f *chefFixture) string {
		return strings.TrimSpace(chefTestGit(f.t, "-C", f.place.code.Root, "log", "-1", "--format=%H", "--", ".plans"))
	}
	image := func(f *chefFixture, op, model string) (opReply, error) {
		a := chefTestImageArgs(op)
		a.opts[2].value = model
		return crashEnvelopeReply(chefInitImageExec(f.place, filepath.Join(f.place.account, "grants"), uint32(os.Getuid()), "program", a, f.now, chefTestSigner(f.key), io.Discard))
	}
	hooks := func(f *chefFixture, op, dir string) (opReply, error) {
		b, _ := bindingRead(f.place.code)
		return f.runSigned(f.place.hooksGit(b, nil), "hooks git", op, hooksRequest{dir})
	}
	remove := func(f *chefFixture, op, id string) (opReply, error) {
		body, _ := json.Marshal(initRemoveRequest{id})
		file := filepath.Join(f.place.account, "remove-"+op+".json")
		os.WriteFile(file, chefTestSign(f.t, f.key, chefEnvelopeSigned{Operation: op, Destination: kitchenID(f.place.code, f.ns), Verb: "init remove", Request: body, Time: f.now.Unix()}), 0600)
		return crashEnvelopeReply(chefInitRemoveExec(f.place, filepath.Join(f.place.account, "grants"), chefCLIArgs{verb: "init remove", operation: op, signed: file}, f.now, nil, nil, io.Discard))
	}
	installed := func(f *chefFixture) string {
		marker, _ := os.ReadFile(filepath.Join(f.place.code.Common, initMarker))
		return strings.TrimSpace(string(marker))
	}
	return []crashRoute{
		{
			name:   "binding sign",
			points: crashEffects(1, false),
			prepare: func(f *chefFixture) {
				f.run(f.place.destinationsSet(), "destinations set", "dest-1", destinationsSetRequest{f.destinations()})
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				return f.runSigned(f.place.bindingSign(f.ns), "binding sign", op, f.bindingRequest("fixture"))
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.runSigned(f.place.bindingSign(f.ns), "binding sign", op, f.bindingRequest("planning-only"))
			},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if b, err := bindingRead(f.place.code); err != nil || b.State != bindingPending || len(b.Signed) != 1 {
					t.Fatalf("binding = %+v, %v; want pending with one envelope", b, err)
				}
			},
		},
		{
			name:    "binding scope",
			points:  crashEffects(1, false),
			prepare: func(f *chefFixture) { f.bind("fixture") },
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				head := strings.TrimSpace(chefTestGit(f.t, "-C", f.place.code.Root, "rev-parse", "HEAD"))
				// The digest the scope was signed against, the first binding's, the same in every repeat.
				return f.runSigned(f.place.bindingScope(b), "binding scope", op, bindingScopeRequest{crashFirstDigest(f), []string{"src"}, []string{"open"}, head})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				head := strings.TrimSpace(chefTestGit(f.t, "-C", f.place.code.Root, "rev-parse", "HEAD"))
				return f.runSigned(f.place.bindingScope(b), "binding scope", op, bindingScopeRequest{crashFirstDigest(f), []string{"src"}, []string{"land"}, head})
			},
			others: []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if b, _ := bindingRead(f.place.code); b.Generation != 2 || b.Managed == nil {
					t.Fatalf("binding after the scope = %+v, want generation 2 with its scope", b)
				}
			},
		},
		{
			name:    "binding revoke",
			points:  crashEffects(1, true),
			events:  []string{"kitchen KITCHEN revoked"},
			prepare: func(f *chefFixture) { f.bind("fixture") },
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.bindingRevoke(b), "binding revoke", op, bindingRevokeRequest{crashFirstDigest(f)})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.bindingRevoke(b), "binding revoke", op, bindingRevokeRequest{strings.Repeat("0", 64)})
			},
			others: []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if state, _ := bindingStateAt(f.place.code.Common); state != bindingRevoked {
					t.Fatalf("binding %s after the revocation, want revoked", state)
				}
			},
		},
		{
			name:    "approve spec",
			points:  crashEffects(1, false),
			prepare: func(f *chefFixture) { crashSpec(f); f.bind("fixture") },
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.approveSpec(b), "approve spec", op, approvalRequest{"spec.md", crashSpecRevision(f), digestOf("- { id: R-1, when: a, then: b }")})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.approveSpec(b), "approve spec", op, approvalRequest{"spec.md", crashSpecRevision(f), digestOf("other")})
			},
			others: []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				var result map[string]any
				if json.Unmarshal(r.Result, &result) != nil || len(result) == 0 {
					t.Fatalf("approval result %s", r.Result)
				}
			},
		},
		{
			name:    "destinations set",
			account: true,
			points:  crashEffects(2, false),
			prepare: func(f *chefFixture) {},
			run: func(f *chefFixture, op string) (opReply, error) {
				return f.runSigned(f.place.destinationsSet(), "destinations set", op, destinationsSetRequest{f.destinations()})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.runSigned(f.place.destinationsSet(), "destinations set", op, destinationsSetRequest{f.destinations()[:1]})
			},
			others: []crashOther{{"a later account lookup", func(f *chefFixture) error {
				env := chefLookupExec(f.writer(), chefCLIArgs{verb: "lookup", operation: "unrelated", owner: "chef", opts: []chefCLIOpt{{"in", "account"}}}, f.now, chefTestSigner(f.key), nil, io.Discard)
				if env.Exit != 0 {
					return fmt.Errorf("lookup: %+v", env)
				}
				return nil
			}, true}},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if rows, _ := destinationsRead(f.place.account); len(rows) != 2 {
					t.Fatalf("destinations = %+v, want both checkouts", rows)
				}
			},
		},
		{
			name:    "events reset",
			points:  append(crashEffects(1, false)[:2], append([]string{"reset-archived"}, crashTail...)...),
			prepare: func(f *chefFixture) { f.bind("fixture") },
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.eventsReset(b), "events reset", op, map[string]any{})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.eventsReset(b), "events reset", op, map[string]any{"x": 1})
			},
			others: []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				archived, _ := filepath.Glob(filepath.Join(eventDir(f.place.code), "log-*.jsonl"))
				if len(archived) != 1 {
					t.Fatalf("the log was reset %d times, want once", len(archived))
				}
			},
		},
		{
			name: "hooks git",
			// The adoption journal's record is already there in a bound kitchen with no journal, so the first effect is
			// never passed.
			points:  append([]string{"chef-recorded", "chef-effect-2", "chef-effect-3"}, crashTail...),
			prepare: func(f *chefFixture) { crashHooks(f) },
			run:     func(f *chefFixture, op string) (opReply, error) { return hooks(f, op, "kitchen/git-hooks") },
			changed: func(f *chefFixture, op string) (opReply, error) { return hooks(f, op, "elsewhere") },
			check: func(t *testing.T, f *chefFixture, r opReply) {
				got := strings.TrimSpace(chefTestGit(t, "-C", f.place.code.Root, "config", "--local", "--get", "core.hooksPath"))
				chain := strings.TrimSpace(chefTestGit(t, "-C", f.place.code.Root, "config", "--local", "--get", "jstack.hooks.chain"))
				if got != "kitchen/git-hooks" || chain != ".githooks" {
					t.Fatalf("core.hooksPath %q chain %q, want kitchen/git-hooks chaining .githooks", got, chain)
				}
			},
		},
		{
			name: "init image",
			// The approval is staged before the operation is recorded, so the first effect is never passed.
			points:  append([]string{"chef-recorded", "chef-effect-2", "init-marker", "chef-effect-3"}, crashTail...),
			prepare: func(f *chefFixture) { f.bind("fixture"); f.live() },
			run:     func(f *chefFixture, op string) (opReply, error) { return image(f, op, "openai/model") },
			changed: func(f *chefFixture, op string) (opReply, error) { return image(f, op, "openai/other") },
			others:  []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				var result struct{ Installation string }
				json.Unmarshal(r.Result, &result)
				g, err := initReadGrant(f.place.code, filepath.Join(f.place.account, "grants"), uint32(os.Getuid()), "program")
				if marker := installed(f); err != nil || marker != result.Installation || g.Installation != marker {
					t.Fatalf("marker %q, approval %+v (%v), want both installation %s", marker, g, err, result.Installation)
				}
			},
		},
		{
			name:   "init remove",
			points: crashEffects(3, false),
			prepare: func(f *chefFixture) {
				f.bind("fixture")
				f.live()
				f.must(image(f, "img-0", "openai/model"))
				os.WriteFile(filepath.Join(f.place.account, "crash-installation"), []byte(installed(f)), 0600)
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				id, _ := os.ReadFile(filepath.Join(f.place.account, "crash-installation"))
				return remove(f, op, string(id))
			},
			changed: func(f *chefFixture, op string) (opReply, error) { return remove(f, op, strings.Repeat("e", 64)) },
			others:  []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				for _, path := range []string{filepath.Join(f.place.code.Common, initMarker), filepath.Join(f.place.code.Common, initRemovalMarker)} {
					if _, err := os.Lstat(path); !os.IsNotExist(err) {
						t.Fatalf("the removal left %s", path)
					}
				}
			},
		},
		{
			name:    "plans write",
			points:  crashEffects(4, true),
			events:  []string{"card PS-3 changed"},
			prepare: func(f *chefFixture) { f.cutOver() },
			run:     func(f *chefFixture, op string) (opReply, error) { return write(f, op, "P1") },
			changed: func(f *chefFixture, op string) (opReply, error) { return write(f, op, "P2") },
			others:  []crashOther{crashLaterReset, crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				commits := chefTestGit(t, "-C", f.plans.Root, "log", "--format=%H", "--grep=Plans-Operation: "+r.ID, "refs/heads/plans")
				if n := len(strings.Fields(commits)); n != 1 {
					t.Fatalf("the plans branch holds %d commits of %s, want 1", n, r.ID)
				}
				if view, _ := os.ReadFile(filepath.Join(f.plans.Root, ".plans/demo/studio/cards/PS-3.md")); !strings.Contains(string(view), "priority: P1") {
					t.Fatal("the plans checkout's view was not finished")
				}
				if status := chefTestGit(t, "-C", f.plans.Root, "status", "--porcelain"); status != "" {
					t.Fatalf("the plans checkout is left unclean:\n%s", status)
				}
			},
		},
		{
			name:   "plans cutover copy",
			points: crashEffects(3, false),
			prepare: func(f *chefFixture) {
				f.oldBoard()
				f.bind("fixture")
				f.must(f.writer().adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"copy", revision(f)}), f.now)
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"copy", strings.Repeat("1", 40)}), f.now)
			},
			others: []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				commits := chefTestGit(t, "-C", f.plans.Root, "log", "--format=%H", "--grep=Plans-Operation: "+r.ID, "refs/heads/plans")
				if n := len(strings.Fields(commits)); n != 1 {
					t.Fatalf("the plans branch holds %d copies, want 1", n)
				}
			},
		},
		{
			name:   "plans cutover fence",
			points: crashEffects(1, false),
			prepare: func(f *chefFixture) {
				rev := f.oldBoard()
				f.bind("fixture")
				w := f.writer()
				f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
				f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"fence", revision(f)}), f.now)
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"fence", strings.Repeat("0", 40)}), f.now)
			},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if state, _ := bindingStateAt(f.place.code.Common); state != bindingSwitching {
					t.Fatalf("binding %s after the fence, want switching", state)
				}
			},
		},
		{
			name:   "plans cutover live",
			points: crashEffects(1, false),
			prepare: func(f *chefFixture) {
				rev := f.oldBoard()
				f.bind("fixture")
				w := f.writer()
				f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
				f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
				f.must(w.cutover(f.sign("plans cutover", "fence-1", cutoverRequest{"fence", rev}), f.now))
				chefTestGit(f.t, "-C", f.place.code.Root, "rm", "-rq", "--cached", ".plans")
				chefTestGit(f.t, "-C", f.place.code.Root, "commit", "-qm", "untrack the old board")
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"live", crashCopied(f)}), f.now)
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"live", strings.Repeat("0", 40)}), f.now)
			},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if state, _ := bindingStateAt(f.place.code.Common); state != bindingLive {
					t.Fatalf("binding %s after the live step, want live", state)
				}
			},
		},
		{
			name:   "plans adopt",
			points: crashEffects(1, false),
			prepare: func(f *chefFixture) {
				f.bind("fixture")
				chefTestGit(f.t, "-C", f.plans.Root, "commit", "-qm", "by hand", "--allow-empty")
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().adopt(f.sign("plans adopt", op, map[string]string{"commit": f.plansTip()}), f.now)
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().adopt(f.sign("plans adopt", op, map[string]string{"commit": strings.Repeat("2", 40)}), f.now)
			},
			others: []crashOther{crashLaterLookup},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				var recorded string
				f.writer().locked(f.now, func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error) {
					recorded, _ = initReadWriterTip(journal, b.Binding.PlansBranch)
					return opReply{}, nil
				})
				if recorded != f.plansTip() {
					t.Fatalf("the writer's tip is %q, want the adopted %s", recorded, f.plansTip())
				}
			},
		},
		{
			// Level 2's switch, both ways, from a live kitchen whose first record is off.
			name:    "kitchen on",
			points:  crashEffects(1, true),
			events:  []string{"kitchen KITCHEN on"},
			prepare: func(f *chefFixture) { f.bind("fixture"); f.live() },
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.kitchenSwitch(b, "on"), "kitchen on", op, map[string]string{"state": "on"})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.kitchenSwitch(b, "on"), "kitchen on", op, map[string]string{"state": "on", "x": "1"})
			},
			check: func(t *testing.T, f *chefFixture, r opReply) { crashSwitch(t, f, "on") },
		},
		{
			name:   "kitchen off",
			points: crashEffects(1, true),
			events: []string{"kitchen KITCHEN off"},
			prepare: func(f *chefFixture) {
				f.bind("fixture")
				b := f.live()
				f.must(f.runSigned(f.place.kitchenSwitch(b, "on"), "kitchen on", "on-1", map[string]string{"state": "on"}))
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.kitchenSwitch(b, "off"), "kitchen off", op, map[string]string{"state": "off"})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.kitchenSwitch(b, "off"), "kitchen off", op, map[string]string{"state": "off", "x": "1"})
			},
			check: func(t *testing.T, f *chefFixture, r opReply) { crashSwitch(t, f, "off") },
		},
	}
}

// The digest of the binding as first signed, which the scope and revocation requests name in every repeat.
func crashFirstDigest(f *chefFixture) string {
	data, _ := os.ReadFile(filepath.Join(f.place.code.Common, "jstack", "crash-first-binding"))
	return strings.TrimSpace(string(data))
}

// The switch record holds state, written by the crash test's operation.
func crashSwitch(t *testing.T, f *chefFixture, state string) {
	t.Helper()
	var s kitchenSwitch
	if found, err := recordRead(switchFile(f.place.code), &s); err != nil || !found || s.State != state || !strings.HasSuffix(s.Operation, "crash-op") {
		t.Fatalf("switch record %+v (%v), want %s by crash-op", s, err, state)
	}
}

// A spec with one requirement, committed to the code checkout.
func crashSpec(f *chefFixture) {
	os.WriteFile(filepath.Join(f.place.code.Root, "spec.md"), []byte("# Spec\n\n```requirements\n- { id: R-1, when: a, then: b }\n```\n"), 0600)
	chefTestGit(f.t, "-C", f.place.code.Root, "add", "spec.md")
	chefTestGit(f.t, "-C", f.place.code.Root, "commit", "-qm", "spec")
}

func crashSpecRevision(f *chefFixture) string {
	return strings.TrimSpace(chefTestGit(f.t, "-C", f.place.code.Root, "log", "-1", "--format=%H", "--", "spec.md"))
}

// A bound live kitchen with kitchen/git-hooks and the owner's own hooks path.
func crashHooks(f *chefFixture) {
	f.bind("fixture")
	f.live()
	writeSkillFixture(f.t, filepath.Join(f.place.code.Root, "kitchen", "git-hooks", "pre-commit"), "#!/bin/sh\n")
	chefTestGit(f.t, "-C", f.place.code.Root, "config", "core.hooksPath", ".githooks")
}

// The revision the namespace holds the copy of.
func crashCopied(f *chefFixture) string {
	text := chefTestGit(f.t, "-C", f.plans.Root, "show", "refs/heads/plans:.plans/demo/cutover.json")
	var record cutoverRecord
	json.Unmarshal([]byte(text), &record)
	return record.SourceRevision
}

// Signs and runs request through route, as the CLI does, for a destination the binding may not name yet.
func (f *chefFixture) runSigned(route chefRoute, verb, op string, request any) (opReply, error) {
	body, _ := json.Marshal(request)
	signed := chefTestSign(f.t, f.key, chefEnvelopeSigned{Operation: op, Destination: route.Destination, Verb: verb, Request: body, Time: f.now.Unix()})
	e, err := chefSigned(f.place.code, signed, verb, f.now)
	if err != nil {
		return opReply{}, err
	}
	return chefRun(route, signed, e, f.now)
}

// The child host: runs one route on the parent's fixture, and kills itself at JSTACK_CRASH_AT.
func TestCrashChild(t *testing.T) {
	spec := os.Getenv("JSTACK_CRASH_CHILD")
	if spec == "" {
		t.Skip("run by TestCrashLevel1")
	}
	var places crashPlaces
	json.Unmarshal([]byte(os.Getenv("JSTACK_CRASH_PLACES")), &places)
	f := reopenChefFixture(t, places)
	for _, r := range crashRoutes() {
		if r.name == spec {
			if _, err := r.run(f, "crash-op"); err != nil {
				t.Fatal(err)
			}
			return
		}
	}
	t.Fatalf("no route %q", spec)
}

// Runs route in a child host that kills itself at point, and fails unless the kill happened there.
func crashChild(t *testing.T, f *chefFixture, route string, point string) {
	t.Helper()
	places, _ := json.Marshal(crashPlaces{f.place.code.Root, f.plans.Root, f.place.account})
	child := exec.Command(os.Args[0], "-test.run=^TestCrashChild$", "-test.count=1")
	child.Env = append(os.Environ(), "JSTACK_CRASH_CHILD="+route, "JSTACK_CRASH_AT="+point, "JSTACK_CRASH_PLACES="+string(places))
	out, err := child.CombinedOutput()
	if !crashKilled(err) {
		t.Fatalf("the child did not die at %s by SIGKILL: %v\n%s", point, err, out)
	}
}

// Whether a child's wait ended with the child killed by SIGKILL, the only end a crash test accepts.
func crashKilled(err error) bool {
	var exit *exec.ExitError
	if !errors.As(err, &exit) {
		return false
	}
	status := exit.Sys().(syscall.WaitStatus)
	return status.Signaled() && status.Signal() == syscall.SIGKILL
}

// Where a child run by crashProcess finds its input and leaves its result.
const crashInputEnv, crashOutputEnv = "JSTACK_CRASH_INPUT", "JSTACK_CRASH_OUTPUT"

// Runs the test named test in a fresh copy of the test binary, handing it input. With point named, the child must die
// there by SIGKILL. With none, it is the program started again after a kill: it must finish, and its result is read
// into output.
func crashProcess(t *testing.T, test, point string, input, output any) {
	t.Helper()
	data, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	result := filepath.Join(t.TempDir(), "result.json")
	child := exec.Command(os.Args[0], "-test.run=^"+test+"$", "-test.count=1")
	child.Env = append(os.Environ(), crashInputEnv+"="+string(data), crashOutputEnv+"="+result, "JSTACK_CRASH_AT="+point)
	out, err := child.CombinedOutput()
	if point != "" {
		if !crashKilled(err) {
			t.Fatalf("%s did not die at %s by SIGKILL: %v\n%s", test, point, err, out)
		}
		return
	}
	if err != nil {
		t.Fatalf("%s started again and failed: %v\n%s", test, err, out)
	}
	if output != nil {
		data, err := os.ReadFile(result)
		if err != nil || json.Unmarshal(data, output) != nil {
			t.Fatalf("%s left no result: %v\n%s", test, err, out)
		}
	}
}

// In a child run by crashProcess, reads its input and reports true. In the suite's own run there is none: false.
func crashInput(t *testing.T, input any) bool {
	t.Helper()
	data := os.Getenv(crashInputEnv)
	if data == "" {
		return false
	}
	if err := json.Unmarshal([]byte(data), input); err != nil {
		t.Fatal(err)
	}
	return true
}

// Leaves a child's result for crashProcess to read.
func crashOutput(t *testing.T, output any) {
	t.Helper()
	data, err := json.Marshal(output)
	if err == nil {
		err = os.WriteFile(os.Getenv(crashOutputEnv), data, 0600)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func TestCrashLevel1(t *testing.T) {
	if os.Getenv("JSTACK_CRASH_CHILD") != "" {
		t.Skip("in the child")
	}
	for _, route := range crashRoutes() {
		for _, point := range route.points {
			t.Run(route.name+"/"+point, func(t *testing.T) {
				f := newChefFixture(t)
				route.prepare(f)
				if b, _ := bindingRead(f.place.code); b != nil {
					os.WriteFile(filepath.Join(f.place.code.Common, "jstack", "crash-first-binding"), []byte(b.Digest), 0600)
				}
				crashChild(t, f, route.name, point)
				dir, dest := opKitchenDir(f.place.code), kitchenID(f.place.code, f.ns)
				if route.account {
					dir, dest = filepath.Join(f.place.account, "operations"), opAccount
				}
				id := operationKey(dest, "chef", "crash-op")

				// The host starts again; later calls recover a stranded operation before their own work.
				for _, other := range route.others {
					if err := other.run(f); err != nil {
						t.Fatalf("%s after a kill at %s: %v", other.name, point, err)
					}
					if rec, _ := opRead(dir, id); other.recovers && rec != nil && rec.Receipt == nil {
						t.Fatalf("%s after a kill at %s left the operation with no receipt", other.name, point)
					}
				}

				// The request is repeated with the same operation ID and input.
				reply, err := route.run(f, "crash-op")
				if err != nil || reply.Status != "done" {
					t.Fatalf("repeat after a kill at %s = %+v, %v", point, reply, err)
				}
				rec, err := opRead(dir, id)
				first, _ := json.Marshal(reply)
				if err != nil || rec == nil || !bytes.Equal(rec.Receipt, first) {
					t.Fatalf("the reply %s is not the recorded receipt %+v", first, rec)
				}
				if !route.account {
					crashLookedUp(t, f, rec)
				}
				crashEvents(t, f, route, reply)

				again, err := route.run(f, "crash-op")
				second, _ := json.Marshal(again)
				if err != nil || !bytes.Equal(first, second) {
					t.Fatalf("a second repeat answered %s, want the first receipt %s", second, first)
				}
				if r, err := route.changed(f, "crash-op"); err != nil || r.Code != "conflict" {
					t.Fatalf("the same ID with changed input = %+v, %v; want conflict", r, err)
				}
				route.check(t, f, reply)
			})
		}
	}
}

// lookup answers the operation answered, with the receipt and outcome its record holds.
func crashLookedUp(t *testing.T, f *chefFixture, rec *opRecord) {
	t.Helper()
	env := chefLookupExec(f.writer(), chefCLIArgs{verb: "lookup", operation: "crash-op", owner: "chef"}, f.now, chefTestSigner(f.key), nil, io.Discard)
	reply, err := crashEnvelopeReply(env)
	var got chefLookupResult
	if err == nil {
		err = json.Unmarshal(reply.Result, &got)
	}
	if err != nil || got.State != "answered" || got.ID != rec.ID || !bytes.Equal(got.Receipt, rec.Receipt) || !bytes.Equal(got.Outcome, rec.Outcome) {
		t.Fatalf("lookup = %+v, %v; want answered with the recorded receipt", got, err)
	}
}

// The log holds exactly the route's events for the operation, each once, in this epoch or one set aside, the reply
// names the same, and no marker is left waiting.
func crashEvents(t *testing.T, f *chefFixture, route crashRoute, reply opReply) {
	t.Helper()
	log, err := eventLockOpen(f.place.code)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	mine, err := eventsOf(log, reply.ID)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	var got, named []string
	for _, e := range mine {
		got = append(got, e.Kind+" "+e.Subject+" "+e.Outcome)
	}
	for _, e := range reply.Events {
		named = append(named, e.Kind+" "+e.Subject+" "+e.Outcome)
	}
	var want []string
	for _, e := range route.events {
		want = append(want, strings.ReplaceAll(e, "KITCHEN", kitchenID(f.place.code, f.ns)))
	}
	if !slices.Equal(got, want) || !slices.Equal(named, want) {
		t.Fatalf("the log holds %q and the reply names %q for %s, want exactly %q", got, named, reply.ID, want)
	}
	if _, err := os.Stat(filepath.Join(log.Dir, eventMarkerName)); err == nil {
		t.Fatal("the pending marker was left after the drain")
	}
}

// The plans branch's compare-and-swap is the commit point and the checkout's view comes after it, path by path. A
// write killed after its commit, whose touched file someone then edits, still ends done: the edit is left as it is
// and named, and the commit stands once.
func TestCrashPlansWriteKeepsAnEditAfterItsCommit(t *testing.T) {
	var route crashRoute
	for _, r := range crashRoutes() {
		if r.name == "plans write" {
			route = r
		}
	}
	f := newChefFixture(t)
	route.prepare(f)
	before := f.plansTip()
	crashChild(t, f, route.name, "chef-effect-2")
	card := filepath.Join(f.plans.Root, ".plans/demo/studio/cards/PS-3.md")
	edit := []byte("someone else's edit\n")
	os.WriteFile(card, edit, 0600)
	reply, err := route.run(f, "crash-op")
	if err != nil || reply.Status != "done" {
		t.Fatalf("repeat after the commit with an edited view = %+v, %v; want done", reply, err)
	}
	var result struct{ Left []string }
	json.Unmarshal(reply.Result, &result)
	if !slices.Equal(result.Left, []string{".plans/demo/studio/cards/PS-3.md"}) {
		t.Fatalf("left %q, want the edited card named", result.Left)
	}
	if got, _ := os.ReadFile(card); !bytes.Equal(got, edit) {
		t.Fatalf("the edit was overwritten: %q", got)
	}
	if commits := strings.Fields(chefTestGit(t, "-C", f.plans.Root, "rev-list", before+"..refs/heads/plans")); len(commits) != 1 {
		t.Fatalf("%d commits, want the write's one", len(commits))
	}
}

// R-JSTK-22: a plans write recorded but not committed, then a revocation, ends refused as revoked with no commit; one
// committed before the revocation finishes once and its commit stands.
func TestCrashRevokedPlansWrite(t *testing.T) {
	var route crashRoute
	for _, r := range crashRoutes() {
		if r.name == "plans write" {
			route = r
		}
	}
	for point, committed := range map[string]bool{"chef-effect-1": false, "event-effect": true} {
		t.Run(point, func(t *testing.T) {
			f := newChefFixture(t)
			route.prepare(f)
			before := f.plansTip()
			crashChild(t, f, route.name, point)
			b, _ := bindingRead(f.place.code)
			f.run(f.place.bindingRevoke(b), "binding revoke", "revoke-1", bindingRevokeRequest{b.Digest})
			reply, err := route.run(f, "crash-op")
			if err != nil {
				t.Fatal(err)
			}
			commits := strings.Fields(chefTestGit(t, "-C", f.plans.Root, "rev-list", before+"..refs/heads/plans"))
			if committed && (reply.Status != "done" || len(commits) != 1) {
				t.Fatalf("a committed write after revocation = %+v with %d commits, want done with its one commit", reply, len(commits))
			}
			if !committed && (reply.Code != "revoked" || len(commits) != 0) {
				t.Fatalf("an uncommitted write after revocation = %+v with %d commits, want refused revoked and none", reply, len(commits))
			}
			want := route
			if !committed {
				want.events = nil
			}
			crashEvents(t, f, want, reply)
		})
	}
}

// The parent's fixture, as the child finds it.
func reopenChefFixture(t *testing.T, p crashPlaces) *chefFixture {
	code, err := initIdentity(p.Code)
	if err != nil {
		t.Fatal(err)
	}
	plans, err := initIdentity(p.Plans)
	if err != nil {
		t.Fatal(err)
	}
	return newChefFixtureAt(t, code, plans, p.Account)
}
