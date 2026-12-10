package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStoppedReviewRelaunch(t *testing.T) {
	f := newChefFixture(t)
	code, ctx := f.place.code, f.place.ctx
	base := strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD"))
	b := f.bind("fixture")
	if r := f.run(f.place.bindingScope(b), "binding scope", "scope-1",
		bindingScopeRequest{b.Digest, []string{"src"}, []string{"open", "land"}, base}); r.Status != "done" {
		t.Fatalf("binding scope: %+v", r)
	}
	b = f.live()
	f.config("trail = \".plans/trail\"\n\n[team]\ncook_limit = 2\npark_minutes = 5\n")
	if r := f.run(f.place.kitchenSwitch(b, "on"), "kitchen on", "on-1", map[string]string{"state": "on"}); r.Status != "done" {
		t.Fatalf("switch on: %+v", r)
	}

	home, err := filepath.EvalSymlinks(f.place.account)
	if err != nil {
		t.Fatal(err)
	}
	host := initHost{Home: home, Grants: filepath.Join(home, "grants"), Executable: filepath.Join(home, "bin", "jstack"), Owner: uint32(os.Getuid())}
	writeSkillFixture(t, host.Executable, "fixture launcher")
	program, err := initProgramID(host.Executable)
	if err != nil {
		t.Fatal(err)
	}
	installed := chefInitImageExec(f.place, host.Grants, host.Owner, program, chefTestImageArgs("img-1"), f.now, chefTestSigner(f.key), io.Discard)
	if installed.Exit != 0 {
		t.Fatalf("install fixture: %+v", installed)
	}
	grant := func(key ed25519.PrivateKey) chefActorGrant {
		t.Helper()
		g, err := chefSetActor(ctx, host, code.Root, hex.EncodeToString(key.Public().(ed25519.PublicKey)), func(_ ed25519.PublicKey, data []byte) ([]byte, error) {
			return ed25519.Sign(f.key, data), nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return g
	}
	firstGrant := grant(f.key)
	key := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{1}, ed25519.SeedSize))
	currentGrant := grant(key)

	put := func(path string, value any) {
		t.Helper()
		if err := recordCommit(code, "fixture", 0, path, value); err != nil {
			t.Fatal(err)
		}
	}
	const card, writer, old = "PIL-1", "writer", "a0000000-0000-0000-0000-000000000001"
	chefTestGit(t, "-C", code.Root, "commit", "-qm", "candidate", "--allow-empty")
	candidate := strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD"))
	chefTestGit(t, "-C", code.Root, "update-ref", "refs/jstack/candidates/"+candidate, candidate)
	chefTestGit(t, "-C", code.Root, "update-ref", "refs/heads/main", base, candidate)
	oldLaunch := launchRecord{Allocation: old, Kitchen: b.Binding.Kitchen, Card: card, Operation: operationKey(b.Binding.Kitchen, "chiperus", "first"), Role: "review", State: "confirmed",
		Actor:   chefActor{Installation: firstGrant.Installation, Generation: firstGrant.Generation, Key: firstGrant.PublicKey},
		History: []launchStep{{"confirmed", nowText()}}, Review: &launchReview{Candidate: candidate, Base: base, Slice: card, Receipt: "gate", CheckRevision: base, PublicKey: "old reviewer"}}
	if err := launchStopped(ctx, host, code, &oldLaunch); err != nil {
		t.Fatal(err)
	}
	dir := cookRecords(code)
	patch := filepath.Join(dir, "review", writer, "candidate.patch")
	writeSkillFixture(t, patch, "sealed diff")
	put(filepath.Join(filepath.Dir(patch), "handin.json"), map[string]any{"candidate": candidate, "base": base, "card": card, "slice": card, "allocation": writer, "eligible": true, "diff_sha256": contentDigest([]byte("sealed diff"))})
	put(filepath.Join(dir, "gates", "gate.json"), map[string]any{"candidate": candidate, "outcome": "passed", "check_revision": base, "kitchen": b.Binding.Kitchen, "receipt": "gate"})
	station := stationRecord{Slice: card, Card: card, Allocation: writer, Path: code.Root, Base: base, State: "sealed", Candidate: candidate}
	put(stationFile(code, card), station)
	put(reservationsFile(code), reservations{Slices: map[string]reservation{card: {Card: card, Allocation: writer}}})

	call := func(route, op string, input any) []byte {
		t.Helper()
		body, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		e := chefEnvelopeSigned{Operation: op, Destination: b.Binding.Kitchen, Verb: route, Request: body, Time: f.now.Unix()}
		payload, err := chefActorPayload(e)
		if err != nil {
			t.Fatal(err)
		}
		wire, err := json.Marshal(chefSignedWire{Envelope: e, Signature: hex.EncodeToString(ed25519.Sign(key, payload))})
		if err != nil {
			t.Fatal(err)
		}
		reply, err := execProjectChef(ctx, host, route, code.Root, wire, f.now)
		var out bytes.Buffer
		writeProjectChef(&out, reply, err)
		return out.Bytes()
	}
	ask := func(op, replaces string) []byte {
		return call("request_review", op, map[string]string{"operation": op, "candidate": candidate, "card": card, "replaces": replaces})
	}
	hints := call("line_check", "line", map[string]bool{"recover_reviews": true})
	var pending struct {
		Result struct {
			Relaunches []map[string]string `json:"review_relaunches"`
		}
	}
	if err := json.Unmarshal(hints, &pending); err != nil || len(pending.Result.Relaunches) != 1 || pending.Result.Relaunches[0]["allocation"] != old {
		t.Fatalf("startup cannot find the stopped review: %s", hints)
	}

	const op = "relaunch-1"
	keyID := operationKey(b.Binding.Kitchen, "chiperus", op)
	opPath := filepath.Join(opKitchenDir(code), opFile(keyID))
	opened := filepath.Join(t.TempDir(), "opened")
	shim := filepath.Join(home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh")
	writeSkillFixture(t, shim, "#!/bin/sh\nset -eu\n/usr/bin/grep -q '"+old+"' "+shellQuote(opPath)+"\nprintf '%s\\n' \"$@\" >> "+shellQuote(opened)+"\n")
	first := ask(op, old)
	var reply struct {
		Status  string
		Receipt struct{ Allocation, Station string }
	}
	if err := json.Unmarshal(first, &reply); err != nil || reply.Status != "accepted" || reply.Receipt.Allocation == "" || reply.Receipt.Allocation == old {
		t.Fatalf("relaunch = %s, want a fresh allocation", first)
	}
	id := reply.Receipt.Allocation
	launched, found, err := launchRead(code, id)
	if err != nil || !found || launched.Actor.Generation != currentGrant.Generation || launched.Review == nil ||
		launched.Review.Candidate != candidate || launched.Review.Receipt != "gate" || launched.Review.Follows != old {
		t.Fatalf("fresh launch = %+v, %v, want the same candidate under the current grant", launched, err)
	}
	if got, err := stationRun(ctx, reply.Receipt.Station, "rev-parse", "HEAD"); err != nil || got != candidate {
		t.Fatalf("fresh station HEAD %q, %v, want %s", got, err, candidate)
	}
	if data, err := os.ReadFile(opened); err != nil || !strings.Contains(string(data), "--request-id="+id+"\n") {
		t.Fatalf("pane not opened after recording intent: %s, %v", data, err)
	}
	if again := ask(op, old); !bytes.Equal(first, again) {
		t.Fatalf("replayed relaunch = %s, first was %s", again, first)
	}
	if data, err := os.ReadFile(opened); err != nil || strings.Count(string(data), "--request-id=") != 1 {
		t.Fatalf("replay opened another pane: %s, %v", data, err)
	}

	refuse := func(op, replaces, want string) {
		t.Helper()
		before := eventTestAll(t, code)
		got := ask(op, replaces)
		var r struct{ Status, Code string }
		if err := json.Unmarshal(got, &r); err != nil || r.Status != "refused" || r.Code != want {
			t.Fatalf("%s = %s, want %s", op, got, want)
		}
		if after := eventTestAll(t, code); len(after) != len(before) {
			t.Fatalf("%s changed the event count from %d to %d", op, len(before), len(after))
		}
	}
	refuse(op, id, "conflict")
	refuse("racing", old, "review-active")
	if err := launchStopped(ctx, host, code, &launched); err != nil {
		t.Fatal(err)
	}
	refuse("old-again", old, "stale-review")
	station.Candidate = strings.Repeat("e", 40)
	put(stationFile(code, card), station)
	refuse("superseded", id, "stale-candidate")
	station.Candidate = candidate
	put(stationFile(code, card), station)
	put(reservationsFile(code), reservations{})
	refuse("landed", id, "stale-candidate")
	put(reservationsFile(code), reservations{Slices: map[string]reservation{card: {Card: card, Allocation: writer}}})
	put(filepath.Join(dir, "reviews", id+".json"), map[string]string{"candidate": candidate, "verdict": "passed"})
	refuse("has-verdict", id, "review-has-verdict")
}
