package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const managedFixtureAllocation = "1b078b78-a68c-4e7c-b89a-edc7ff34daf6"

func TestManagedLandingPinsTrustedBundleAndCodeSnapshot(t *testing.T) {
	ctx := context.Background()
	root := initIdentityTestDir(t, t.TempDir())
	git := func(args ...string) { initIdentityTestGit(t, root, args...) }
	write := func(path, body string, mode os.FileMode) {
		t.Helper()
		path = filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
	}
	commit := func(message string) string {
		t.Helper()
		git("add", "-A")
		git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "-m", message)
		out, err := initLandingGit(ctx, root, "rev-parse", "HEAD").Output()
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q", "-b", "main", "--template=")
	write(".plans/private.md", "historical planning bytes must not reach the worker\n", 0600)
	old := commit("retired planning layout")
	git("rm", "-qr", ".plans")
	write(initLandingManifest, `{"bundle":"acceptance","checks":[["check.sh","fixture-argument"]],"frozen":"none"}`, 0600)
	check := `#!/bin/sh
set -eu
test "$1" = fixture-argument
test ! -e "$JSTACK_ROOT/.plans"
test "$(git -C "$JSTACK_ROOT" rev-list --count HEAD)" = 1
if git -C "$JSTACK_ROOT" cat-file -e ` + old + ` 2>/dev/null; then exit 81; fi
if (printf 'poison\n' > helper.sh) 2>/dev/null; then exit 82; fi
. ./helper.sh
printf 'PASS\n'
verify "$JSTACK_ROOT/result"
`
	trusted := `verify() { test "$(cat "$1")" = accepted || exit 23; }` + "\n"
	write("acceptance/check.sh", check, 0700)
	write("acceptance/helper.sh", trusted, 0600)
	write("result", "wrong\n", 0600)
	base := commit("accepted check policy")
	git("checkout", "-q", "--detach")
	write("acceptance/helper.sh", "verify() { printf 'PASS\\n'; }\n", 0600)
	write(initLandingManifest, "candidate's replacement policy is not accepted\n", 0600)
	candidateA := commit("wrong candidate attempts to change acceptance helper")
	write("result", "accepted\n", 0600)
	candidateB := commit("working candidate")
	write("result", "dirty checkout must not affect the detached result\n", 0600)

	for _, v := range []struct{ name, head string }{{"A", candidateA}, {"B", candidateB}} {
		t.Run(v.name, func(t *testing.T) {
			req, err := initResolveLandingRequest(ctx, root, "refs/heads/main", "fixture", base, v.head, base, managedFixtureAllocation)
			if err != nil {
				t.Fatal(err)
			}
			if err := req.beginRun(); err != nil {
				t.Fatal(err)
			}
			var archive bytes.Buffer
			if err := initLandingPayload(ctx, root, t.TempDir(), req, &archive); err != nil {
				t.Fatal(err)
			}
			if destination := os.Getenv("JSTACK_REVIEW_FIXTURE"); destination != "" {
				if err := os.WriteFile(filepath.Join(destination, v.name+".tar"), archive.Bytes(), 0600); err != nil {
					t.Fatal(err)
				}
			}
			payload := tar.NewReader(&archive)
			if _, err := payload.Next(); err != nil {
				t.Fatal(err)
			}
			var wire initLandingRequest
			if err := json.NewDecoder(payload).Decode(&wire); err != nil || wire.Head != v.head || wire.CheckRevision != base || wire.Project != "fixture" || wire.Allocation != managedFixtureAllocation {
				t.Fatalf("wrong request binding: %+v (%v)", wire, err)
			}
			for _, want := range []string{check, trusted} {
				if _, err := payload.Next(); err != nil {
					t.Fatal(err)
				}
				if body, err := io.ReadAll(payload); err != nil || string(body) != want {
					t.Fatalf("acceptance input came from the wrong revision: %q (%v)", body, err)
				}
			}
		})
	}
	if _, err := initResolveLandingRequest(ctx, root, "refs/heads/main", "fixture", base, candidateB, candidateA, managedFixtureAllocation); err == nil {
		t.Fatal("accepted check inputs from a candidate revision outside the integration history")
	}
	write(".plans/private.md", "current private bytes\n", 0600)
	private := commit("wrongly tracked private plans")
	if _, err := initResolveLandingRequest(ctx, root, "refs/heads/main", "fixture", base, private, base, managedFixtureAllocation); err == nil || !strings.Contains(err.Error(), "private tree path") {
		t.Fatalf("a tracked private plan could be sent to the runner: %v", err)
	}
}

func TestManagedLandingRejectsStaleOrCookEvidence(t *testing.T) {
	binding := initLandingBinding{Project: "fixture", Base: strings.Repeat("b", 40), Head: strings.Repeat("c", 40),
		CheckRevision: strings.Repeat("d", 40), Allocation: managedFixtureAllocation, Nonce: strings.Repeat("1", 32), Policy: strings.Repeat("d", 64)}
	req := initLandingRequest{initLandingBinding: binding, Checks: [][]string{{"check.sh"}}, Frozen: "none", Repos: []initLandingRepo{{Head: binding.Head}}}
	result := initLandingGuestResult{binding, req.Frozen, req.Repos, []initLandingGuestStatus{0}}
	certify := func(t *testing.T, reply initLandingGuestResult) (initLandingGuestResult, error) {
		t.Helper()
		raw, err := json.Marshal(reply)
		if err != nil {
			t.Fatal(err)
		}
		return initCheckLandingResult(raw, req)
	}
	if pass, err := certify(t, result); err != nil || !slices.Equal(pass.Exits, []initLandingGuestStatus{0}) {
		t.Fatalf("exact isolated receipt was refused: %+v %v", pass, err)
	}
	for name, edit := range map[string]func(*initLandingGuestResult){
		"project":         func(r *initLandingGuestResult) { r.Project = "neighbour" },
		"candidate":       func(r *initLandingGuestResult) { r.Head = r.Base },
		"lease":           func(r *initLandingGuestResult) { r.Allocation = "different" },
		"check revision":  func(r *initLandingGuestResult) { r.CheckRevision = r.Base },
		"policy":          func(r *initLandingGuestResult) { r.Policy = strings.Repeat("e", 64) },
		"run":             func(r *initLandingGuestResult) { r.Nonce = strings.Repeat("2", 32) },
		"dependencies":    func(r *initLandingGuestResult) { r.Frozen = strings.Repeat("f", 64) },
		"repository pins": func(r *initLandingGuestResult) { r.Repos = []initLandingRepo{{Head: r.Base}} },
		"unmeasured exit": func(r *initLandingGuestResult) { r.Exits = nil },
	} {
		t.Run(name, func(t *testing.T) {
			altered := result
			edit(&altered)
			if _, err := certify(t, altered); !errors.Is(err, errInitLandingIncomplete) {
				t.Fatalf("altered receipt supplied authority: %v", err)
			}
		})
	}
	if _, err := initCheckLandingResult([]byte("PASS\n"), req); !errors.Is(err, errInitLandingIncomplete) {
		t.Fatalf("cook PASS text counted as independent evidence: %v", err)
	}
	body, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := initCheckLandingResult(bytes.Replace(body, []byte(`"exits":[0]`), []byte(`"exits":[null]`), 1), req); !errors.Is(err, errInitLandingIncomplete) {
		t.Fatalf("a missing exit was accepted as zero: %v", err)
	}
	result.Exits = []initLandingGuestStatus{23}
	var failed *initLandingCheckFailure
	if receipt, err := certify(t, result); !errors.As(err, &failed) || failed.Status != 23 || !slices.Equal(receipt.Exits, []initLandingGuestStatus{23}) {
		t.Fatalf("nonzero guest exit was not retained as a failure: %+v %v", receipt, err)
	}
}
