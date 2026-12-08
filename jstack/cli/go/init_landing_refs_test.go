package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const initRefTestOperation = "a029ea36a6b149a39d64507cebd0f49e"

func initRefTestRequest(t *testing.T, c initCheckout) (initLandingRefsRequest, initManagedCandidate) {
	t.Helper()
	const branch = "refs/heads/delivery"
	seal := initManagedCandidate{
		Checkout:  c,
		Authority: initManagedAuthority{initManagedAuthorityID: initManagedAuthorityID{Code: c.Root, IntegrationRef: branch}},
		Request: initLandingRequest{initLandingBinding: initLandingBinding{
			Base: strings.TrimSpace(initRefTestGit(t, c, "rev-parse", branch)),
			Head: strings.TrimSpace(initRefTestGit(t, c, "rev-parse", "refs/heads/slice/ud4")),
		}},
	}
	seal.ID = seal.key()
	r, err := initLandingRefsForCandidate(c, initRefTestOperation, seal)
	if err != nil {
		t.Fatal(err)
	}
	return r, seal
}

func initRefTestGit(t *testing.T, c initCheckout, args ...string) string {
	t.Helper()
	out, err := initLandingRefGit(t.Context(), c, args...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v: %s", args, err, out)
	}
	return string(out)
}

func initRefTestWrite(t *testing.T, c initCheckout, path, data string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(c.Root, path), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
}

func initRefTestRead(t *testing.T, path string) string {
	t.Helper()
	out, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func initRefTestFixture(t *testing.T) (initCheckout, *os.Root, initLandingRefsRequest, initManagedCandidate) {
	t.Helper()
	tmp := t.TempDir()
	code := initIdentityTestDir(t, filepath.Join(tmp, "code checkout"))
	initIdentityTestGit(t, code, "init", "--template=", "--initial-branch=delivery")
	c := initIdentityTestGet(t, code)
	initRefTestGit(t, c, "config", "user.name", "Fixture")
	initRefTestGit(t, c, "config", "user.email", "fixture@example.invalid")
	for _, p := range []string{"touched", "candidate-deleted", "staged", "unstaged"} {
		initRefTestWrite(t, c, p, "base\n")
	}
	initRefTestWrite(t, c, ".gitignore", "ignored-*\n")
	initRefTestWrite(t, c, ".gitattributes", "touched text eol=lf\n")
	initRefTestGit(t, c, "add", "--all")
	initRefTestGit(t, c, "commit", "-m", "base")
	initRefTestGit(t, c, "switch", "-c", "slice/ud4")
	initRefTestWrite(t, c, "touched", "candidate\n")
	initRefTestWrite(t, c, "ignored-added", "candidate addition\n")
	initRefTestGit(t, c, "add", "-f", "--", "touched", "ignored-added")
	initRefTestGit(t, c, "rm", "--", "candidate-deleted")
	initRefTestGit(t, c, "commit", "-m", "reviewed candidate")
	initRefTestGit(t, c, "switch", "delivery")
	path := initIdentityTestDir(t, filepath.Join(tmp, "owner-journal"))
	journal, err := os.OpenRoot(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { journal.Close() })
	req, seal := initRefTestRequest(t, c)
	if err := initManagedRetainCommit(t.Context(), c, req.retainedRef(), req.Candidate); err != nil {
		t.Fatal(err)
	}
	return c, journal, req, seal
}

func initRefTestRefuses(t *testing.T, c initCheckout, journal *os.Root, req initLandingRefsRequest, seal initManagedCandidate, reason string) {
	t.Helper()
	ref := initRefTestGit(t, c, "rev-parse", req.IntegrationRef)
	index := initRefTestRead(t, filepath.Join(c.Common, "index"))
	status := initRefTestGit(t, c, "status", "--porcelain", "--ignored")
	if receipt, err := initApplyLandingRefs(t.Context(), c, journal, req.Operation, seal); err == nil || !strings.Contains(err.Error(), reason) {
		t.Fatalf("expected refusal %q, got %+v: %v", reason, receipt, err)
	}
	if initRefTestGit(t, c, "rev-parse", req.IntegrationRef) != ref ||
		initRefTestRead(t, filepath.Join(c.Common, "index")) != index ||
		initRefTestGit(t, c, "status", "--porcelain", "--ignored") != status {
		t.Fatal("refusal changed the ref, checkout or staged data")
	}
	if _, err := initRecoverLandingRefs(t.Context(), c, journal, req); !errors.Is(err, initLandingRefsAbsent) {
		t.Fatalf("preflight refusal left a journal: %v", err)
	}
}

func TestLandingRefsRefusesStaleEvidence(t *testing.T) {
	for _, mode := range []string{"base", "retained pin moved", "retained pin missing", "checkout"} {
		t.Run(mode, func(t *testing.T) {
			c, journal, req, seal := initRefTestFixture(t)
			reason := "prepare"
			switch mode {
			case "base":
				initRefTestGit(t, c, "commit", "--allow-empty", "-m", "unreviewed base")
			case "retained pin moved":
				initRefTestGit(t, c, "update-ref", req.retainedRef(), req.Base, req.Candidate)
			case "retained pin missing":
				initRefTestGit(t, c, "update-ref", "-d", req.retainedRef(), req.Candidate)
			case "checkout":
				initRefTestGit(t, c, "switch", "--detach", req.Base)
				reason = "checked-out integration branch"
			}
			initRefTestRefuses(t, c, journal, req, seal, reason)
		})
	}
}

func TestLandingRefsRefusesOverlaps(t *testing.T) {
	for _, mode := range []string{"staged", "unstaged", "ignored", "hidden"} {
		t.Run(mode, func(t *testing.T) {
			c, journal, req, seal := initRefTestFixture(t)
			reason := "would overwrite"
			switch mode {
			case "staged":
				// A staged edit matching the new tree must not disappear into the landing.
				initRefTestWrite(t, c, "touched", "candidate\n")
				initRefTestGit(t, c, "add", "--", "touched")
			case "unstaged":
				initRefTestWrite(t, c, "touched", "local edit\n")
			case "ignored":
				initRefTestWrite(t, c, "ignored-added", "ignored local data\n")
			case "hidden":
				initRefTestGit(t, c, "update-index", "--assume-unchanged", "--", "touched")
				initRefTestWrite(t, c, "touched", "hidden local data\n")
				reason = "hidden index path"
			}
			initRefTestRefuses(t, c, journal, req, seal, reason)
		})
	}
}

func TestLandingRefsRefusesGitlinks(t *testing.T) {
	c, journal, req, _ := initRefTestFixture(t)
	initRefTestGit(t, c, "switch", "slice/ud4")
	initRefTestGit(t, c, "update-index", "--add", "--cacheinfo", "160000,"+req.Base+",dependency")
	initRefTestGit(t, c, "commit", "-m", "unexpected dependency ref")
	initRefTestGit(t, c, "switch", "delivery")
	req, seal := initRefTestRequest(t, c)
	if err := initManagedRetainCommit(t.Context(), c, req.retainedRef(), req.Candidate); err != nil {
		t.Fatal(err)
	}
	initRefTestRefuses(t, c, journal, req, seal, "gitlink change")
}

func TestLandingRefsUsesSealAfterStationRemoval(t *testing.T) {
	c, journal, req, seal := initRefTestFixture(t)
	store := initIdentityTestDir(t, filepath.Join(filepath.Dir(journal.Name()), "candidate-seals"))
	diff := initRefTestGit(t, c, "diff", "--binary", "--full-index", req.Base, req.Candidate, "--")
	seal.DiffSHA = fmt.Sprintf("%x", sha256.Sum256([]byte(diff)))
	if err := initManagedSaveCandidate(store, seal, []byte(diff)); err != nil {
		t.Fatal(err)
	}
	station := filepath.Join(c.Root, ".stations", "ud4")
	initRefTestGit(t, c, "worktree", "add", station, "slice/ud4")
	initRefTestGit(t, c, "worktree", "remove", station)
	initRefTestGit(t, c, "branch", "-D", "slice/ud4")
	if initRefTestGit(t, c, "for-each-ref", "refs/heads/slice/ud4") != "" ||
		strings.Contains(initRefTestGit(t, c, "worktree", "list", "--porcelain"), station) {
		t.Fatal("station branch or worktree still exists")
	}
	saved, _, err := initManagedReadCandidate(filepath.Join(store, seal.ID), uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	got, err := initApplyLandingRefs(t.Context(), c, journal, req.Operation, saved)
	if err != nil || got.SealID != saved.ID || got.State != initLandingRefApplied || got.SHA != req.Candidate ||
		initRefTestGit(t, c, "rev-parse", "HEAD") != req.Candidate+"\n" ||
		initRefTestRead(t, filepath.Join(c.Root, "touched")) != "candidate\n" {
		t.Fatalf("did not land exact retained candidate: %+v %v", got, err)
	}
}

func TestLandingRefsPreservesUnrelatedCheckout(t *testing.T) {
	c, journal, req, seal := initRefTestFixture(t)
	dirty := []string{"staged", "unstaged", "untracked", "ignored-local"}
	for _, path := range dirty {
		initRefTestWrite(t, c, path, "local "+path+"\n")
	}
	initRefTestGit(t, c, "add", "--", "staged")
	statusArgs := append([]string{"status", "--porcelain", "--ignored", "--"}, dirty...)
	prior := initRefTestGit(t, c, statusArgs...)
	got, err := initApplyLandingRefs(t.Context(), c, journal, req.Operation, seal)
	if want := (initLandingRefReceipt{req.Operation, req.SealID, req.IntegrationRef, req.Base, req.Candidate, initLandingRefApplied}); err != nil || got != want {
		t.Fatalf("landing receipt %+v, err %v; want %+v", got, err, want)
	}
	if initRefTestGit(t, c, "rev-parse", "HEAD") != req.Candidate+"\n" || initRefTestGit(t, c, statusArgs...) != prior {
		t.Fatal("landing did not move to the exact reviewed commit or changed unrelated status")
	}
	if got := initRefTestRead(t, filepath.Join(c.Root, "touched")); got != "candidate\n" {
		t.Fatalf("checkout did not get candidate bytes: %q", got)
	}
	for _, path := range dirty {
		if got := initRefTestRead(t, filepath.Join(c.Root, path)); got != "local "+path+"\n" {
			t.Fatalf("landing changed unrelated %s: %q", path, got)
		}
	}
}

// What a landing process is handed: the checkout, the journal outside it, and the operation with its seal.
type initRefTestProcessInput struct {
	Code, Journal, Operation string
	Seal                     initManagedCandidate
}

type initRefTestProcessResult struct {
	Receipt initLandingRefReceipt
	Err     string
}

// The landing in a process of its own: one initApplyLandingRefs call, which JSTACK_CRASH_AT may kill at a named
// point. Started again with no point, it is the restart that recovers what a killed landing left.
func TestLandingRefsProcess(t *testing.T) {
	var in initRefTestProcessInput
	if !crashInput(t, &in) {
		t.Skip("run by the landing kill tests")
	}
	journal, err := os.OpenRoot(in.Journal)
	if err != nil {
		t.Fatal(err)
	}
	defer journal.Close()
	receipt, err := initApplyLandingRefs(context.Background(), initIdentityTestGet(t, in.Code), journal, in.Operation, in.Seal)
	result := initRefTestProcessResult{Receipt: receipt}
	if err != nil {
		result.Err = err.Error()
	}
	crashOutput(t, result)
}

// Kills a landing of seal by SIGKILL at point, in a process of its own.
func initRefTestKill(t *testing.T, c initCheckout, journal *os.Root, operation string, seal initManagedCandidate, point string) {
	t.Helper()
	crashProcess(t, "TestLandingRefsProcess", point, initRefTestProcessInput{c.Root, journal.Name(), operation, seal}, nil)
}

// Starts the landing again for the same operation, in a new process, as the broker would after a kill.
func initRefTestRestart(t *testing.T, c initCheckout, journal *os.Root, operation string, seal initManagedCandidate) (initLandingRefReceipt, error) {
	t.Helper()
	var result initRefTestProcessResult
	crashProcess(t, "TestLandingRefsProcess", "", initRefTestProcessInput{c.Root, journal.Name(), operation, seal}, &result)
	if result.Err != "" {
		return result.Receipt, errors.New(result.Err)
	}
	return result.Receipt, nil
}

func TestLandingRefsAbortsProvenPreRefCuts(t *testing.T) {
	for _, point := range []string{"landing-prepared", "landing-checkout"} {
		t.Run(point, func(t *testing.T) {
			c, journal, req, seal := initRefTestFixture(t)
			initRefTestWrite(t, c, "staged", "keep staged\n")
			initRefTestGit(t, c, "add", "--", "staged")
			initRefTestWrite(t, c, "staged", "keep unstaged half\n")
			initRefTestWrite(t, c, "ignored-local", "keep ignored file\n")
			prev := initRefTestGit(t, c, "reflog", "show", "--format=%gs", req.IntegrationRef)
			initRefTestKill(t, c, journal, req.Operation, seal, point)
			if point == "landing-checkout" && (initRefTestGit(t, c, "show", ":touched") != "candidate\n" ||
				initRefTestRead(t, filepath.Join(c.Root, "touched")) != "candidate\n") {
				t.Fatal("killed before the candidate reached index and files")
			}
			if initRefTestGit(t, c, "rev-parse", "HEAD") != req.Base+"\n" {
				t.Fatal("a kill before the ref moved changed the branch tip")
			}
			got, err := initRefTestRestart(t, c, journal, req.Operation, seal)
			if want := (initLandingRefReceipt{req.Operation, req.SealID, req.IntegrationRef, req.Base, "", initLandingRefAborted}); err != nil || got != want {
				t.Fatalf("recovered %+v, err %v; want %+v", got, err, want)
			}
			if initRefTestRead(t, filepath.Join(c.Root, "touched")) != "base\n" ||
				initRefTestRead(t, filepath.Join(c.Root, "candidate-deleted")) != "base\n" ||
				initRefTestGit(t, c, "diff", "--cached", "--name-only", req.Base, "--") != "staged\n" {
				t.Fatal("abort did not restore touched files and index to the base")
			}
			if _, err := os.Lstat(filepath.Join(c.Root, "ignored-added")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("candidate addition survived abort: %v", err)
			}
			if initRefTestRead(t, filepath.Join(c.Root, "staged")) != "keep unstaged half\n" ||
				initRefTestGit(t, c, "show", ":staged") != "keep staged\n" ||
				initRefTestRead(t, filepath.Join(c.Root, "ignored-local")) != "keep ignored file\n" {
				t.Fatal("abort changed unrelated index or worktree")
			}
			if replay, err := initApplyLandingRefs(t.Context(), c, journal, req.Operation, seal); err != nil || replay != got {
				t.Fatalf("abort replay returned %+v: %v", replay, err)
			}
			if initRefTestGit(t, c, "reflog", "show", "--format=%gs", req.IntegrationRef) != prev {
				t.Fatal("abort or replay wrote a transition")
			}
			if point == "landing-checkout" {
				next := strings.Repeat("d", 32)
				if moved, err := initApplyLandingRefs(t.Context(), c, journal, next, seal); err != nil || moved.SHA != req.Candidate || moved.State != initLandingRefApplied {
					t.Fatalf("abort did not release the pending slot: %+v %v", moved, err)
				}
			}
		})
	}
}

func TestLandingRefsRetainsAmbiguousPreRefCuts(t *testing.T) {
	for _, mode := range []string{"mixed", "unrelated reflog transition to the same SHA", "branch returned to base"} {
		t.Run(mode, func(t *testing.T) {
			c, journal, req, seal := initRefTestFixture(t)
			initRefTestKill(t, c, journal, req.Operation, seal, "landing-checkout")
			if mode == "mixed" {
				initRefTestGit(t, c, "restore", "--source="+req.Base, "--staged", "--worktree", "--", "touched")
			} else {
				initRefTestGit(t, c, "update-ref", "-m", "unrelated owner move", req.IntegrationRef, req.Candidate, req.Base)
				if mode == "branch returned to base" {
					initRefTestGit(t, c, "update-ref", "-m", "unrelated owner return", req.IntegrationRef, req.Base, req.Candidate)
				}
			}
			before := initRefTestGit(t, c, "status", "--porcelain", "--ignored")
			if _, err := initRefTestRestart(t, c, journal, req.Operation, seal); err == nil || !strings.Contains(err.Error(), "unconfirmed") {
				t.Fatalf("recorded an outcome without a provable cut: %v", err)
			}
			if initRefTestGit(t, c, "status", "--porcelain", "--ignored") != before {
				t.Fatal("ambiguous recovery changed the checkout")
			}
			next := strings.Repeat("d", 32)
			if _, err := initApplyLandingRefs(t.Context(), c, journal, next, seal); err == nil || !strings.Contains(err.Error(), "different operation") {
				t.Fatalf("ambiguity did not block another landing: %v", err)
			}
		})
	}
}

func TestLandingRefsRecoversPostRefOnlyWithExactCheckout(t *testing.T) {
	c, journal, req, seal := initRefTestFixture(t)
	initRefTestWrite(t, c, "unstaged", "keep through the kill\n")
	initRefTestKill(t, c, journal, req.Operation, seal, "landing-ref")
	if initRefTestGit(t, c, "rev-parse", "HEAD") != req.Candidate+"\n" {
		t.Fatal("the landing did not commit the reviewed ref before it was killed")
	}
	initRefTestWrite(t, c, "touched", "new local edit\n")
	if _, err := initRefTestRestart(t, c, journal, req.Operation, seal); err == nil || !strings.Contains(err.Error(), "unconfirmed") {
		t.Fatalf("recovery ignored touched worktree bytes: %v", err)
	}
	initRefTestWrite(t, c, "touched", "candidate\r\n")
	if _, err := initRefTestRestart(t, c, journal, req.Operation, seal); err == nil || !strings.Contains(err.Error(), "exact worktree bytes") {
		t.Fatalf("recovery accepted locally changed bytes that Git normalises: %v", err)
	}
	initRefTestWrite(t, c, "touched", "candidate\n")
	initRefTestWrite(t, c, "candidate-deleted", "local staged data\n")
	initRefTestGit(t, c, "add", "--", "candidate-deleted")
	if _, err := initRefTestRestart(t, c, journal, req.Operation, seal); err == nil || !strings.Contains(err.Error(), "unconfirmed") {
		t.Fatalf("recovery ignored touched staged bytes: %v", err)
	}
	initRefTestGit(t, c, "restore", "--source="+req.Candidate, "--staged", "--worktree", "--", "candidate-deleted")
	got, err := initRefTestRestart(t, c, journal, req.Operation, seal)
	if want := (initLandingRefReceipt{req.Operation, req.SealID, req.IntegrationRef, req.Base, req.Candidate, initLandingRefApplied}); err != nil || got != want {
		t.Fatalf("recovered %+v, err %v; want %+v", got, err, want)
	}
	if initRefTestRead(t, filepath.Join(c.Root, "unstaged")) != "keep through the kill\n" {
		t.Fatal("recovery changed unrelated local work")
	}
	if replay, err := initApplyLandingRefs(t.Context(), c, journal, req.Operation, seal); err != nil || replay != got {
		t.Fatalf("replay returned %+v: %v", replay, err)
	}
	changed := seal
	changed.Request.Head = req.Base
	changed.ID = changed.key()
	if _, err := initApplyLandingRefs(t.Context(), c, journal, req.Operation, changed); err == nil || !strings.Contains(err.Error(), "different operation or request") {
		t.Fatalf("same operation accepted changed input: %v", err)
	}
	if rows := initRefTestGit(t, c, "reflog", "show", "--format=%gs", req.IntegrationRef); strings.Count(rows, "jstack ref landing [") != 1 {
		t.Fatalf("landing transition did not occur exactly once: %s", rows)
	}
	files, err := os.ReadDir(journal.Name())
	if err != nil || len(files) != 1 || files[0].Name() != "ref-receipt-"+req.Operation+".json" {
		t.Fatalf("expected one ref receipt and no pending record: %v %v", files, err)
	}
}
