package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A kitchen fixture: the code checkout, a plans checkout beside it with the same chef key, and an owner account.
type chefFixture struct {
	t       *testing.T
	place   chefPlace
	plans   initCheckout
	key     ed25519.PrivateKey
	now     time.Time
	ns      string
	counter int
}

func newChefFixture(t *testing.T) *chefFixture {
	t.Helper()
	code, _ := chefTestKitchen(t)
	plansRoot := filepath.Join(filepath.Dir(code.Root), "plans")
	chefTestGit(t, "init", "-q", "--template=", "-b", "plans", plansRoot)
	chefTestGit(t, "-C", plansRoot, "commit", "-qm", "plans", "--allow-empty")
	plans, err := initIdentity(plansRoot)
	if err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(filepath.Join(plans.Common, "jstack"), 0700)
	pub, _ := os.ReadFile(filepath.Join(code.Common, "jstack", "owner.pub"))
	os.WriteFile(filepath.Join(plans.Common, "jstack", "owner.pub"), pub, 0600)
	return newChefFixtureAt(t, code, plans, t.TempDir())
}

// The fixture over an existing code checkout, plans checkout and owner account, as a crash test's child host opens it.
func newChefFixtureAt(t *testing.T, code, plans initCheckout, account string) *chefFixture {
	was := eventAccount
	eventAccount = func() (string, error) { return account, nil }
	t.Cleanup(func() { eventAccount = was })
	return &chefFixture{t: t, place: chefPlace{context.Background(), code, account, initHost{}}, plans: plans,
		key: ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize)), now: time.Unix(1_800_000_000, 0), ns: "demo"}
}

// Signs request for verb under op and runs it through route, as the CLI does.
func (f *chefFixture) run(route chefRoute, verb, op string, request any) opReply {
	f.t.Helper()
	body, _ := json.Marshal(request)
	signed := chefTestSign(f.t, f.key, chefEnvelopeSigned{Operation: op, Destination: route.Destination, Verb: verb, Request: body, Time: f.now.Unix()})
	e, err := chefSigned(f.place.code, signed, verb, f.now)
	if err != nil {
		f.t.Fatalf("%s %s: %v", verb, op, err)
	}
	reply, err := chefRun(route, signed, e, f.now)
	if err != nil {
		f.t.Fatalf("%s %s: %v", verb, op, err)
	}
	return reply
}

func (f *chefFixture) destinations() []destinationRequest {
	return []destinationRequest{
		{"code", f.place.code.Root, "refs/heads/main", codeIdentity(f.place.code)},
		{"plans", f.plans.Root, "refs/heads/plans", codeIdentity(f.plans)},
	}
}

func (f *chefFixture) bindingRequest(scope string) bindingRequest {
	return bindingRequest{Kitchen: kitchenID(f.place.code, f.ns), Namespace: f.ns, CodeRoot: f.place.code.Root, CodeIdentity: codeIdentity(f.place.code),
		IntegrationRef: "refs/heads/main", PlansRoot: f.plans.Root, PlansIdentity: codeIdentity(f.plans), PlansBranch: "refs/heads/plans", Scope: scope}
}

// Protects both checkouts and signs a binding with scope, as the chef does first.
func (f *chefFixture) bind(scope string) *bindingFile {
	f.t.Helper()
	if r := f.run(f.place.destinationsSet(), "destinations set", "dest-1", destinationsSetRequest{f.destinations()}); r.Status != "done" {
		f.t.Fatalf("destinations set: %+v", r)
	}
	if r := f.run(f.place.bindingSign(f.ns), "binding sign", "bind-1", f.bindingRequest(scope)); r.Status != "done" {
		f.t.Fatalf("binding sign: %+v", r)
	}
	b, err := bindingRead(f.place.code)
	if err != nil || b == nil {
		f.t.Fatalf("binding read: %v", err)
	}
	return b
}

func TestBindingSignScopeRevoke(t *testing.T) {
	f := newChefFixture(t)
	// Signing before the destinations protect both checkouts is refused, and writes no binding.
	if r := f.run(f.place.bindingSign(f.ns), "binding sign", "early", f.bindingRequest("fixture")); r.Status != "refused" || r.Code != "no-destinations" {
		t.Fatalf("binding sign before destinations = %+v, want refused no-destinations", r)
	}
	if _, err := os.Stat(bindingRecordPath(f.place.code.Common)); !os.IsNotExist(err) {
		t.Fatal("a refused binding sign wrote the binding")
	}
	b := f.bind("fixture")
	if b.State != bindingPending || b.Generation != 1 || b.Binding.Kitchen != kitchenID(f.place.code, "demo") {
		t.Fatalf("binding after sign = %+v, want pending, generation 1", b)
	}
	if state, _ := bindingStateAt(f.place.code.Common); state != bindingPending {
		t.Fatalf("older routes read state %q", state)
	}

	// A repeat answers the first receipt byte for byte; another request under the same ID is a conflict.
	first, _ := os.ReadFile(filepath.Join(opKitchenDir(f.place.code), opFile(operationKey(b.Binding.Kitchen, "chef", "bind-1"))))
	again := f.run(f.place.bindingSign(f.ns), "binding sign", "bind-1", f.bindingRequest("fixture"))
	var rec opRecord
	json.Unmarshal(first, &rec)
	if want, _ := json.Marshal(again); string(want) != string(rec.Receipt) {
		t.Fatalf("repeat answered %s, want the first receipt %s", want, rec.Receipt)
	}
	if r := f.run(f.place.bindingSign(f.ns), "binding sign", "bind-1", f.bindingRequest("planning-only")); r.Code != "conflict" {
		t.Fatalf("same ID, other request = %+v, want conflict", r)
	}

	// The scope raises the generation; a scope with a check revision off the integration ref is refused.
	head := strings.TrimSpace(chefTestGit(t, "-C", f.place.code.Root, "rev-parse", "HEAD"))
	if r := f.run(f.place.bindingScope(b), "binding scope", "scope-bad", bindingScopeRequest{b.Digest, []string{"src"}, []string{"open"}, strings.Repeat("0", 40)}); r.Code != "bad-scope" {
		t.Fatalf("scope at a missing revision = %+v, want bad-scope", r)
	}
	if r := f.run(f.place.bindingScope(b), "binding scope", "scope-1", bindingScopeRequest{b.Digest, []string{"src"}, []string{"open", "land"}, head}); r.Status != "done" {
		t.Fatalf("binding scope: %+v", r)
	}
	if b, _ = bindingRead(f.place.code); b.Generation != 2 || b.Managed == nil || b.Managed.CheckRevision != head {
		t.Fatalf("binding after scope = %+v, want generation 2 with the managed scope", b)
	}

	// The revocation appends one kitchen event, revoked, and older routes then read revoked.
	r := f.run(f.place.bindingRevoke(b), "binding revoke", "revoke-1", bindingRevokeRequest{b.Digest})
	if r.Status != "done" || len(r.Events) != 1 || r.Events[0].Kind != "kitchen" || r.Events[0].Outcome != "revoked" {
		t.Fatalf("binding revoke = %+v, want done with one kitchen revoked event", r)
	}
	if state, _ := bindingStateAt(f.place.code.Common); state != bindingRevoked {
		t.Fatalf("after revoke older routes read %q", state)
	}
	if _, err := kitchenResolve(f.place.ctx, f.place.code, f.place.account); err == nil {
		t.Fatal("a revoked kitchen still resolved")
	}
}

func TestBindingRecordMustFollowItsSignatures(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	path := bindingRecordPath(f.place.code.Common)
	data, _ := os.ReadFile(path)
	// Hand-editing the state to live, without the chef's cutover envelopes, makes the binding unreadable.
	os.WriteFile(path, []byte(strings.Replace(string(data), `"state": "pending"`, `"state": "live"`, 1)), 0600)
	if _, err := bindingRead(f.place.code); err == nil {
		t.Fatal("a binding whose state no signed envelope gives was accepted")
	}
}

// R-PLANS-3: a binding whose plans checkout is wrong is refused before anything is written.
func TestBindingPlansChecks(t *testing.T) {
	f := newChefFixture(t)
	f.run(f.place.destinationsSet(), "destinations set", "dest-1", destinationsSetRequest{f.destinations()})
	cases := map[string]func(*bindingRequest){
		"inside the code checkout": func(b *bindingRequest) { b.PlansRoot = filepath.Join(f.place.code.Root, "plans") },
		"another Git identity":     func(b *bindingRequest) { b.PlansIdentity = strings.Repeat("a", 64) },
		"branch not checked out":   func(b *bindingRequest) { b.PlansBranch = "refs/heads/other" },
		"a stranger's kitchen ID":  func(b *bindingRequest) { b.Kitchen = "demo.0000000000000000" },
	}
	for name, change := range cases {
		req := f.bindingRequest("fixture")
		change(&req)
		f.counter++
		if r := f.run(f.place.bindingSign(f.ns), "binding sign", "case-"+name, req); r.Status != "refused" {
			t.Errorf("%s: %+v, want refused", name, r)
		}
	}
	// Another chef key in the plans checkout refuses too.
	other := ed25519.NewKeyFromSeed(append(make([]byte, 31), 9))
	os.WriteFile(filepath.Join(f.plans.Common, "jstack", "owner.pub"), []byte(hex.EncodeToString(other.Public().(ed25519.PublicKey))), 0600)
	if r := f.run(f.place.bindingSign(f.ns), "binding sign", "other-key", f.bindingRequest("fixture")); r.Code != "bad-plans" {
		t.Errorf("plans under another chef key = %+v, want bad-plans", r)
	}
	if _, err := os.Stat(bindingRecordPath(f.place.code.Common)); !os.IsNotExist(err) {
		t.Fatal("a refused binding wrote the record")
	}
}

func TestDestinationsSet(t *testing.T) {
	f := newChefFixture(t)
	if r := f.run(f.place.destinationsSet(), "destinations set", "d1", destinationsSetRequest{f.destinations()}); r.Status != "done" {
		t.Fatalf("destinations set: %+v", r)
	}
	rows, err := destinationsRead(f.place.account)
	if err != nil || len(rows) != 2 || rows[0].Kind != "code" || rows[1].Ref != "refs/heads/plans" {
		t.Fatalf("rows = %+v, %v", rows, err)
	}
	info, _ := os.Stat(filepath.Join(f.place.account, destinationsFile))
	if info.Mode().Perm() != 0600 {
		t.Fatalf("destinations file mode %v, want private", info.Mode().Perm())
	}
	if _, err := os.Stat(filepath.Join(f.place.account, destinationsFile+".initialised")); err != nil {
		t.Fatal("no initialised marker for legacy-destination.ts")
	}
	bad := f.destinations()
	bad[1].Identity = strings.Repeat("b", 64)
	if r := f.run(f.place.destinationsSet(), "destinations set", "d2", destinationsSetRequest{bad}); r.Code != "bad-destination" {
		t.Fatalf("a wrong identity = %+v, want bad-destination", r)
	}
}

// lookup answers one of the chef's operations without repeating it, and fences a key nothing has, so a request for it
// that arrives afterwards is refused fenced and changes nothing.
func TestChefLookup(t *testing.T) {
	f := newChefFixture(t)
	b := f.bind("fixture")
	lookup := func(op string) chefLookupResult {
		t.Helper()
		r := f.run(f.place.kitchenRoute("lookup", b.Binding.Kitchen), "lookup", "look-"+op, map[string]string{"operation": op})
		var got chefLookupResult
		if r.Status != "done" || json.Unmarshal(r.Result, &got) != nil {
			t.Fatalf("lookup %s = %+v", op, r)
		}
		return got
	}
	revoke := f.run(f.place.bindingRevoke(b), "binding revoke", "revoke-1", bindingRevokeRequest{b.Digest})
	receipt, _ := json.Marshal(revoke)
	if got := lookup("revoke-1"); got.State != "answered" || got.Fenced || !bytes.Equal(got.Receipt, receipt) || !bytes.Equal(got.Outcome, receipt) {
		t.Fatalf("lookup of a finished operation = %+v, want answered with its receipt", got)
	}
	if got := lookup("lost"); got.State != "unknown" || !got.Fenced {
		t.Fatalf("lookup of a key nothing has = %+v, want unknown and fenced", got)
	}
	if r := f.run(f.place.eventsReset(b), "events reset", "lost", map[string]any{}); r.Code != "fenced" {
		t.Fatalf("a request after its key was fenced = %+v, want refused fenced", r)
	}
	if got := lookup("lost"); got.State != "fenced" || !got.Fenced {
		t.Fatalf("a second lookup = %+v, want fenced", got)
	}
}

// The chef's key must own every checkout the list names, before and after: a valid checkout whose owner key is
// another's can be neither added nor removed, and the inventory is left byte for byte.
func TestDestinationsSetNeedsOwnership(t *testing.T) {
	f := newChefFixture(t)
	other, _ := chefTestKitchen(t)
	own, _ := os.ReadFile(filepath.Join(f.place.code.Common, "jstack", "owner.pub"))
	pub := filepath.Join(other.Common, "jstack", "owner.pub")
	os.WriteFile(pub, own, 0600)
	withOther := append(f.destinations(), destinationRequest{"code", other.Root, "refs/heads/main", codeIdentity(other)})
	if r := f.run(f.place.destinationsSet(), "destinations set", "d1", destinationsSetRequest{withOther}); r.Status != "done" {
		t.Fatalf("a list of owned checkouts = %+v", r)
	}
	inventory := filepath.Join(f.place.account, destinationsFile)
	before, _ := os.ReadFile(inventory)
	foreign := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{7}, ed25519.SeedSize)).Public().(ed25519.PublicKey)
	os.WriteFile(pub, []byte(hex.EncodeToString(foreign)+"\n"), 0600)
	for name, list := range map[string][]destinationRequest{"adding it again": withOther, "removing it": f.destinations()} {
		if r := f.run(f.place.destinationsSet(), "destinations set", "d-"+name, destinationsSetRequest{list}); r.Code != "not-owner" {
			t.Fatalf("%s while another key owns it = %+v, want not-owner", name, r)
		}
		if after, _ := os.ReadFile(inventory); !bytes.Equal(after, before) {
			t.Fatalf("%s changed the inventory:\n%s", name, after)
		}
	}
}

func TestApproveSpec(t *testing.T) {
	f := newChefFixture(t)
	spec := "# Spec\n\n```requirements\n- { id: R-1, when: a, then: b }\n```\n"
	os.WriteFile(filepath.Join(f.place.code.Root, "spec.md"), []byte(spec), 0600)
	chefTestGit(t, "-C", f.place.code.Root, "add", "spec.md")
	chefTestGit(t, "-C", f.place.code.Root, "commit", "-qm", "spec")
	revision := strings.TrimSpace(chefTestGit(t, "-C", f.place.code.Root, "rev-parse", "HEAD"))
	b := f.bind("fixture")
	want := digestOf("- { id: R-1, when: a, then: b }")
	if r := f.run(f.place.approveSpec(b), "approve spec", "a1", approvalRequest{"spec.md", revision, digestOf("other")}); r.Code != "requirements-changed" {
		t.Fatalf("approval of other lines = %+v, want requirements-changed", r)
	}
	if r := f.run(f.place.approveSpec(b), "approve spec", "a2", approvalRequest{"spec.md", revision, want}); r.Status != "done" {
		t.Fatalf("approve spec: %+v", r)
	}
	if _, err := os.Stat(approvalRecordPath(f.place.code)); err != nil {
		t.Fatal("no approval record")
	}
}

func TestEventsResetVerb(t *testing.T) {
	f := newChefFixture(t)
	b := f.bind("fixture")
	log, _ := eventLockOpen(f.place.code)
	eventAppendLocked(log, []event{{Operation: "x", Step: 1, Kind: "card"}})
	old := log.Epoch
	log.Close()
	r := f.run(f.place.eventsReset(b), "events reset", "reset-1", map[string]any{})
	epoch, seq, _ := eventPlace(f.place.code)
	if r.Status != "done" || epoch != eventNextEpoch(old) || seq != 0 {
		t.Fatalf("events reset = %+v, epoch %s seq %d; want the next epoch, empty", r, epoch, seq)
	}
	// The repeat changes nothing more.
	f.run(f.place.eventsReset(b), "events reset", "reset-1", map[string]any{})
	if again, _, _ := eventPlace(f.place.code); again != epoch {
		t.Fatal("a repeated reset reset the log again")
	}
}
