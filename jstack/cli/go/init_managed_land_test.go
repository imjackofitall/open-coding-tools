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

	// Set up an interrupted checkout with the existing ref primitive. This is
	// a recovery fault fixture, not an authorised fresh mutation: it never
	// commits the ref transaction, signs a disposition or mints a VM receipt.
	journal, err := initOpenManagedLandJournal(c, host, sealed.Authority.Plans, true)
	if err != nil {
		t.Fatal(err)
	}
	defer journal.Close()
	prepare := func() error {
		checkout, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
		if err != nil {
			return err
		}
		defer checkout.Close()
		allocation, err := access.LockAllocation(ctx, c, sealed)
		if err != nil {
			return err
		}
		defer allocation.Close()
		tx, err := initPrepareLandingRefs(context.WithoutCancel(ctx), c, journal, req)
		if err != nil {
			return err
		}
		return errors.Join(tx.checkout(ctx), tx.close())
	}
	if err := prepare(); err != nil {
		t.Fatal(err)
	}
	touched := filepath.Join(c.Root, "touched")
	if initRefTestRead(t, touched) != "candidate\n" {
		t.Fatal("fault did not reach the prepared checkout")
	}
	access.AdmitLand = func(context.Context, initCheckout, initManagedCandidate) (initManagedReviewState, error) {
		t.Fatal("recovery must not rerun fresh landing admission")
		return initManagedReviewState{}, errors.New("unexpected admission")
	}
	changedApproval := operation
	changedApproval.Disposition = strings.Repeat("e", 64)
	refuse(changedApproval, "different operation or request")
	if initRefTestRead(t, touched) != "candidate\n" {
		t.Fatal("the wrong disposition was allowed to recover another operation")
	}
	for range 2 {
		result, err := initLandManagedCandidate(ctx, c, host, operation, access)
		if err != nil || result.State != initLandingRefAborted || result.Operation != req.Operation || result.SHA != "" || result.Disposition != operation.Disposition {
			t.Fatalf("exact abort receipt mismatch: %+v %v", result, err)
		}
		if initRefTestRead(t, touched) != "base\n" || initRefTestGit(t, c, "rev-parse", req.IntegrationRef) != req.Base+"\n" {
			t.Fatal("recovery did not restore the checkout without moving the ref")
		}
	}
}
