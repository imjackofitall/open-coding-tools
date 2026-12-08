package main

import (
	"crypto/ed25519"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const chefTestImage = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

func chefTestImageArgs(op string) chefCLIArgs {
	return chefCLIArgs{verb: "init image", operation: op, owner: "chef",
		opts: []chefCLIOpt{{"image", chefTestImage}, {"cook-agent", "cook"}, {"model", "openai/model"}}}
}

// A bound fixture approved by a signed jstack init --image, with its installation ID and its reply.
func chefTestApproved(t *testing.T, f *chefFixture, grants string) (string, []byte) {
	t.Helper()
	env := chefInitImageExec(f.place, grants, uint32(os.Getuid()), "program", chefTestImageArgs("img-1"), f.now, chefTestSigner(f.key), io.Discard)
	if env.Exit != 0 {
		t.Fatalf("init --image = %+v", env)
	}
	var result struct{ Installation string }
	json.Unmarshal(env.Data.(opReply).Result, &result)
	reply, _ := json.Marshal(env.Data)
	return result.Installation, reply
}

func TestChefInitImage(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	f.live()
	c, grants, owner := f.place.code, t.TempDir(), uint32(os.Getuid())
	id, first := chefTestApproved(t, f, grants)
	if marker, _ := os.ReadFile(filepath.Join(c.Common, initMarker)); string(marker) != id+"\n" {
		t.Fatalf("marker %q, want %s", marker, id)
	}
	if g, err := initReadGrant(c, grants, owner, "program"); err != nil || g.Installation != id || g.Image != chefTestImage {
		t.Fatalf("approval %+v: %v", g, err)
	}
	if _, err := os.Stat(initStagedGrant(grants, id)); !os.IsNotExist(err) {
		t.Fatal("the staged approval was left behind")
	}
	// A repeat picks the recorded installation, so it is the same request and answers the same receipt.
	approval, _ := os.ReadFile(initRecord(c, grants))
	again := chefInitImageExec(f.place, grants, owner, "program", chefTestImageArgs("img-1"), f.now, chefTestSigner(f.key), io.Discard)
	if reply, _ := json.Marshal(again.Data); again.Exit != 0 || string(reply) != string(first) {
		t.Fatalf("repeat answered %s, want %s", reply, first)
	}

	// Another approval, while the marker holds this one's ID, is refused and writes nothing.
	other := chefInitImageExec(f.place, grants, owner, "program", chefTestImageArgs("img-2"), f.now, chefTestSigner(f.key), io.Discard)
	if other.Exit != 3 || other.Errors[0].Code != "installed" {
		t.Fatalf("second approval = %+v, want refused installed", other)
	}
	staged, _ := filepath.Glob(filepath.Join(grants, ".staged-*"))
	if now, _ := os.ReadFile(initRecord(c, grants)); string(now) != string(approval) || len(staged) != 0 {
		t.Fatalf("a refused approval wrote the grants folder: staged %v", staged)
	}
}

// The installation the marker test approves, the same in the killed host and in the parent.
var chefMarkerTestID = strings.Repeat("d", 64)

// The approval and the signed request of the marker test at a time, the same in the killed host and in its repeat.
func chefMarkerTestCall(t *testing.T, f *chefFixture, b *bindingFile, at time.Time) (grant, wire []byte, e chefEnvelopeSigned) {
	t.Helper()
	c := f.place.code
	g := initGrant{c.Root, c.Common, c.Device, c.Inode, uint32(os.Getuid()), chefMarkerTestID, chefTestImage, "program", "cook", "openai/model", ""}
	grant, _ = json.Marshal(initSignedGrant{g, ed25519.Sign(f.key, initGrantPayload(g))})
	body, _ := json.Marshal(initImageRequest{chefTestImage, "cook", "openai/model", chefMarkerTestID})
	wire = chefTestSign(t, f.key, chefEnvelopeSigned{Operation: "img-stop", Destination: b.Binding.Kitchen, Verb: "init image", Request: body, Time: at.Unix()})
	e, err := chefSigned(c, wire, "init image", at)
	if err != nil {
		t.Fatal(err)
	}
	return append(grant, '\n'), wire, e
}

// The host in a process of its own: one init image call, killed by SIGKILL at JSTACK_CRASH_AT.
func TestChefInitImageMarkerProcess(t *testing.T) {
	var places crashPlaces
	if !crashInput(t, &places) {
		t.Skip("run by TestChefInitImageRecoversAfterMarker")
	}
	f := reopenChefFixture(t, places)
	b, err := bindingRead(f.place.code)
	if err != nil {
		t.Fatal(err)
	}
	grant, wire, e := chefMarkerTestCall(t, f, b, f.now)
	_, err = chefRun(f.place.initImage(b, filepath.Join(f.place.account, "grants"), grant), wire, e, f.now)
	t.Fatalf("the host outlived its crash point: %v", err)
}

// A host killed after the marker, before it publishes, leaves the approval staged; a repeat once the claim is dead
// publishes it, signing nothing.
func TestChefInitImageRecoversAfterMarker(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	b := f.live()
	// The owner account's grants folder, where the host keeps approvals and any later chef call finds a staged one.
	c, grants, owner, id := f.place.code, filepath.Join(f.place.account, "grants"), uint32(os.Getuid()), chefMarkerTestID
	// The route's effects are staging, the marker, then publishing; the kill comes before the third.
	crashProcess(t, "TestChefInitImageMarkerProcess", "chef-effect-3", crashPlaces{c.Root, f.plans.Root, f.place.account}, nil)
	if marker, _ := os.ReadFile(filepath.Join(c.Common, initMarker)); string(marker) != id+"\n" {
		t.Fatalf("marker %q after the kill", marker)
	}
	if _, err := os.Stat(initRecord(c, grants)); !os.IsNotExist(err) {
		t.Fatal("the approval was published before the kill")
	}
	if _, err := os.Stat(initStagedGrant(grants, id)); err != nil {
		t.Fatalf("the killed host left no staged approval: %v", err)
	}

	later := f.now.Add(opClaimLife + time.Minute)
	_, wire, e := chefMarkerTestCall(t, f, b, later)
	reply, err := chefRun(f.place.initImage(b, grants, nil), wire, e, later)
	if err != nil || reply.Status != "done" {
		t.Fatalf("recovery = %+v, %v", reply, err)
	}
	if got, err := initReadGrant(c, grants, owner, "program"); err != nil || got.Installation != id {
		t.Fatalf("published approval %+v: %v", got, err)
	}
	if _, err := os.Stat(initStagedGrant(grants, id)); !os.IsNotExist(err) {
		t.Fatal("the staged approval was left behind")
	}
}

func TestChefInitRemove(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	f.live()
	c, grants := f.place.code, t.TempDir()
	id, _ := chefTestApproved(t, f, grants)
	chefTestGit(t, "-C", c.Root, "config", "core.hooksPath", "owner-hooks")
	writeSkillFixture(t, filepath.Join(c.Root, "kitchen", "git-hooks", "pre-commit"), "#!/bin/sh\n")
	j, err := initOpenAdoption(c, id)
	if err != nil {
		t.Fatal(err)
	}
	hooks := chefHooksExec(f.place, j, chefCLIArgs{verb: "hooks git", operation: "hooks-1", owner: "chef"}, f.now, chefTestSigner(f.key), nil, io.Discard)
	j.close()
	local := func(key string) string {
		return strings.TrimSpace(chefTestGit(t, "-C", c.Root, "config", "--local", "--get", key))
	}
	if hooks.Exit != 0 || local("core.hooksPath") != "kitchen/git-hooks" {
		t.Fatalf("hooks = %+v", hooks)
	}

	// Unsigned, it refuses before any effect.
	if code := chefInitCLI(initHost{}, c, uint32(os.Getuid()), chefCLIArgs{verb: "init remove"}, ""); code != 3 {
		t.Fatalf("unsigned remove exited %d, want 3", code)
	}
	if marker, _ := os.ReadFile(filepath.Join(c.Common, initMarker)); string(marker) != id+"\n" {
		t.Fatal("an unsigned remove touched the marker")
	}

	body, _ := json.Marshal(initRemoveRequest{id})
	file := filepath.Join(t.TempDir(), "remove.json")
	os.WriteFile(file, chefTestSign(t, f.key, chefEnvelopeSigned{Operation: "rm-1", Destination: kitchenID(c, f.ns), Verb: "init remove", Request: body, Time: f.now.Unix()}), 0600)
	a := chefCLIArgs{verb: "init remove", operation: "rm-1", signed: file}
	env := chefInitRemoveExec(f.place, grants, a, f.now, nil, nil, io.Discard)
	if env.Exit != 0 {
		t.Fatalf("remove = %+v", env)
	}
	for _, path := range []string{filepath.Join(c.Common, initMarker), filepath.Join(c.Common, initRemovalMarker), filepath.Join(c.Common, initAdoptionFile), initRecord(c, grants)} {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Fatalf("remove left %s", path)
		}
	}
	if local("core.hooksPath") != "owner-hooks" {
		t.Fatalf("core.hooksPath %q, want owner-hooks restored", local("core.hooksPath"))
	}
	first, _ := json.Marshal(env.Data)
	if again, _ := json.Marshal(chefInitRemoveExec(f.place, grants, a, f.now, nil, nil, io.Discard).Data); string(again) != string(first) {
		t.Fatalf("repeat answered %s, want %s", again, first)
	}
}

// Past its commit point a removal restores path by path: a path edited since adoption is someone else's, so it is left
// as it is and named, and the removal still ends done.
func TestChefInitRemoveLeavesAnEditedPath(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	f.live()
	c, grants := f.place.code, t.TempDir()
	id, _ := chefTestApproved(t, f, grants)
	writeSkillFixture(t, filepath.Join(c.Root, "kitchen", "git-hooks", "pre-commit"), "#!/bin/sh\n")
	j, err := initOpenAdoption(c, id)
	if err != nil {
		t.Fatal(err)
	}
	chefHooksExec(f.place, j, chefCLIArgs{verb: "hooks git", operation: "hooks-1", owner: "chef"}, f.now, chefTestSigner(f.key), nil, io.Discard)
	j.close()
	chefTestGit(t, "-C", c.Root, "config", "core.hooksPath", "the-chefs-own")

	body, _ := json.Marshal(initRemoveRequest{id})
	file := filepath.Join(t.TempDir(), "remove.json")
	os.WriteFile(file, chefTestSign(t, f.key, chefEnvelopeSigned{Operation: "rm-1", Destination: kitchenID(c, f.ns), Verb: "init remove", Request: body, Time: f.now.Unix()}), 0600)
	env := chefInitRemoveExec(f.place, grants, chefCLIArgs{verb: "init remove", operation: "rm-1", signed: file}, f.now, nil, nil, io.Discard)
	data, _ := json.Marshal(env.Data)
	if env.Exit != 0 || !strings.Contains(string(data), `"left":["core.hooksPath"]`) {
		t.Fatalf("remove = %s, want done naming core.hooksPath as left", data)
	}
	if got := strings.TrimSpace(chefTestGit(t, "-C", c.Root, "config", "--local", "--get", "core.hooksPath")); got != "the-chefs-own" {
		t.Fatalf("core.hooksPath %q, want the chef's edit left as it was", got)
	}
	if _, err := os.Lstat(filepath.Join(c.Common, initMarker)); !os.IsNotExist(err) {
		t.Fatal("the marker is still there")
	}
}
