package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitGrantCannotBeCreatedByCheckoutBinary(t *testing.T) {
	image := "sha256:" + strings.Repeat("a", 64)
	if code := dispatch([]string{"init", "--image", image, "--cook-agent", "approved-cook", "--model", "openai-codex/gpt-6.2-sol", "--owner", "test"}); code != 3 {
		t.Fatalf("checkout binary approval exited %d, wanted refusal", code)
	}
	if code := dispatch([]string{"init", "--remove"}); code != 3 {
		t.Fatalf("checkout binary revocation exited %d, wanted refusal", code)
	}
}

func TestInitGrant(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("/usr/bin/git", args...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null"}
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	main := filepath.Join(base, "main")
	git("init", "-q", "--template=", main)
	git("-C", main, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "first", "--allow-empty")
	c, err := initIdentity(main)
	if err != nil {
		t.Fatal(err)
	}
	owner := uint32(os.Getuid())
	key := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	ownerDir := filepath.Join(c.Common, "jstack")
	if err := os.Mkdir(ownerDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ownerDir, "owner.pub"), []byte(hex.EncodeToString(key.Public().(ed25519.PublicKey))+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	sign := func(_ ed25519.PublicKey, payload []byte) ([]byte, error) {
		return ed25519.Sign(key, payload), nil
	}
	dir := t.TempDir()
	const program = "the installed jstack digest"
	image := "sha256:" + strings.Repeat("a", 64)
	const model = "openai-codex/gpt-6.2-sol"
	if _, err := initReadGrant(c, dir, owner, program); err == nil {
		t.Fatal("fresh checkout was approved")
	}
	denied := errors.New("owner cancelled")
	if err := initApprove(c, dir, strings.Repeat("e", 64), image, "approved-cook", model, "", owner, program, func(ed25519.PublicKey, []byte) ([]byte, error) {
		return nil, denied
	}); !errors.Is(err, denied) {
		t.Fatalf("approval did not respect a refused signature: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(c.Common, initMarker)); !os.IsNotExist(err) {
		t.Fatalf("refused approval left an installation marker: %v", err)
	}
	if err := initApprove(c, dir, strings.Repeat("e", 64), image, "approved-cook", model, "chipolata", owner, program, sign); err != nil {
		t.Fatal(err)
	}
	if g, err := initReadGrant(c, dir, owner, program); err != nil || g.Image != image || g.CookAgent != "approved-cook" || g.Model != model || g.CookRuntime != "chipolata" {
		t.Fatalf("owner's grant: %v, image %q", err, g.Image)
	}
	if err := initApprove(c, dir, strings.Repeat("f", 64), "sha256:"+strings.Repeat("b", 64), "other-cook", "openai/other", "", owner, program, sign); err == nil {
		t.Fatal("a second grant replaced the original without revocation")
	}
	record := initRecord(c, dir)
	original, err := os.ReadFile(record)
	if err != nil {
		t.Fatal(err)
	}
	var forged initSignedGrant
	if err := json.Unmarshal(original, &forged); err != nil {
		t.Fatal(err)
	}
	for _, change := range []struct {
		name string
		edit func(*initGrant)
	}{
		{"model", func(g *initGrant) { g.Model = "openai/other" }},
		{"cook runtime", func(g *initGrant) { g.CookRuntime = "omp" }},
	} {
		tampered := forged
		change.edit(&tampered.Grant)
		changed, err := json.Marshal(tampered)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(record, changed, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := initReadGrant(c, dir, owner, program); err == nil {
			t.Fatalf("changing the %s while keeping the signature changed approval", change.name)
		}
	}
	if err := os.WriteFile(record, original, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := initReadGrant(c, dir, owner, "a newer binary digest"); err == nil {
		t.Fatal("the new program inherited an old grant")
	}
	clone := filepath.Join(base, "clone")
	git("clone", "-q", "--template=", main, clone)
	other, err := initIdentity(clone)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := initReadGrant(other, dir, owner, program); err == nil {
		t.Fatal("separate clone inherited checkout approval")
	}
	station := filepath.Join(main, ".stations", "First")
	git("-C", main, "worktree", "add", "-qb", "slice/First", station)
	linked, err := initIdentity(station)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(initRecord(other, dir), original, 0600); err != nil {
		t.Fatal(err)
	}
	nonce, err := os.ReadFile(filepath.Join(c.Common, initMarker))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(other.Common, initMarker), nonce, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := initReadGrant(other, dir, owner, program); err == nil {
		t.Fatal("a separately cloned checkout accepted a copied grant and marker")
	}
	if _, err := initReadGrant(linked, dir, owner, program); err != nil {
		t.Fatalf("registered station lost approval: %v", err)
	}
	if err := initRevoke(c, dir); err != nil {
		t.Fatal(err)
	}
	if _, err := initReadGrant(linked, dir, owner, program); err == nil {
		t.Fatal("station retained revoked approval")
	}
	if err := initRevoke(c, dir); err != nil {
		t.Fatalf("a second removal did not leave the checkout alone: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(c.Common, initMarker)); !os.IsNotExist(err) {
		t.Fatalf("owned installation marker was not removed: %v", err)
	}
	if _, err := os.Lstat(record); !os.IsNotExist(err) {
		t.Fatalf("revocation left the grant: %v", err)
	}
}
