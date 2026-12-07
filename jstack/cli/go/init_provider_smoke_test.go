package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"os"
	"os/user"
	"path/filepath"
	"testing"
)

func TestInitVMCurrentProvider(t *testing.T) {
	image, omp := os.Getenv("JSTACK_INIT_VM_PROVIDER_IMAGE"), os.Getenv("JSTACK_INIT_VM_PROVIDER_OMP")
	if image == "" || omp == "" {
		t.Skip("set an exact local runner image and Mac omp binary to exercise a leased cook")
	}
	model := os.Getenv("JSTACK_INIT_VM_PROVIDER_MODEL")
	if !initModelID.MatchString(model) {
		t.Fatal("set the exact configured provider/model")
	}
	account, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}

	// The fixture owns its own Git history, approval and lease. No project
	// checkout, production approval or personal brief enters the container.
	root := initIdentityTestRepo(t, filepath.Join(t.TempDir(), "kitchen"))
	c := initIdentityTestGet(t, root)
	write := func(path, value string) {
		t.Helper()
		initIdentityTestDir(t, filepath.Dir(path))
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(root, "fixture.txt"), "synthetic file\n")
	initIdentityTestGit(t, root, "add", "fixture.txt")
	initIdentityTestGit(t, root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Archive fixture")
	station := filepath.Join(root, ".stations", "Smoke")
	initIdentityTestGit(t, root, "worktree", "add", "-b", "slice/Smoke", station)
	key := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	write(filepath.Join(c.Common, "jstack", "owner.pub"), hex.EncodeToString(key.Public().(ed25519.PublicKey)))
	host := initHost{Home: account.HomeDir, OMP: omp, Grants: t.TempDir(), Owner: uint32(os.Getuid())}
	const program = "fixture launcher"
	if err := initApprove(c, host.Grants, hex.EncodeToString(make([]byte, 32)), image, "fixture-cook", model, "", host.Owner, program, func(_ ed25519.PublicKey, payload []byte) ([]byte, error) {
		return ed25519.Sign(key, payload), nil
	}); err != nil {
		t.Fatal(err)
	}
	grant, err := initReadGrant(c, host.Grants, host.Owner, program)
	if err != nil {
		t.Fatal(err)
	}
	const marker = "KT3-LOCAL-PROVIDER-OK"
	write(filepath.Join(c.Common, "worktrees", "Smoke", "jstack-lease.json"), `{"slice":"Smoke","holder":"fixture","since":"2026-01-01","card":"KT-3"}`)
	write(filepath.Join(root, ".scratch", "orchestration", "sent", "Smoke.md"), "Use the write tool to replace fixture.txt with a single line: "+marker+". Then reply with exactly "+marker+".")
	if err := initSession(initIdentityTestGet(t, station), grant, host, []string{"cook"}, nil); err != nil {
		t.Fatalf("leased cook did not complete: %v", err)
	}
	patches, err := filepath.Glob(filepath.Join(station, ".scratch", "handoff-*.patch"))
	if err != nil || len(patches) != 1 {
		t.Fatalf("expected exactly one cook handoff, got %v (%v)", patches, err)
	}
	f := filepath.Join(station, "fixture.txt")
	if got, err := os.ReadFile(f); err != nil || string(got) != "synthetic file\n" {
		t.Fatalf("cook changed the host file before handoff review: %q (%v)", got, err)
	}
	initIdentityTestGit(t, station, "apply", patches[0])
	if got, err := os.ReadFile(f); err != nil || string(got) != marker+"\n" {
		t.Fatalf("handoff did not apply the requested edit: %q (%v)", got, err)
	}
}
