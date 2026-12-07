package main

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func checkManagedToolchainApproval(t *testing.T, c initCheckout, host initHost, sealed initManagedCandidate,
	current func(context.Context) (initManagedReviewState, error),
) {
	t.Helper()
	ctx := t.Context()
	owner := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize)) // Disposable project's existing signed owner.
	installed, err := initReadSignedGrant(c, host.Grants)
	if err != nil {
		t.Fatal(err)
	}
	write := func(path string, data []byte, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		stage, err := os.CreateTemp(filepath.Dir(path), ".fixture-")
		if err != nil {
			t.Fatal(err)
		}
		defer os.Remove(stage.Name())
		if _, err := stage.Write(data); err != nil {
			t.Fatal(err)
		}
		if err := stage.Chmod(mode); err != nil {
			t.Fatal(err)
		}
		if err := stage.Close(); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(stage.Name(), path); err != nil {
			t.Fatal(err)
		}
	}
	// Real executable bytes exercise pinned identity only. No Tart process is
	// substituted for the VM: the approved fixture image is not provisioned.
	tart := initLandingTart(host)
	executable, err := os.ReadFile("/usr/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	write(tart, executable, 0700)
	pin, err := initProgramID(tart)
	if err != nil {
		t.Fatal(err)
	}
	approval := initManagedToolchainApproval{Installation: installed.Grant.Installation, Project: sealed.Authority.Project,
		GrantDigest: sealed.Authority.GrantDigest, Protocol: "jstack-landing-v6", Toolchain: initLandingToolchain{
			Image: "registry.invalid/fixture/verifier@sha256:" + strings.Repeat("1", 64), Tart: pin, Guest: strings.Repeat("b", 64),
		}}
	path := filepath.Join(host.Grants, "landing-toolchains", initManagedToolchainName(approval.Installation, approval.Project))
	sign := func(a initManagedToolchainApproval, key ed25519.PrivateKey) {
		t.Helper()
		body, err := json.Marshal(initSignedManagedToolchain{a, ed25519.Sign(key, initManagedToolchainPayload(a))})
		if err != nil {
			t.Fatal(err)
		}
		write(path, body, 0600)
	}
	verify := func(expected initLandingToolchain, refusal string) {
		t.Helper()
		lock, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()
		err = initManagedValidateMeasurementToolchain(ctx, c, host, sealed, expected, current)
		if refusal == "" && err != nil || refusal != "" && (err == nil || !strings.Contains(err.Error(), refusal)) {
			t.Fatalf("expected signed toolchain result %q: %v", refusal, err)
		}
	}
	_, otherKey := managedFixtureActor("not-the-owner", 3)
	sign(approval, otherKey)
	verify(approval.Toolchain, "not signed by the current installed owner")
	for _, change := range []func(*initManagedToolchainApproval){
		func(a *initManagedToolchainApproval) { a.Protocol = "jstack-landing-v5" },
		func(a *initManagedToolchainApproval) { a.GrantDigest = strings.Repeat("e", 64) },
		func(a *initManagedToolchainApproval) { a.Project = "unrelated" },
		func(a *initManagedToolchainApproval) { a.Installation = strings.Repeat("e", 64) },
	} {
		changed := approval
		change(&changed)
		sign(changed, owner)
		verify(approval.Toolchain, "does not match this installation, current project grant and v6 protocol")
	}
	sign(approval, owner)
	verify(approval.Toolchain, "")
	if receipt, err := initRunManagedCandidate(ctx, c, host, sealed.ID, current); err == nil ||
		!strings.Contains(err.Error(), "provision the pinned macOS landing image") || receipt.Candidate != "" {
		t.Fatalf("signed pins stood in for a provisioned image or yielded a receipt: %+v %v", receipt, err)
	}
	next := approval
	next.Toolchain.Guest = strings.Repeat("d", 64)
	sign(next, owner)
	verify(approval.Toolchain, "no longer approved")
	verify(next.Toolchain, "")
	write(tart, append(executable, '\n'), 0700)
	verify(next.Toolchain, "installed Tart changed")
	write(tart, executable, 0700)

	oldLauncher := host.Executable + ".fixture-original"
	if err := os.Rename(host.Executable, oldLauncher); err != nil {
		t.Fatal(err)
	}
	defer os.Rename(oldLauncher, host.Executable)
	write(host.Executable, executable, 0700)
	verify(next.Toolchain, "jstack changed; the owner must renew approval")
	if err := os.Rename(oldLauncher, host.Executable); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	verify(next.Toolchain, "no current owner-approved landing toolchain")

	candidatePath, err := initManagedCandidateCheckPath(host, sealed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(candidatePath); err != nil || len(entries) != 2 {
		t.Fatalf("negative toolchain proof created a receipt: %v %v", entries, err)
	}
}
