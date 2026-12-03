package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitRemovalRestoresAdoption(t *testing.T) {
	src, kitchen := skillsFixture(t, false, "fast-checks", "existing")
	git := func(args ...string) string {
		t.Helper()
		out, err := copyGit(kitchen, args...)
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return copyTrim(out)
	}
	git("init", "-q", "--template=")
	git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "first", "--allow-empty")
	git("config", "core.hooksPath", "owner-hooks")
	git("config", "jstack.hooks.chain", "previous-chain")
	c, err := initAdoptionCheckout(kitchen)
	if err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(c.Root, "subdir")
	if err := os.Mkdir(nested, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := initAdoptionCheckout(nested); err == nil || !strings.Contains(err.Error(), "main checkout root") {
		t.Fatalf("nested destination not rejected: %v", err)
	}
	alias := filepath.Join(t.TempDir(), "checkout")
	if err := os.Symlink(c.Root, alias); err != nil {
		t.Fatal(err)
	}
	if resolved, err := initAdoptionCheckout(alias); err != nil || resolved.Root != c.Root {
		t.Fatalf("checkout alias did not resolve to the approved destination: %+v %v", resolved, err)
	}
	grants := t.TempDir()
	id := strings.Repeat("a", 64)
	key := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	g := initGrant{Root: c.Root, Common: c.Common, Device: c.Device, Inode: c.Inode, Owner: uint32(os.Getuid()), Installation: id, Image: "sha256:" + id, Program: "installed-launcher", CookAgent: "approved-cook", Model: "openai-codex/gpt-6.2-sol"}
	b, err := json.Marshal(initSignedGrant{g, ed25519.Sign(key, initGrantPayload(g))})
	if err != nil {
		t.Fatal(err)
	}
	writeSkillFixture(t, filepath.Join(c.Common, "jstack", "owner.pub"), hex.EncodeToString(key.Public().(ed25519.PublicKey))+"\n")
	writeSkillFixture(t, filepath.Join(c.Common, initMarker), id+"\n")
	writeSkillFixture(t, initRecord(c, grants), string(b))
	if _, err := initReadGrant(c, grants, g.Owner, g.Program); err != nil {
		t.Fatal(err)
	}
	const settings = `{"includeCoAuthoredBy":false}`
	settingPath := filepath.Join(c.Root, ".claude", "settings.json")
	writeSkillFixture(t, settingPath, settings)
	if err := os.Chmod(settingPath, 0640); err != nil {
		t.Fatal(err)
	}
	writeSkillFixture(t, filepath.Join(src, "git-hooks", "pre-commit"), "#!/bin/sh\nexit 0\n")
	writeSkillFixture(t, filepath.Join(src, "hooks", "archive-not-delete.sh"), "#!/bin/sh\nexit 0\n")
	skillDir := filepath.Join(c.Root, copySkillsDir)
	if err := os.MkdirAll(skillDir, 0755); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(skillDir, "existing")
	target, err := copySkillTarget(src, kitchen)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(target, "existing"), existing); err != nil {
		t.Fatal(err)
	}
	j, err := initOpenAdoption(c, id)
	if err != nil {
		t.Fatal(err)
	}
	for _, apply := range []func() (envelope, error){
		func() (envelope, error) { return copySync(src, c.Root, true, false, j) },
		func() (envelope, error) { return copyClaudeHooks(c.Root, false, j) },
		func() (envelope, error) { return copyGitHooks(c.Root, false, j) },
	} {
		if env, err := apply(); err != nil || !env.Ok {
			t.Fatalf("adoption failed: %v %v", env.Errors, err)
		}
	}
	j.close()
	if got := git("config", "--local", "--get", "core.hooksPath"); got != "kitchen/git-hooks" {
		t.Fatalf("hooks not installed: %s", got)
	}
	if data, err := os.ReadFile(settingPath); err != nil || string(data) == settings {
		t.Fatalf("Claude hooks not installed: %s %v", data, err)
	}
	run := filepath.Join(c.Root, ".scratch", "prep", "runs", "fixture.json")
	writeSkillFixture(t, run, fmt.Sprintf(`{"id":"fixture","repo":%q,"route":"kitchen","approval":%q}`, c.Root, id))
	if err := initRevoke(c, grants); err == nil || !strings.Contains(err.Error(), "prep undo") {
		t.Fatalf("unrestored Prep run was not reported: %v", err)
	}
	if _, err := initReadGrant(c, grants, g.Owner, g.Program); err == nil {
		t.Fatal("Prep cleanup kept the revoked grant usable")
	}
	writeSkillFixture(t, run, fmt.Sprintf(`{"id":"fixture","repo":%q,"route":"kitchen","approval":%q,"undoneAt":"finished"}`, c.Root, id))
	worker := filepath.Join(c.Root, "kitchen", "worker.md")
	writeSkillFixture(t, worker, "user edit")
	if err := initRevoke(c, grants); err == nil || !strings.Contains(err.Error(), "kitchen/worker.md was edited") {
		t.Fatalf("owner edit was not reported: %v", err)
	}
	if data, err := os.ReadFile(worker); err != nil || string(data) != "user edit" {
		t.Fatalf("owner edit was lost: %q %v", data, err)
	}
	writeSkillFixture(t, worker, "worker rules")
	git("config", "jstack.unrelated", "owner value")
	for range 2 {
		if err := initRevoke(c, grants); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range []string{filepath.Join(c.Root, "kitchen"), filepath.Join(skillDir, "fast-checks"), filepath.Join(c.Common, initAdoptionFile), filepath.Join(c.Common, initRemovalMarker), initRecord(c, grants)} {
		if _, err := os.Lstat(path); !os.IsNotExist(err) {
			t.Fatalf("adoption left %s: %v", path, err)
		}
	}
	if link, err := os.Readlink(existing); err != nil || link != filepath.Join(target, "existing") {
		t.Fatalf("the pre-existing link was changed: %q %v", link, err)
	}
	if data, err := os.ReadFile(settingPath); err != nil || string(data) != settings {
		t.Fatalf("Claude settings not restored: %s %v", data, err)
	}
	if st, err := os.Stat(settingPath); err != nil || st.Mode().Perm() != 0640 {
		t.Fatalf("Claude settings mode not restored: %v %v", st, err)
	}
	for key, want := range map[string]string{"core.hooksPath": "owner-hooks", "jstack.hooks.chain": "previous-chain", "jstack.unrelated": "owner value"} {
		if got := git("config", "--local", "--get", key); got != want {
			t.Fatalf("%s: got %q, want %q", key, got, want)
		}
	}
}
