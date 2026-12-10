package main

// publish_cards and admit_card (specifications/chiperus/spec-to-cards.md, "Write the cards" and "Admit to Ready").
//
// The seam is the route as Chipolata calls it: execProjectChef with an envelope signed by Chiperus's actor key, in a
// live fixture kitchen with the installed board reader. Replies are read as Chiperus reads them, and events through
// read_events. read_board reads only Ready, Doing and Review, so a card in Ideas, and whether a refusal left the plans
// untouched, is read from the plans branch as the chef's board reads it. The chef's own edits go through his signed
// plans write. This seam misses Chipolata's side, which chef.rs's tests cover, and a real cook.

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type stcKitchen struct {
	t    *testing.T
	f    *chefFixture
	host initHost
}

const stcSpec = "# Greeting\n\n```requirements\nstory: As the chef, I want a greeting, so that I know a cook is there.\nitems:\n" +
	"  - { id: R-GR-1, when: \"a cook greets\", then: \"the greeting says hello\", test: greets with hello }\n" +
	"  - { id: R-GR-2, when: \"the chef opens the screen\", then: \"it shows the greeting\", status: planned }\n```\n"

const stcChecks = `{"checks":[
  {"id":"greeting","run":["bun","test","src/greet.test.ts"],"proves":"greets with hello","report":"greet.xml"},
  {"id":"lint","run":["true"]},
  {"id":"tidy","run":["true"],"rule":"C-CODE-1"},
  {"id":"screen","look":"The chef sees the greeting on the screen"}
]}`

// A live kitchen granted actions, with no checkout grant when there are none, and with or without the outcome
// approval of docs/greeting.md. Its plans hold one area, work, with the card prefix PIL.
func newSTCKitchen(t *testing.T, approve bool, actions ...string) *stcKitchen {
	f := newChefFixture(t)
	code := f.place.code
	writeSkillFixture(t, filepath.Join(code.Root, "docs/greeting.md"), stcSpec)
	writeSkillFixture(t, filepath.Join(code.Root, "jstack-card-checks.json"), stcChecks)
	chefTestGit(t, "-C", code.Root, "add", "docs", "jstack-card-checks.json")
	chefTestGit(t, "-C", code.Root, "commit", "-qm", "the greeting spec and its checks")
	revision := strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD"))
	b := f.bind("fixture")
	if len(actions) > 0 {
		if r := f.run(f.place.bindingScope(b), "binding scope", "scope-1", bindingScopeRequest{b.Digest, []string{"src"}, actions, revision}); r.Status != "done" {
			t.Fatalf("binding scope: %+v", r)
		}
	}
	f.live()
	f.config("trail = \".plans/trail\"\n")
	writeSkillFixture(t, filepath.Join(f.plans.Root, ".plans/demo/work/README.md"), "---\ntitle: Work\nprefix: PIL\n---\n")
	chefTestGit(t, "-C", f.plans.Root, "add", ".plans")
	chefTestGit(t, "-C", f.plans.Root, "commit", "-qm", "the work area")
	k := stcKitchenAt(t, f)
	k.adopt()
	if approve {
		k.approve()
	}

	bun, err := exec.LookPath("bun")
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Dir(k.host.Executable)
	writeSkillFixture(t, k.host.Executable, "fixture launcher")
	writeSkillFixture(t, filepath.Join(bin, "bun"), "#!/bin/sh\nexec "+shellQuote(bun)+" \"$@\"\n")
	if err := os.Chmod(filepath.Join(bin, "bun"), 0700); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(bun, "build", "../project-read.ts", "--target=bun", "--outfile", filepath.Join(bin, "jstack-project-read.js")).CombinedOutput(); err != nil {
		t.Fatalf("build the board reader: %v: %s", err, out)
	}
	program, err := initProgramID(k.host.Executable)
	if err != nil {
		t.Fatal(err)
	}
	if env := chefInitImageExec(f.place, k.host.Grants, k.host.Owner, program, chefTestImageArgs("img-1"), f.now, chefTestSigner(f.key), io.Discard); env.Exit != 0 {
		t.Fatalf("install fixture: %+v", env)
	}
	k.grantChiperus()
	return k
}

func stcKitchenAt(t *testing.T, f *chefFixture) *stcKitchen {
	home, err := filepath.EvalSymlinks(f.place.account)
	if err != nil {
		t.Fatal(err)
	}
	return &stcKitchen{t, f, initHost{Home: home, Grants: filepath.Join(home, "grants"), Executable: filepath.Join(home, "bin", "jstack"), Owner: uint32(os.Getuid())}}
}

// The chef grants Chiperus's actor key, the fixture's own, for the kitchen's current binding.
func (k *stcKitchen) grantChiperus() {
	k.t.Helper()
	f := k.f
	if _, err := chefSetActor(f.place.ctx, k.host, f.place.code.Root, hex.EncodeToString(f.key.Public().(ed25519.PublicKey)), func(_ ed25519.PublicKey, data []byte) ([]byte, error) {
		return ed25519.Sign(f.key, data), nil
	}); err != nil {
		k.t.Fatal(err)
	}
}

// The chef approves docs/greeting.md at main's tip, as jstack approve spec does.
func (k *stcKitchen) approve() {
	k.t.Helper()
	code := k.f.place.code
	revision := strings.TrimSpace(chefTestGit(k.t, "-C", code.Root, "rev-parse", "HEAD"))
	digest, err := specRequirements(k.f.place.ctx, code, "refs/heads/main", "docs/greeting.md", revision)
	if err != nil {
		k.t.Fatal(err)
	}
	b, _ := bindingRead(code)
	if r := k.f.run(k.f.place.approveSpec(b), "approve spec", "approve-"+revision[:12], approvalRequest{"docs/greeting.md", revision, digest}); r.Status != "done" {
		k.t.Fatalf("approve spec: %+v", r)
	}
}

// The chef rescopes the grant to actions, and grants Chiperus again under the new binding.
func (k *stcKitchen) rescope(actions ...string) {
	k.t.Helper()
	code := k.f.place.code
	b, _ := bindingRead(code)
	revision := b.Managed.CheckRevision
	if r := k.f.run(k.f.place.bindingScope(b), "binding scope", "scope-"+strings.Join(actions, "-"), bindingScopeRequest{b.Digest, []string{"src"}, actions, revision}); r.Status != "done" {
		k.t.Fatalf("binding scope: %+v", r)
	}
	k.grantChiperus()
}

// The chef adopts the plans branch's tip, as after his own commit there.
func (k *stcKitchen) adopt() {
	k.t.Helper()
	tip := k.f.plansTip()
	if r := k.f.must(k.f.writer().adopt(k.f.sign("plans adopt", "adopt-"+tip[:12], map[string]string{"commit": tip}), k.f.now)); r.Status != "done" {
		k.t.Fatalf("plans adopt: %+v", r)
	}
}

// The chef's own board edit: one signed plans write of mutation.
func (k *stcKitchen) chefWrites(op, mutation string) {
	k.t.Helper()
	var req plansWriteRequest
	if err := json.Unmarshal([]byte(`{"mutations":[`+mutation+`]}`), &req); err != nil {
		k.t.Fatal(err)
	}
	if r := k.f.must(k.f.writer().write(k.f.sign("plans write", op, req), k.f.now)); r.Status != "done" {
		k.t.Fatalf("the chef's edit: %+v", r)
	}
}

type stcReply struct {
	Status, Code, Reason, Next string
	Result                     json.RawMessage
	raw                        string
}

type stcCardReply struct{ Key, ID, Version string }

// publish_cards' result.
func (r stcReply) cards() []stcCardReply {
	var res struct{ Cards []stcCardReply }
	json.Unmarshal(r.Result, &res)
	return res.Cards
}

// One of Chiperus's routes, signed with her key as Chipolata signs it.
func (k *stcKitchen) call(route, op string, input map[string]any) stcReply {
	k.t.Helper()
	body, err := json.Marshal(input)
	if err != nil {
		k.t.Fatal(err)
	}
	b, _ := bindingRead(k.f.place.code)
	e := chefEnvelopeSigned{Operation: op, Destination: b.Binding.Kitchen, Verb: route, Request: body, Time: k.f.now.Unix()}
	payload, err := chefActorPayload(e)
	if err != nil {
		k.t.Fatal(err)
	}
	wire, _ := json.Marshal(chefSignedWire{Envelope: e, Signature: hex.EncodeToString(ed25519.Sign(k.f.key, payload))})
	reply, err := execProjectChef(k.f.place.ctx, k.host, route, k.f.place.code.Root, wire, k.f.now)
	var out bytes.Buffer
	writeProjectChef(&out, reply, err)
	r := stcReply{raw: out.String()}
	if err := json.Unmarshal(out.Bytes(), &r); err != nil {
		k.t.Fatalf("%s answered %s", route, out.String())
	}
	return r
}

// A publish_cards call into the work area, menu MGR1.
func (k *stcKitchen) publish(op string, cards ...map[string]any) stcReply {
	return k.publishIn(op, "work", cards...)
}

func (k *stcKitchen) publishIn(op, area string, cards ...map[string]any) stcReply {
	return k.call("publish_cards", op, map[string]any{"operation": op, "area": area, "menu": "MGR1", "cards": cards})
}

// Publishes cards and answers each card as publish_cards answered it.
func (k *stcKitchen) published(cards ...map[string]any) []stcCardReply {
	k.t.Helper()
	r := k.publish("p-setup", cards...)
	if r.Status != "done" {
		k.t.Fatalf("publish_cards: %s", r.raw)
	}
	return r.cards()
}

func (k *stcKitchen) admit(op string, card stcCardReply) stcReply {
	return k.call("admit_card", op, map[string]any{"operation": op, "card": card.ID, "version": card.Version})
}

// The cards read_board shows in Ready.
func (k *stcKitchen) ready() []string {
	k.t.Helper()
	r := k.call("read_board", "board", map[string]any{"lanes": []string{"ready"}})
	var res struct{ Cards []struct{ ID string } }
	json.Unmarshal(r.Result, &res)
	ids := []string{}
	for _, c := range res.Cards {
		ids = append(ids, c.ID)
	}
	return ids
}

// The card as the plans branch holds it, as the chef's board reads it.
func (k *stcKitchen) card(id string) boardCard {
	k.t.Helper()
	cards, err := boardCards(k.f.place.ctx, k.host, k.f.plans, "demo", k.f.plansTip())
	if err != nil {
		k.t.Fatal(err)
	}
	for _, c := range cards {
		if c.ID == id {
			return c
		}
	}
	return boardCard{}
}

func (k *stcKitchen) cardCount() int {
	cards, _ := boardCards(k.f.place.ctx, k.host, k.f.plans, "demo", k.f.plansTip())
	return len(cards)
}

// A card serving R-GR-1, proved by its test's check, owning one path in the grant.
func stcGreet(key string) map[string]any {
	return map[string]any{"key": key, "title": "Greet with hello", "words": "Say hello.", "requirements": []string{"R-GR-1"},
		"slices": []any{}, "depends_on": []string{}, "owned_paths": []string{"src/greet.ts"},
		"checks": []map[string]string{{"id": "greeting", "requirement": "R-GR-1", "slice": ""}}}
}

func stcWith(card map[string]any, field string, value any) map[string]any {
	out := map[string]any{}
	for k, v := range card {
		out[k] = v
	}
	out[field] = value
	return out
}

// A refusal with code naming reason, after which the plans branch is where it was before the call. Answers the reply.
func (k *stcKitchen) refusedUntouched(call func() stcReply, code, reason string) stcReply {
	k.t.Helper()
	tip := k.f.plansTip()
	r := call()
	if after := k.f.plansTip(); r.Status != "refused" || r.Code != code || !strings.Contains(r.Reason, reason) || after != tip {
		k.t.Fatalf("answered %s with the plans at %s, want refused %s naming %q and the plans still at %s", r.raw, after, code, reason, tip)
	}
	return r
}

// R-STC-2: with the checkout grant but no outcome approval, or the approval but no grant to publish, no card is written.
func TestPublishCardsNeedsTheOutcomeApprovalAndTheGrant(t *testing.T) {
	for _, tc := range []struct {
		name    string
		approve bool
		actions []string
		reason  string
	}{
		{"grant without approval", false, []string{"open", "publish"}, "the kitchen has no outcome approval"},
		{"approval without a grant", true, nil, "the kitchen has no checkout grant"},
		{"approval with a grant that does not publish", true, []string{"open"}, "the checkout grant does not allow publish"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			k := newSTCKitchen(t, tc.approve, tc.actions...)
			k.refusedUntouched(func() stcReply { return k.publish("p-1", stcGreet("greet")) }, "not-publishable", tc.reason)
		})
	}
}

// R-STC-6: each check that proves neither an approved requirement nor a Craft rule, a check for a tested requirement
// that does not run its test, and an owned path outside the grant refuses the card on its own, and nothing is written.
func TestPublishCardsRefusesACardOutsideItsApprovalOrGrant(t *testing.T) {
	check := func(id, requirement string) []map[string]string {
		return []map[string]string{{"id": id, "requirement": requirement, "slice": ""}}
	}
	for _, tc := range []struct {
		name   string
		card   map[string]any
		reason string
	}{
		{"owned path outside the grant", stcWith(stcGreet("g"), "owned_paths", []string{"secret/key.txt"}), "owned path secret/key.txt is outside the checkout grant"},
		{"requirement not approved", stcWith(stcWith(stcGreet("g"), "requirements", []string{"R-GR-9"}), "checks", check("lint", "R-GR-9")), "R-GR-9 has no outcome approval"},
		{"check that does not run the requirement's test", stcWith(stcGreet("g"), "checks", check("lint", "R-GR-1")), "check lint does not run R-GR-1's test, greets with hello"},
		{"check that does not detect the Craft rule", stcWith(stcWith(stcGreet("g"), "requirements", []string{"C-CODE-2"}), "checks", check("tidy", "C-CODE-2")), "check tidy does not detect Craft rule C-CODE-2"},
		{"check proving a requirement the card does not serve", stcWith(stcGreet("g"), "checks", check("greeting", "R-GR-2")), "check greeting proves R-GR-2, which the card does not serve"},
		{"check not in the check list", stcWith(stcGreet("g"), "checks", check("nowhere", "R-GR-1")), "check nowhere is not in the check list"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			k := newSTCKitchen(t, true, "open", "publish")
			k.refusedUntouched(func() stcReply { return k.publish("p-1", tc.card) }, "not-publishable", tc.reason)
		})
	}
}

// R-STC-7: one refused card refuses the whole call, and the valid card beside it is not written.
func TestPublishCardsRefusesTheWholeCallForOneRefusedCard(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	bad := stcWith(stcGreet("wave"), "checks", []map[string]string{{"id": "nowhere", "requirement": "R-GR-1", "slice": ""}})
	k.refusedUntouched(func() stcReply { return k.publish("p-1", stcGreet("greet"), bad) }, "not-publishable", "card 2 (wave): check nowhere is not in the check list")
}

// R-STC-7: a valid call writes every card and its menu in one plans commit.
func TestPublishCardsWritesEveryCardAndItsMenuInOneCommit(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	r := k.publish("p-1", stcGreet("greet"), stcWith(stcGreet("wave"), "title", "Wave"))
	var res struct{ Commit string }
	json.Unmarshal(r.Result, &res)
	files := strings.Fields(chefTestGit(t, "-C", k.f.plans.Root, "show", "--name-only", "--format=", res.Commit))
	want := []string{".plans/demo/menus/MGR1-cards.md", ".plans/demo/work/cards/PIL-1.md", ".plans/demo/work/cards/PIL-2.md"}
	if res.Commit != k.f.plansTip() || !slices.Equal(files, want) {
		t.Fatalf("answered %s; the commit at the tip holds %v, want %v", r.raw, files, want)
	}
}

// A card's depends_on may name another card of the call by its key.
func TestPublishCardsResolvesDependsOnByKey(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	cards := k.published(stcGreet("greet"), stcWith(stcWith(stcGreet("wave"), "title", "Wave"), "depends_on", []string{"greet"}))
	if got := k.card(cards[1].ID).DependsOn; !slices.Equal(got, []string{cards[0].ID}) {
		t.Fatalf("%s depends on %v, want [%s]", cards[1].ID, got, cards[0].ID)
	}
}

// Each card written is announced on the event log, and so is its menu.
func TestPublishCardsAnnouncesEachCardAndTheMenu(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	k.published(stcGreet("greet"), stcWith(stcGreet("wave"), "title", "Wave"))
	r := k.call("read_events", "events", map[string]any{"epoch": "", "after": 0, "limit": 100})
	var res struct{ Events []event }
	json.Unmarshal(r.Result, &res)
	var got []string
	for _, e := range res.Events {
		if e.Kind == "card" || e.Kind == "menu" {
			got = append(got, e.Kind+" "+e.Subject+" "+e.Outcome)
		}
	}
	if want := []string{"card PIL-1 created", "card PIL-2 created", "menu MGR1 created"}; !slices.Equal(got, want) {
		t.Fatalf("events %v, want %v", got, want)
	}
}

// Slices are written with their checks, each check on the slice it names.
func TestPublishCardsWritesSlicesAndTheirChecks(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := stcWith(stcGreet("greet"), "slices", []map[string]string{{"id": "en", "title": "English", "words": "Say hello."}, {"id": "fr", "title": "French", "words": "Say bonjour."}})
	card = stcWith(card, "checks", []map[string]string{{"id": "greeting", "requirement": "R-GR-1", "slice": "en"}, {"id": "greeting", "requirement": "R-GR-1", "slice": "fr"}})
	got := k.card(k.published(card)[0].ID).Checks
	if want := []boardCheck{{"greeting", "en", "a1"}, {"greeting", "fr", "a2"}}; !slices.Equal(got, want) {
		t.Fatalf("checks %v, want %v", got, want)
	}
}

// A card from a Detective Chip finding serves a Craft rule alone, which needs no approval record.
func TestPublishCardsWritesACardServingOnlyACraftRule(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := stcWith(stcWith(stcGreet("tidy"), "requirements", []string{"C-CODE-1"}), "checks", []map[string]string{{"id": "tidy", "requirement": "C-CODE-1", "slice": ""}})
	if r := k.publish("p-1", card); r.Status != "done" {
		t.Fatalf("answered %s, want done", r.raw)
	}
}

// R-STC-4: killed after its plans commit, the call run again answers the card it wrote, and there is no second.
func TestPublishCardsRepeatWritesNoSecondCard(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	crashProcess(t, "TestPublishCardsProcess", "slot-admitted", crashPlaces{k.f.place.code.Root, k.f.plans.Root, k.f.place.account}, nil)
	r := k.publish("p-1", stcGreet("greet"))
	if cards := r.cards(); len(cards) != 1 || cards[0].ID != "PIL-1" || k.cardCount() != 1 {
		t.Fatalf("the repeat answered %s with %d cards on the board, want PIL-1 alone", r.raw, k.cardCount())
	}
}

// The host in a process of its own: one publish_cards call, killed by SIGKILL at JSTACK_CRASH_AT.
func TestPublishCardsProcess(t *testing.T) {
	var places crashPlaces
	if !crashInput(t, &places) {
		t.Skip("run by TestPublishCardsRepeatWritesNoSecondCard")
	}
	k := stcKitchenAt(t, reopenChefFixture(t, places))
	t.Fatalf("the host outlived its crash point: %s", k.publish("p-1", stcGreet("greet")).raw)
}

// R-STC-4: the same key under a new operation links its card, with no new card and no new commit.
func TestPublishCardsLinksTheSameKeyUnderANewOperation(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	first := k.published(stcGreet("greet"))
	tip := k.f.plansTip()
	r := k.publish("p-2", stcGreet("greet"))
	if cards := r.cards(); len(cards) != 1 || cards[0].ID != first[0].ID || k.f.plansTip() != tip {
		t.Fatalf("the new call answered %s, want %s with no new commit", r.raw, first[0].ID)
	}
}

// A part only Chiperus changed since the card was written is rewritten, on the same card.
func TestPublishCardsRewritesAPartOnlyChiperusChanged(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	id := k.published(stcGreet("greet"))[0].ID
	k.publish("p-2", stcWith(stcGreet("greet"), "words", "Say hello twice."))
	if got := k.card(id).Words; got != "Say hello twice." {
		t.Fatalf("%s's words are %q, want the new words", id, got)
	}
}

// Her new title is written too.
func TestPublishCardsRetitlesACard(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	id := k.published(stcGreet("greet"))[0].ID
	k.publish("p-2", stcWith(stcGreet("greet"), "title", "Greet warmly"))
	if got := k.card(id).Title; got != "Greet warmly" {
		t.Fatalf("%s's title is %q, want the new title", id, got)
	}
}

// R-STC-5: written again as before after the chef's edit, the card keeps its ID and his words.
func TestPublishCardsAgainKeepsTheChefsEdit(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("edit-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"edit","field":"body","was":"Say hello.","to":"Say hello, warmly."}]}`)
	r := k.publish("p-2", stcGreet("greet"))
	if again := r.cards(); len(again) != 1 || again[0].ID != card.ID || k.card(card.ID).Words != "Say hello, warmly." {
		t.Fatalf("answered %s, and the card's words are %q", r.raw, k.card(card.ID).Words)
	}
}

// A part both the chef and Chiperus changed since it was written is refused as a conflict, naming it.
func TestPublishCardsRefusesAPartTheChefAlsoChanged(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("edit-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"edit","field":"body","was":"Say hello.","to":"Say hello, warmly."}]}`)
	k.refusedUntouched(func() stcReply { return k.publish("p-2", stcWith(stcGreet("greet"), "words", "Say hello twice.")) }, "not-publishable",
		"the chef changed its words since it was written, and this call changes them too")
}

// B1: an item the chef added, naming no check, is a change to the card's checks, so new checks from Chiperus conflict.
func TestPublishCardsRefusesChecksWhenTheChefAddedAnItem(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("add-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"addItem","text":"Lint is clean","how":"command","command":"true"}]}`)
	more := stcWith(stcWith(stcGreet("greet"), "requirements", []string{"R-GR-1", "R-GR-2"}), "checks",
		[]map[string]string{{"id": "greeting", "requirement": "R-GR-1", "slice": ""}, {"id": "lint", "requirement": "R-GR-2", "slice": ""}})
	k.refusedUntouched(func() stcReply { return k.publish("p-2", more) }, "not-publishable", "the chef changed its checks since it was written, and this call changes them too")
}

// A chef-added item is never dropped: once Chiperus has written the card again as before, new checks from her are
// still refused as a conflict while the item names no check.
func TestPublishCardsKeepsAChefAddedItemAfterARepublish(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("add-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"addItem","text":"Lint is clean","how":"command","command":"true"}]}`)
	k.publish("p-2", stcGreet("greet"))
	more := stcWith(stcWith(stcGreet("greet"), "requirements", []string{"R-GR-1", "R-GR-2"}), "checks",
		[]map[string]string{{"id": "greeting", "requirement": "R-GR-1", "slice": ""}, {"id": "lint", "requirement": "R-GR-2", "slice": ""}})
	k.refusedUntouched(func() stcReply { return k.publish("p-3", more) }, "not-publishable", "item a2, which the chef added and names no check")
}

// A slice with no words is refused with the call, not answered as an outcome to find out.
func TestPublishCardsRefusesASliceWithNoWords(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := stcWith(stcGreet("greet"), "slices", []map[string]string{{"id": "en", "title": "English", "words": ""}})
	k.refusedUntouched(func() stcReply { return k.publish("p-1", card) }, "not-publishable", "slice en has no words")
}

// An area that is not in the plans is named beside every other reason.
func TestPublishCardsNamesAnUnknownAreaWithTheOtherReasons(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	r := k.publishIn("p-1", "nowhere", stcWith(stcGreet("greet"), "owned_paths", []string{"secret/key.txt"}))
	if !strings.Contains(r.Reason, "nowhere is not an area") || !strings.Contains(r.Reason, "owned path secret/key.txt is outside the checkout grant") {
		t.Fatalf("answered %s, want both reasons", r.raw)
	}
}

// Every field of a card is required, as Chiperus's contract says.
func TestPublishCardsRefusesACardMissingAField(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := stcGreet("greet")
	delete(card, "depends_on")
	k.refusedUntouched(func() stcReply { return k.publish("p-1", card) }, "bad-request", "exactly")
}

// An approval record that is not what the chef signed approves nothing.
func TestPublishCardsRefusesAnApprovalTheChefDidNotSign(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	file := approvalRecordPath(k.f.place.code)
	data, _ := os.ReadFile(file)
	var rec map[string]map[string]any
	json.Unmarshal(data, &rec)
	rec["approval"]["spec"] = "docs/other.md"
	data, _ = json.Marshal(rec)
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	k.refusedUntouched(func() stcReply { return k.publish("p-1", stcGreet("greet")) }, "not-publishable", "the outcome approval is not the one the chef signed")
}

// R-STC-5: a card publish_cards wrote, unchanged since, moves to Ready.
func TestAdmitCardMovesAPublishedCardToReady(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.admit("a-1", card)
	if got := k.ready(); !slices.Equal(got, []string{card.ID}) {
		t.Fatalf("Ready holds %v, want [%s]", got, card.ID)
	}
}

// R-STC-5: the chef's edit since the card was written refuses its admission, naming the part and saying to write it
// again, and leaves the board as it was.
func TestAdmitCardRefusesAChangedSnapshot(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("edit-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"edit","field":"body","was":"Say hello.","to":"Say hello, warmly."}]}`)
	r := k.refusedUntouched(func() stcReply { return k.admit("a-1", card) }, "conflict", "its words changed since it was written")
	if !strings.Contains(r.Next, "publish_cards") {
		t.Fatalf("next is %q, want it to say to write the card again with publish_cards", r.Next)
	}
}

// R-STC-5: written again as before after the chef's edit, it is admitted.
func TestAdmitCardAdmitsACardWrittenAgainAfterTheChefsEdit(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("edit-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"edit","field":"body","was":"Say hello.","to":"Say hello, warmly."}]}`)
	again := k.publish("p-2", stcGreet("greet")).cards()[0]
	k.admit("a-1", again)
	if got := k.ready(); !slices.Equal(got, []string{card.ID}) {
		t.Fatalf("Ready holds %v, want [%s]", got, card.ID)
	}
}

// Asked for as before, an admitted card is linked where it is.
func TestPublishCardsAgainLinksAnAdmittedCard(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.admit("a-1", card)
	k.publish("p-2", stcGreet("greet"))
	if got := k.ready(); !slices.Equal(got, []string{card.ID}) {
		t.Fatalf("Ready holds %v, want [%s]", got, card.ID)
	}
}

// A title is not part of the snapshot: the chef's retitle leaves the card admissible.
func TestAdmitCardAdmitsACardTheChefRetitled(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("title-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"edit","field":"title","was":"Greet with hello","to":"Greet"}]}`)
	k.admit("a-1", k.publish("p-2", stcGreet("greet")).cards()[0])
	if got := k.ready(); !slices.Equal(got, []string{card.ID}) {
		t.Fatalf("Ready holds %v, want [%s]", got, card.ID)
	}
}

// B1: an item the chef added names no check, so the card's checks changed and it is not admitted.
func TestAdmitCardRefusesAnItemTheChefAdded(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("add-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"addItem","text":"Lint is clean","how":"command","command":"true"}]}`)
	_, version, _ := plansCardAt(k.f.place.ctx, k.f.plans, "demo", k.f.plansTip(), card.ID)
	k.refusedUntouched(func() stcReply { return k.admit("a-1", stcCardReply{card.Key, card.ID, version}) }, "not-admissible", "its checks changed since it was written")
}

// B1: written again as before, an item naming no check still keeps the card out of Ready.
func TestAdmitCardRefusesWhileAnItemNamesNoCheck(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.chefWrites("add-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[{"do":"addItem","text":"Lint is clean","how":"command","command":"true"}]}`)
	again := k.publish("p-2", stcGreet("greet")).cards()[0]
	k.refusedUntouched(func() stcReply { return k.admit("a-1", again) }, "not-admissible", "item a2 names no check in the check list")
}

// The grant is checked again at admission: once it no longer allows publish, no card reaches Ready.
func TestAdmitCardRechecksTheGrant(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	k.rescope("open")
	k.refusedUntouched(func() stcReply { return k.admit("a-1", card) }, "not-admissible", "the checkout grant does not allow publish")
}

// The approval each requirement was written under must still be the current one.
func TestAdmitCardRefusesAChangedApproval(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	code := k.f.place.code.Root
	writeSkillFixture(t, filepath.Join(code, "docs/greeting.md"), strings.Replace(stcSpec, "the greeting says hello", "the greeting says hello aloud", 1))
	chefTestGit(t, "-C", code, "commit", "-qam", "a louder greeting")
	k.approve()
	k.refusedUntouched(func() stcReply { return k.admit("a-1", card) }, "not-admissible", "the outcome approval of R-GR-1 is not the one it was written under")
}

// Only a card in Ideas is admitted.
func TestAdmitCardRefusesACardNotInIdeas(t *testing.T) {
	for _, tc := range []struct{ name, edit string }{
		{"in Ready", `{"do":"move","to":"ready"}`},
		{"archived", `{"do":"archive","archived":true}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			k := newSTCKitchen(t, true, "open", "publish")
			card := k.published(stcGreet("greet"))[0]
			k.chefWrites("move-1", `{"kind":"card","card":"`+card.ID+`","version":"`+card.Version+`","by":"Ben","actions":[`+tc.edit+`]}`)
			_, version, _ := plansCardAt(k.f.place.ctx, k.f.plans, "demo", k.f.plansTip(), card.ID)
			k.refusedUntouched(func() stcReply { return k.admit("a-1", stcCardReply{card.Key, card.ID, version}) }, "not-idea", "is not in Ideas")
		})
	}
}

// A card publish_cards did not write has no snapshot to admit it by.
func TestAdmitCardRefusesACardPublishCardsDidNotWrite(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	k.chefWrites("create-1", `{"kind":"create","by":"Ben","card":{"area":"work","title":"The chef's own"}}`)
	_, version, _ := plansCardAt(k.f.place.ctx, k.f.plans, "demo", k.f.plansTip(), "PIL-1")
	k.refusedUntouched(func() stcReply { return k.admit("a-1", stcCardReply{"", "PIL-1", version}) }, "no-snapshot", "publish_cards did not write it")
}

// Killed after its plans commit, admit_card run again answers that commit, and the card is in Ready once.
func TestAdmitCardRecoversAfterItsCommit(t *testing.T) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := k.published(stcGreet("greet"))[0]
	crashProcess(t, "TestAdmitCardProcess", "slot-admitted", stcAdmitInput{crashPlaces{k.f.place.code.Root, k.f.plans.Root, k.f.place.account}, card}, nil)
	tip := k.f.plansTip()
	r := k.admit("a-1", card)
	var res struct{ Commit string }
	json.Unmarshal(r.Result, &res)
	if r.Status != "done" || res.Commit != tip || !slices.Equal(k.ready(), []string{card.ID}) {
		t.Fatalf("the repeat answered %s at tip %s", r.raw, tip)
	}
}

type stcAdmitInput struct {
	Places crashPlaces
	Card   stcCardReply
}

// The host in a process of its own: one admit_card call, killed by SIGKILL at JSTACK_CRASH_AT.
func TestAdmitCardProcess(t *testing.T) {
	var in stcAdmitInput
	if !crashInput(t, &in) {
		t.Skip("run by TestAdmitCardRecoversAfterItsCommit")
	}
	k := stcKitchenAt(t, reopenChefFixture(t, in.Places))
	t.Fatalf("the host outlived its crash point: %s", k.admit("a-1", in.Card).raw)
}

// R-STC-8: a card with a look check needs its ready-to-build record, and each fault in the record refuses it alone.
func TestAdmitCardNeedsTheReadyToBuildRecord(t *testing.T) {
	for _, tc := range []struct{ name, record, reason string }{
		{"no record", "", "has no ready-to-build record, .plans/demo/menus/ready/PIL-1.json"},
		{"a requirement naming no check", `{"card":"PIL-1","writer":"Chiperus","reviewer":"Ben","requirements":[{"words":"The screen shows hello","check":""}]}`,
			"requirement 1 of its ready-to-build record names no check"},
		{"a check the card does not have", `{"card":"PIL-1","writer":"Chiperus","reviewer":"Ben","requirements":[{"words":"The screen shows hello","check":"lint"}]}`,
			"names check lint, which the card does not have"},
		{"no reviewer", `{"card":"PIL-1","writer":"Chiperus","reviewer":"","requirements":[{"words":"The screen shows hello","check":"screen"}]}`,
			"its ready-to-build record has no reviewer"},
		{"reviewed by its writer", `{"card":"PIL-1","writer":"Chiperus","reviewer":"Chiperus","requirements":[{"words":"The screen shows hello","check":"screen"}]}`,
			"its ready-to-build record was reviewed by its writer, Chiperus"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			k, card := stcLookedAt(t, tc.record)
			k.refusedUntouched(func() stcReply { return k.admit("a-1", card) }, "not-admissible", tc.reason)
		})
	}
}

// R-STC-8: with a sound ready-to-build record, the card the chef will look at is admitted.
func TestAdmitCardAdmitsALookedAtCardWithItsRecord(t *testing.T) {
	k, card := stcLookedAt(t, `{"card":"PIL-1","writer":"Chiperus","reviewer":"Ben","requirements":[{"words":"The screen shows hello","check":"screen"}]}`)
	k.admit("a-1", card)
	if got := k.ready(); !slices.Equal(got, []string{card.ID}) {
		t.Fatalf("Ready holds %v, want [%s]", got, card.ID)
	}
}

// A published card with a look check, and its ready-to-build record committed by hand, as nothing writes it yet.
func stcLookedAt(t *testing.T, record string) (*stcKitchen, stcCardReply) {
	k := newSTCKitchen(t, true, "open", "publish")
	card := stcWith(stcWith(stcGreet("screen"), "requirements", []string{"R-GR-1", "R-GR-2"}), "checks",
		[]map[string]string{{"id": "greeting", "requirement": "R-GR-1", "slice": ""}, {"id": "screen", "requirement": "R-GR-2", "slice": ""}})
	written := k.published(card)[0]
	if record != "" {
		writeSkillFixture(t, filepath.Join(k.f.plans.Root, ".plans/demo/menus/ready/PIL-1.json"), record)
		chefTestGit(t, "-C", k.f.plans.Root, "add", ".plans")
		chefTestGit(t, "-C", k.f.plans.Root, "commit", "-qm", "ready-to-build record")
		k.adopt()
	}
	return k, written
}
