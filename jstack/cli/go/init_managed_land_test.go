package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func initManagedLandTestLock(host initHost) func(context.Context, initCheckout, initManagedCandidate) (io.Closer, error) {
	return func(ctx context.Context, c initCheckout, sealed initManagedCandidate) (io.Closer, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		probe, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			probe.Close()
			return nil, errors.New("checkout lock must be acquired ahead of allocation lock")
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, err
		}
		f, err := os.OpenFile(filepath.Join(host.Grants, "fixture-allocation-"+sealed.Allocation.AllocationID), os.O_RDWR|os.O_CREATE, 0600)
		if err != nil {
			return nil, err
		}
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
			f.Close()
			return nil, err
		}
		return f, nil
	}
}

func checkManagedLandDenial(t *testing.T, c initCheckout, host initHost, sealed initManagedCandidate,
	current func(context.Context, string) (initManagedAuthority, error),
) {
	t.Helper()
	operation := initManagedLandOperation{initRefTestOperation, sealed.ID, sealed.Request.Head, strings.Repeat("f", 64)}
	access := initManagedLandAccess{LockAllocation: initManagedLandTestLock(host),
		AdmitLand: func(ctx context.Context, _ initCheckout, _ initManagedCandidate) (initManagedReviewState, error) {
			_, err := current(ctx, "land")
			return initManagedReviewState{}, err
		}}
	index := initRefTestRead(t, filepath.Join(c.Common, "index"))
	before := initRefTestGit(t, c, "rev-parse", sealed.Authority.IntegrationRef)
	status := initRefTestGit(t, c, "status", "--porcelain", "--ignored")
	if _, err := initLandManagedCandidate(t.Context(), c, host, operation, access); err == nil || !strings.Contains(err.Error(), "managed scope does not permit land") {
		t.Fatalf("expected the installed verifier to refuse land: %v", err)
	}
	if after := initRefTestGit(t, c, "rev-parse", sealed.Authority.IntegrationRef); after != before ||
		initRefTestRead(t, filepath.Join(c.Common, "index")) != index || initRefTestGit(t, c, "status", "--porcelain", "--ignored") != status {
		t.Fatal("refused land changed the ref, index or worktree")
	}
	if journal, err := initOpenManagedLandJournal(c, host, sealed.Authority.Plans, false); !errors.Is(err, os.ErrNotExist) {
		if journal != nil {
			journal.Close()
		}
		t.Fatalf("refused land created a mutation journal: %v", err)
	}
}

func TestManagedLandingRecoversOnlyTheAdmittedOperation(t *testing.T) {
	ctx := t.Context()
	c, _, original, sealed := initRefTestFixture(t)
	host := initHost{Grants: initIdentityTestDir(t, t.TempDir()), Owner: uint32(os.Geteuid())}
	sealed.Authority.Plans = initIdentityTestDir(t, t.TempDir())
	sealed.Allocation = initLease{Slice: "ud4", Card: "WORK-1", Holder: "cook", AllocationID: managedFixtureAllocation}
	sealed.Holders = []string{sealed.Allocation.Holder}
	actor, _ := managedFixtureActor(sealed.Allocation.Holder, 8)
	sealed.Actors = []initManagedActor{actor}
	diff := initRefTestGit(t, c, "diff", "--binary", "--full-index", original.Base, original.Candidate, "--")
	sealed.DiffSHA = fmt.Sprintf("%x", sha256.Sum256([]byte(diff)))
	sealed.ID = sealed.key()
	store := initIdentityTestDir(t, filepath.Join(host.Grants, "candidates"))
	if err := initManagedSaveCandidate(store, sealed, []byte(diff)); err != nil {
		t.Fatal(err)
	}
	operation := initManagedLandOperation{initRefTestOperation, sealed.ID, sealed.Request.Head, strings.Repeat("f", 64)}
	req, err := initLandingRefsForCandidate(c, operation.id(), sealed)
	if err != nil {
		t.Fatal(err)
	}
	if err := initManagedRetainCommit(ctx, c, req.retainedRef(), req.Candidate); err != nil {
		t.Fatal(err)
	}

	state := initManagedReviewState{Authority: sealed.Authority, Allocation: sealed.Allocation.AllocationID, Card: sealed.Allocation.Card,
		State: "released", History: sealed.Holders, Actors: sealed.Actors}
	access := initManagedLandAccess{LockAllocation: initManagedLandTestLock(host),
		AdmitLand: func(context.Context, initCheckout, initManagedCandidate) (initManagedReviewState, error) {
			return state, nil
		}}
	refuse := func(request initManagedLandOperation, reason string) {
		t.Helper()
		if _, err := initLandManagedCandidate(ctx, c, host, request, access); err == nil || !strings.Contains(err.Error(), reason) {
			t.Fatalf("want landing refusal %q: %v", reason, err)
		}
	}
	badHead := operation
	badHead.Head = req.Base
	refuse(badHead, "exact sealed head")
	state.State = "revoked"
	refuse(operation, "exact released allocation")
	state.State = "released"
	refuse(operation, "not current")
	if got := initRefTestGit(t, c, "rev-parse", req.IntegrationRef); got != req.Base+"\n" {
		t.Fatalf("fresh refusal changed protection: %s", got)
	}
	if _, err := initOpenManagedLandJournal(c, host, sealed.Authority.Plans, false); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("refused attempt created a journal: %v", err)
	}

	// Kill a landing of this operation by SIGKILL once its checkout is written and before its ref moves. The landing
	// runs initApplyLandingRefs directly: this fixture cannot pass fresh admission, so it never signs a disposition or
	// mints a VM receipt.
	journal, err := initOpenManagedLandJournal(c, host, sealed.Authority.Plans, true)
	if err != nil {
		t.Fatal(err)
	}
	initRefTestKill(t, c, journal, req.Operation, sealed, "landing-checkout")
	journal.Close()
	touched := filepath.Join(c.Root, "touched")
	if initRefTestRead(t, touched) != "candidate\n" {
		t.Fatal("the killed landing did not reach the prepared checkout")
	}
	// The broker starts again in a new process, where fresh admission refuses, so recovery must not run it.
	restart := func(request initManagedLandOperation) (initManagedLandResult, error) {
		t.Helper()
		var result initManagedLandProcessResult
		crashProcess(t, "TestManagedLandingProcess", "", initManagedLandProcessInput{c.Root, host, request}, &result)
		if result.Err != "" {
			return result.Result, errors.New(result.Err)
		}
		return result.Result, nil
	}
	changedApproval := operation
	changedApproval.Disposition = strings.Repeat("e", 64)
	if _, err := restart(changedApproval); err == nil || !strings.Contains(err.Error(), "different operation or request") {
		t.Fatalf("want landing refusal for a changed disposition: %v", err)
	}
	if initRefTestRead(t, touched) != "candidate\n" {
		t.Fatal("the wrong disposition was allowed to recover another operation")
	}
	for range 2 {
		result, err := restart(operation)
		if err != nil || result.State != initLandingRefAborted || result.Operation != req.Operation || result.SHA != "" || result.Disposition != operation.Disposition {
			t.Fatalf("exact abort receipt mismatch: %+v %v", result, err)
		}
		if initRefTestRead(t, touched) != "base\n" || initRefTestGit(t, c, "rev-parse", req.IntegrationRef) != req.Base+"\n" {
			t.Fatal("recovery did not restore the checkout without moving the ref")
		}
	}
}

type initManagedLandProcessInput struct {
	Code      string
	Host      initHost
	Operation initManagedLandOperation
}

type initManagedLandProcessResult struct {
	Result initManagedLandResult
	Err    string
}

// The broker started again after a landing was killed: one initLandManagedCandidate call in a process of its own.
func TestManagedLandingProcess(t *testing.T) {
	var in initManagedLandProcessInput
	if !crashInput(t, &in) {
		t.Skip("run by TestManagedLandingRecoversOnlyTheAdmittedOperation")
	}
	access := initManagedLandAccess{LockAllocation: initManagedLandTestLock(in.Host),
		AdmitLand: func(context.Context, initCheckout, initManagedCandidate) (initManagedReviewState, error) {
			return initManagedReviewState{}, errors.New("recovery must not rerun fresh landing admission")
		}}
	result, err := initLandManagedCandidate(context.Background(), initIdentityTestGet(t, in.Code), in.Host, in.Operation, access)
	out := initManagedLandProcessResult{Result: result}
	if err != nil {
		out.Err = err.Error()
	}
	crashOutput(t, out)
}
