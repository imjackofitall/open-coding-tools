package main

// The shared crash test for jstack level 1's write routes (specifications/jstack/api-contract.md, "Acceptance by
// level", R-JSTK-40, R-JSTK-3, R-JSTK-10, R-JSTK-11). Each route runs in a child host process that kills itself with
// SIGKILL at one named point (crash.go), before and after each effect, between the pending marker, the effect, its
// events and the marker's removal, and before the reply. The parent then repeats the request with the same operation ID
// and input, and checks the end state against where the route commits: the reply, a second repeat answering the first
// receipt byte for byte, each event in the log exactly once, the effect made at most once, and a repeat with changed
// input refused as a conflict. To add a route, add a crashRoute.

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// Every point a level 1 write passes, in order. A route that never reaches a point simply finishes in the child.
var crashPoints = []string{"chef-recorded", "chef-effect-1", "event-marker", "event-effect", "event-append", "chef-effect-2", "chef-receipt", "chef-reply"}

// One route under the crash test. prepare runs in the parent before the child; run is the request, in the child and
// in each repeat; changed is the same operation ID with other input; check proves the effect happened exactly once.
type crashRoute struct {
	name    string
	prepare func(f *chefFixture)
	run     func(f *chefFixture, op string) (opReply, error)
	changed func(f *chefFixture, op string) (opReply, error)
	check   func(t *testing.T, f *chefFixture, reply opReply)
}

// The fixture's places, handed to the child so it acts on the same kitchen.
type crashPlaces struct{ Code, Plans, Account string }

func crashRoutes() []crashRoute {
	write := func(f *chefFixture, op, priority string) (opReply, error) {
		// The version the card was copied at, the same in the child and in every repeat, as a retried request is.
		original, _ := filepath.Abs("../../dashboard/fixtures/kitchen/.plans/studio/cards/PS-3.md")
		version := strings.TrimSpace(chefTestGit(f.t, "hash-object", original))
		call := plansWriteRequest{[]plansMutation{{Kind: "card", Card: json.RawMessage(`"PS-3"`), Version: version, By: "Ben",
			Actions: []json.RawMessage{json.RawMessage(`{"do":"priority","priority":"` + priority + `"}`)}}}}
		return f.writer().write(f.sign("plans write", op, call), f.now)
	}
	return []crashRoute{
		{
			name:    "binding revoke",
			prepare: func(f *chefFixture) { f.bind("fixture") },
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.bindingRevoke(b), "binding revoke", op, bindingRevokeRequest{b.Digest})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				req := bindingRevokeRequest{strings.Repeat("0", 64)}
				return f.runSigned(f.place.bindingRevoke(b), "binding revoke", op, req)
			},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if state, _ := bindingStateAt(f.place.code.Common); state != bindingRevoked {
					t.Fatalf("binding %s after the revocation, want revoked", state)
				}
			},
		},
		{
			name:    "destinations set",
			prepare: func(f *chefFixture) {},
			run: func(f *chefFixture, op string) (opReply, error) {
				return f.runSigned(f.place.destinationsSet(), "destinations set", op, destinationsSetRequest{f.destinations()})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.runSigned(f.place.destinationsSet(), "destinations set", op, destinationsSetRequest{f.destinations()[:1]})
			},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				if rows, _ := destinationsRead(f.place.account); len(rows) != 2 {
					t.Fatalf("destinations = %+v, want both checkouts", rows)
				}
			},
		},
		{
			name:    "plans write",
			prepare: func(f *chefFixture) { f.cutOver() },
			run:     func(f *chefFixture, op string) (opReply, error) { return write(f, op, "P1") },
			changed: func(f *chefFixture, op string) (opReply, error) { return write(f, op, "P2") },
			check: func(t *testing.T, f *chefFixture, r opReply) {
				commits := chefTestGit(t, "-C", f.plans.Root, "log", "--format=%H", "--grep=Plans-Operation: "+r.ID, "refs/heads/plans")
				if n := len(strings.Fields(commits)); n != 1 {
					t.Fatalf("the plans branch holds %d commits of %s, want 1", n, r.ID)
				}
				if view, _ := os.ReadFile(filepath.Join(f.plans.Root, ".plans/demo/studio/cards/PS-3.md")); !strings.Contains(string(view), "priority: P1") {
					t.Fatal("the plans checkout's view was not finished")
				}
			},
		},
		{
			name: "binding sign",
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
			name: "plans cutover fence",
			prepare: func(f *chefFixture) {
				rev := f.oldBoard()
				f.bind("fixture")
				w := f.writer()
				f.must(w.adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
				f.must(w.cutover(f.sign("plans cutover", "copy-1", cutoverRequest{"copy", rev}), f.now))
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				rev := strings.TrimSpace(chefTestGit(f.t, "-C", f.place.code.Root, "log", "-1", "--format=%H", "--", ".plans"))
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"fence", rev}), f.now)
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
			name: "plans cutover copy",
			prepare: func(f *chefFixture) {
				f.oldBoard()
				f.bind("fixture")
				f.must(f.writer().adopt(f.sign("plans adopt", "adopt-1", map[string]string{"commit": f.plansTip()}), f.now))
			},
			run: func(f *chefFixture, op string) (opReply, error) {
				rev := strings.TrimSpace(chefTestGit(f.t, "-C", f.place.code.Root, "log", "-1", "--format=%H", "--", ".plans"))
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"copy", rev}), f.now)
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				return f.writer().cutover(f.sign("plans cutover", op, cutoverRequest{"copy", strings.Repeat("1", 40)}), f.now)
			},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				commits := chefTestGit(t, "-C", f.plans.Root, "log", "--format=%H", "--grep=Plans-Operation: "+r.ID, "refs/heads/plans")
				if n := len(strings.Fields(commits)); n != 1 {
					t.Fatalf("the plans branch holds %d copies, want 1", n)
				}
			},
		},
		{
			name: "plans adopt",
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
			check: func(t *testing.T, f *chefFixture, r opReply) {
				w := f.writer()
				var recorded string
				w.locked(func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error) {
					recorded, _ = initReadWriterTip(journal, b.Binding.PlansBranch)
					return opReply{}, nil
				})
				if recorded != f.plansTip() {
					t.Fatalf("the writer's tip is %q, want the adopted %s", recorded, f.plansTip())
				}
			},
		},
		{
			name:    "events reset",
			prepare: func(f *chefFixture) { f.bind("fixture") },
			run: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.eventsReset(b), "events reset", op, map[string]any{})
			},
			changed: func(f *chefFixture, op string) (opReply, error) {
				b, _ := bindingRead(f.place.code)
				return f.runSigned(f.place.eventsReset(b), "events reset", op, map[string]any{"x": 1})
			},
			check: func(t *testing.T, f *chefFixture, r opReply) {
				archived, _ := filepath.Glob(filepath.Join(eventDir(f.place.code), "log-*.jsonl"))
				if len(archived) != 1 {
					t.Fatalf("the log was reset %d times, want once", len(archived))
				}
			},
		},
	}
}

// R-JSTK-22: a plans write recorded but not committed, then a revocation, ends refused as revoked with no commit; one
// committed before the revocation finishes once and its commit stands.
func TestCrashRevokedPlansWrite(t *testing.T) {
	route := crashRoutes()[2]
	for point, committed := range map[string]bool{"chef-effect-1": false, "event-effect": true} {
		t.Run(point, func(t *testing.T) {
			f := newChefFixture(t)
			route.prepare(f)
			before := f.plansTip()
			places, _ := json.Marshal(crashPlaces{f.place.code.Root, f.plans.Root, f.place.account})
			child := exec.Command(os.Args[0], "-test.run=^TestCrashChild$", "-test.count=1")
			child.Env = append(os.Environ(), "JSTACK_CRASH_CHILD="+route.name, "JSTACK_CRASH_AT="+point, "JSTACK_CRASH_PLACES="+string(places))
			child.Run()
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
			crashEventsOnce(t, f, reply.ID)
		})
	}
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

func TestCrashLevel1(t *testing.T) {
	if os.Getenv("JSTACK_CRASH_CHILD") != "" {
		t.Skip("in the child")
	}
	for _, route := range crashRoutes() {
		for _, point := range crashPoints {
			t.Run(route.name+"/"+point, func(t *testing.T) {
				f := newChefFixture(t)
				route.prepare(f)
				places, _ := json.Marshal(crashPlaces{f.place.code.Root, f.plans.Root, f.place.account})
				child := exec.Command(os.Args[0], "-test.run=^TestCrashChild$", "-test.count=1")
				child.Env = append(os.Environ(), "JSTACK_CRASH_CHILD="+route.name, "JSTACK_CRASH_AT="+point, "JSTACK_CRASH_PLACES="+string(places))
				out, err := child.CombinedOutput()
				var exit *exec.ExitError
				killed := errors.As(err, &exit) && exit.Sys().(syscall.WaitStatus).Signal() == syscall.SIGKILL
				if err != nil && !killed {
					t.Fatalf("child: %v\n%s", err, out)
				}
				// The host starts again and the request is repeated with the same operation ID and input.
				reply, err := route.run(f, "crash-op")
				if err != nil || reply.Status != "done" {
					t.Fatalf("repeat after a kill at %s (killed %v) = %+v, %v", point, killed, reply, err)
				}
				again, err := route.run(f, "crash-op")
				first, _ := json.Marshal(reply)
				second, _ := json.Marshal(again)
				if err != nil || string(first) != string(second) {
					t.Fatalf("a second repeat answered %s, want the first receipt %s", second, first)
				}
				if r, err := route.changed(f, "crash-op"); err != nil || r.Code != "conflict" {
					t.Fatalf("the same ID with changed input = %+v, %v; want conflict", r, err)
				}
				route.check(t, f, reply)
				crashEventsOnce(t, f, reply.ID)
			})
		}
	}
}

// Every event of an operation is in the log exactly once, and no marker is left waiting.
func crashEventsOnce(t *testing.T, f *chefFixture, id string) {
	t.Helper()
	log, err := eventLockOpen(f.place.code)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	_, events, err := eventReadLocked(log)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, e := range events {
		key := e.Operation + "|" + e.Kind + "|" + e.Subject
		if e.Operation == id && seen[key] {
			t.Fatalf("event %s is in the log twice", key)
		}
		seen[key] = true
	}
	if _, err := os.Stat(filepath.Join(log.Dir, eventMarkerName)); err == nil {
		t.Fatal("the pending marker was left after the drain")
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
	f := newChefFixtureAt(t, code, plans, p.Account)
	return f
}
