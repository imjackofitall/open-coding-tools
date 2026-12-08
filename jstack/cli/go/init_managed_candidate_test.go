package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
)

const managedCandidateSpec = "spec.md"
const managedCandidateRequirement = "REQ-FIXTURE-1"

func checkManagedCandidateHandIn(t *testing.T, main initCheckout, host initHost, install string, grant initGrant, source string) {
	t.Helper()
	ctx := t.Context()
	write := func(path, text string, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}
	git := func(root string, args ...string) {
		t.Helper()
		initIdentityTestGit(t, root, args...)
	}
	quote := func(value any) string {
		b, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	const project = "fixture"
	const integration = "refs/heads/main"
	const brief = "Owns: file.txt\n"
	const slice = "Managed"
	out, err := initLandingGit(ctx, main.Root, "rev-parse", "--verify", integration).Output()
	if err != nil {
		t.Fatal(err)
	}
	base := strings.TrimSpace(string(out))
	plans := initIdentityTestDir(t, t.TempDir())
	git(plans, "init", "-q", "-b", "main", "--template=")
	write(filepath.Join(plans, ".plans", project, "README.md"), "---\ntitle: Fixture\nprefix: WORK\n---\n", 0600)
	git(plans, "add", ".plans")
	git(plans, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture private board")
	share := filepath.Join(install, "share", "jstack")
	admission := quote(filepath.Join(share, "executive-chef", "spec-card-admission.ts"))
	owner := quote(filepath.Join(share, "executive-chef", "spec-card-owner.ts"))
	proof := quote(filepath.Join(share, "dashboard", "core", "cards", "proof.ts"))
	request := quote(map[string]any{"code": main.Root, "plans": plans, "project": project, "ref": integration,
		"spec": managedCandidateSpec, "requirement": managedCandidateRequirement, "check": "The assigned file says ready", "managed": map[string]any{
			"integrationRef": integration, "paths": []string{"file.txt"}, "actions": []string{"assign", "review"}, "checkRevision": base,
		}})
	bun := func(ctx context.Context, script string) ([]byte, error) {
		cmd := exec.CommandContext(ctx, filepath.Join(install, "libexec", "bun"), "--no-env-file", "--no-install", "-e", script)
		cmd.Env = []string{"HOME=" + host.Home, "PATH=/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "LC_ALL=C"}
		out, err := cmd.CombinedOutput()
		if err != nil {
			return nil, fmt.Errorf("installed authority fixture: %w: %s", err, out)
		}
		return out, nil
	}
	sign := `
import {createHash} from 'node:crypto';
import {prepareSpecCard} from ` + admission + `;
import {approveSpecCard} from ` + owner + `;
import {signOwner} from ` + proof + `;
const request = ` + request + `;
const prepared = prepareSpecCard(request);
const hash = text => createHash('sha256').update(text).digest('hex');
const fixtureSeed = '0'.repeat(64);
approveSpecCard(request, prepared.digest, ({checkoutPayload,outcomePayload}) => ({
  checkout: signOwner(fixtureSeed, 'spec-card-checkout', '', hash(checkoutPayload)),
  outcome: signOwner(fixtureSeed, 'spec-card-outcome', '', hash(outcomePayload)),
}));`
	if _, err := bun(ctx, sign); err != nil {
		t.Fatal(err)
	}
	currentManaged := func(ctx context.Context, action string) (initManagedAuthority, error) {
		verify := `import {admitManaged} from ` + admission + `;
console.log(JSON.stringify(admitManaged(` + quote(main.Root) + `,` + quote(project) + `,` + quote(action) + `)));`
		var a initManagedAuthority
		data, err := bun(ctx, verify)
		if err != nil {
			return a, err
		}
		return a, json.Unmarshal(data, &a)
	}
	currentAuthority := func(ctx context.Context) (initManagedAuthority, error) { return currentManaged(ctx, "assign") }
	authority, err := currentAuthority(ctx)
	if err != nil {
		t.Fatal(err)
	}
	station := filepath.Join(main.Root, ".stations", slice)
	git(main.Root, "worktree", "add", "-qb", "slice/"+slice, station, base)
	git(station, "config", "--worktree", "submodule.recurse", "false")
	c := initIdentityTestGet(t, station)
	lease := initLease{Slice: slice, Holder: "managed-cook", Since: "fixture", Card: "WORK-2", AllocationID: managedFixtureAllocation}
	history := []string{"previous-cook", lease.Holder}
	holder, _ := managedFixtureActor(lease.Holder, 11)
	previous, _ := managedFixtureActor(history[0], 12)
	contributor, _ := managedFixtureActor("config-contributor", 13)
	actors := []initManagedActor{holder, previous, contributor}
	leaseFile := filepath.Join("worktrees", slice, "jstack-lease.json")
	write(filepath.Join(c.Common, leaseFile), quote(map[string]any{"slice": slice, "holder": lease.Holder, "since": lease.Since,
		"card": lease.Card, "allocationId": lease.AllocationID, "history": history}), 0600)
	briefDir := filepath.Join(c.Root, ".scratch", "orchestration", "sent")
	write(filepath.Join(briefDir, slice+".md"), brief, 0600)
	briefSHA := fmt.Sprintf("%x", sha256.Sum256([]byte(brief)))
	write(filepath.Join(briefDir, slice+"."+lease.AllocationID+".check.json"), quote(initChipolataCheck{
		AllocationID: lease.AllocationID, BriefHash: briefSHA, Source: source,
	}), 0600)
	scope := initManagedHandIn{Authority: authority, Lease: lease, Actors: actors, Base: base, BriefSHA: briefSHA,
		CheckSHA: initChipolataCheckHash(install, source), Current: currentAuthority}
	launch := func() error { return initSession(c, grant, host, []string{"cook"}, &scope) }
	verifyLease := func() bool {
		checkout, err := os.OpenRoot(c.Common)
		if err != nil {
			return false
		}
		defer checkout.Close()
		current, err := initCookLease(checkout, leaseFile, slice)
		return err == nil && current == lease
	}
	outcome := filepath.Join(c.Common, "jstack", "spec-card-outcome.json")
	if err := os.Rename(outcome, outcome+".pending"); err != nil {
		t.Fatal(err)
	}
	if err := launch(); err == nil || !strings.Contains(err.Error(), "current owner grant or pinned outcome") || !verifyLease() {
		t.Fatalf("a revoked outcome admitted a cook or changed the lease: %v", err)
	}
	if err := os.Rename(outcome+".pending", outcome); err != nil {
		t.Fatal(err)
	}
	sealedRoot := filepath.Join(host.Grants, "candidates")
	write(sealedRoot, "fixture: seal storage unavailable\n", 0600)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "Handed in; release unconfirmed: seal managed candidate") || !verifyLease() {
		t.Fatalf("a native hand-in with no durable seal released its lease: %v", err)
	}
	if err := os.Remove(sealedRoot); err != nil {
		t.Fatal(err)
	}
	pass, err := os.ReadFile(filepath.Join(c.Root, initChipolataEvents, slice+".json"))
	var cook initChipolataPass
	if err != nil || json.Unmarshal(pass, &cook) != nil || cook.AllocationID != lease.AllocationID {
		t.Fatalf("the native cook's authenticated hand-in did not survive: %v %s", err, pass)
	}
	lock, err := initCheckoutLock(c, syscall.LOCK_SH|syscall.LOCK_NB)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	checkout, err := os.OpenRoot(c.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer checkout.Close()
	input := initChipolataRequest{Root: c.Root, Slice: slice, Holder: lease.Holder, Card: lease.Card,
		AllocationID: lease.AllocationID, Brief: brief, Check: source, Head: base}
	handIn := initChipolataCompletion{SessionID: cook.Log.SessionID, Commit: cook.Commit}
	cancelled, cancel := context.WithCancel(ctx)
	defer cancel()
	replay := func(ctx context.Context, current func() bool) error {
		return initRetireChipolata(ctx, c, checkout, host, install, lease, input, handIn, current, nil, &scope)
	}
	if err := replay(cancelled, func() bool {
		if entries, err := os.ReadDir(sealedRoot); err == nil && len(entries) == 1 {
			cancel()
		}
		return verifyLease()
	}); err == nil || !strings.Contains(err.Error(), "after candidate seal") || !verifyLease() {
		t.Fatalf("a cancelled retirement did not retain the lease: %v", err)
	}
	entries, err := os.ReadDir(sealedRoot)
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected one inspectable seal after the cancellation: %v %v", entries, err)
	}
	path := filepath.Join(sealedRoot, entries[0].Name())
	sealed, diff, err := initManagedReadCandidate(path, host.Owner)
	if err != nil || sealed.Request.Head != cook.Commit || sealed.Request.Base != base || sealed.Request.Nonce != "" ||
		sealed.Request.CheckRevision != authority.CheckRevision || sealed.Authority.GrantDigest != authority.GrantDigest ||
		sealed.Authority.RequirementDigest != authority.RequirementDigest || !slices.Equal(sealed.Holders, history) || !bytes.Contains(diff, []byte("+ready\n")) {
		t.Fatalf("wrong sealed candidate: %+v %v", sealed, err)
	}
	if err := replay(ctx, verifyLease); err != nil || verifyLease() {
		t.Fatalf("replay did not retire the matching lease: %v", err)
	}
	entries, err = os.ReadDir(sealedRoot)
	if err != nil || len(entries) != 1 || entries[0].Name() != sealed.ID {
		t.Fatalf("replay created a different candidate seal: %v %v", entries, err)
	}
	git(main.Root, "worktree", "remove", "--force", station)
	git(main.Root, "branch", "-D", "slice/"+slice)
	pin, err := initLandingGit(ctx, main.Root, "show-ref", "--verify", "--hash", "--", "refs/jstack/candidates/"+sealed.ID).Output()
	if err != nil || string(pin) != cook.Commit+"\n" {
		t.Fatalf("candidate object lost its exact pin after cleanup: %q %v", pin, err)
	}
	if saved, retained, err := initManagedReadCandidate(path, host.Owner); err != nil || saved.ID != sealed.ID || !bytes.Equal(diff, retained) {
		t.Fatalf("candidate seal was not inspectable after worktree cleanup: %+v %v", saved, err)
	}
	review := func(state string, allocation string, holders []string) func(context.Context) (initManagedReviewState, error) {
		return func(ctx context.Context) (initManagedReviewState, error) {
			a, err := currentManaged(ctx, "review")
			return initManagedReviewState{Authority: a, Allocation: allocation, Card: lease.Card, State: state, History: holders, Actors: actors}, err
		}
	}
	lock.Close()
	tryReview := func(want string, current func(context.Context) (initManagedReviewState, error)) {
		t.Helper()
		if _, err := initRunManagedCandidate(ctx, main, host, sealed.ID, current); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("expected review refusal %q: %v", want, err)
		}
	}
	tryReview("no current authority", nil)
	tryReview("revoked, superseded", review("revoked", lease.AllocationID, history))
	tryReview("revoked, superseded", review("released", "replacement-allocation", history))
	tryReview("matching holder history", review("released", lease.AllocationID, []string{lease.Holder}))
	tryReview("no current owner-approved landing toolchain", review("released", lease.AllocationID, history))
	if err := os.Rename(outcome, outcome+".pending"); err != nil {
		t.Fatal(err)
	}
	tryReview("approved outcome", review("released", lease.AllocationID, history))
	if err := os.Rename(outcome+".pending", outcome); err != nil {
		t.Fatal(err)
	}
	if evidence, err := os.ReadDir(path); err != nil || len(evidence) != 2 {
		t.Fatalf("an unapproved run published evidence: %v %v", evidence, err)
	}
	checkManagedReviewerDisposition(t, main, host, sealed, review("released", lease.AllocationID, history))
	checkManagedRepair(t, main, host, sealed, currentAuthority, review("released", lease.AllocationID, history))
	checkManagedLandDenial(t, main, host, sealed, currentManaged)
	checkManagedToolchainApproval(t, main, host, sealed, review("released", lease.AllocationID, history))
	mainHead, err := initLandingGit(ctx, main.Root, "rev-parse", "--verify", integration).Output()
	if err != nil || string(mainHead) != base+"\n" {
		t.Fatalf("seal moved protected integration ref: %q %v", mainHead, err)
	}
	if destination := os.Getenv("JSTACK_REVIEW_FIXTURE"); destination != "" {
		if err := os.CopyFS(filepath.Join(destination, "sealed-hand-in"), os.DirFS(path)); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("sealed %s for %s at %s; verified withheld release, recovered once, retained diff and object, no independent verdict", sealed.ID, project, sealed.Request.Head)
}
