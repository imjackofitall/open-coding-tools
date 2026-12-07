package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

type initManagedLandOperation struct {
	Nonce, Seal, Head, Disposition string
}

func (r initManagedLandOperation) id() string {
	key := sha256.Sum256([]byte("jstack-managed-land-v1\x00" + r.Nonce + "\x00" + r.Seal + "\x00" + r.Head + "\x00" + r.Disposition))
	return fmt.Sprintf("%x", key[:16])
}

type initManagedLandResult struct {
	initLandingRefReceipt
	Disposition string
}

// The installed broker supplies an allocation lock that survives station
// cleanup, then checks signed land authority and allocation under both locks.
// The lock is also available for retained, revoked allocations during recovery.
type initManagedLandAccess struct {
	LockAllocation func(context.Context, initCheckout, initManagedCandidate) (io.Closer, error)
	AdmitLand      func(context.Context, initCheckout, initManagedCandidate) (initManagedReviewState, error)
}

func initLandManagedCandidate(ctx context.Context, c initCheckout, host initHost, operation initManagedLandOperation,
	access initManagedLandAccess,
) (initManagedLandResult, error) {
	var none initManagedLandResult
	if !initLandingRefID.MatchString(operation.Nonce) || !initInstallationID.MatchString(operation.Seal) ||
		!initCommitID.MatchString(operation.Head) || !initInstallationID.MatchString(operation.Disposition) ||
		access.LockAllocation == nil || access.AdmitLand == nil || c.Root == "" || c.Root != c.Worktree {
		return none, errors.New("landing requires the exact protected checkout, operation, sealed head and disposition")
	}
	if actual, err := initIdentity(c.Worktree); err != nil || actual != c {
		return none, errors.New("protected landing checkout identity changed")
	}
	checkout, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
	if err != nil {
		return none, err
	}
	defer checkout.Close()
	path, err := initManagedCandidateCheckPath(host, operation.Seal)
	if err != nil {
		return none, err
	}
	sealed, _, err := initManagedReadCandidate(path, host.Owner)
	if err != nil {
		return none, err
	}
	if sealed.Request.Head != operation.Head || !initAllocationID.MatchString(sealed.Allocation.AllocationID) || !initStationName.MatchString(sealed.Allocation.Slice) {
		return none, errors.New("landing does not name the exact sealed head and allocation")
	}

	req, err := initLandingRefsForCandidate(c, operation.id(), sealed)
	if err != nil {
		return none, err
	}
	allocation, err := access.LockAllocation(ctx, c, sealed)
	if err != nil {
		return none, err
	}
	if allocation == nil {
		return none, errors.New("landing requires the protected allocation lock")
	}
	defer allocation.Close()

	openJournal := func(create bool) (*os.Root, error) {
		return initOpenManagedLandJournal(c, host, sealed.Authority.Plans, create)
	}
	journal, err := openJournal(false)
	if err == nil {
		defer journal.Close()
		// Recovery may reconcile an authorised pre-ref checkout or record a
		// ref move that already happened. It cannot initiate another move.
		prior, err := initRecoverLandingRefs(ctx, c, journal, req)
		if !errors.Is(err, initLandingRefsAbsent) {
			if err != nil {
				return none, err
			}
			return initManagedLandResult{prior, operation.Disposition}, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return none, err
	}

	live, err := access.AdmitLand(ctx, c, sealed)
	if err != nil {
		return none, fmt.Errorf("current signed land authority: %w", err)
	}
	if !sealed.Authority.same(live.Authority) || live.State != "released" || live.Allocation != sealed.Allocation.AllocationID ||
		live.Card != sealed.Allocation.Card || !slices.Equal(live.History, sealed.Holders) || !slices.Equal(live.Actors, sealed.Actors) {
		return none, errors.New("landing requires the current approved scope and exact released allocation")
	}
	current := func(context.Context) (initManagedReviewState, error) { return live, nil }
	if _, err := initCurrentManagedDisposition(ctx, c, host, sealed, operation.Disposition, "pass", current); err != nil {
		return none, err
	}
	if err := initValidateManagedLandingScope(ctx, c, sealed); err != nil {
		return none, err
	}
	if journal == nil {
		journal, err = openJournal(true)
		if err != nil {
			return none, err
		}
		defer journal.Close()
	}
	applied, err := initApplyLandingRefs(ctx, c, journal, req.Operation, sealed)
	if err != nil {
		return none, err
	}
	return initManagedLandResult{applied, operation.Disposition}, nil
}

func initOpenManagedLandJournal(c initCheckout, host initHost, plans string, create bool) (*os.Root, error) {
	if err := host.local(host.Grants, true); err != nil {
		return nil, err
	}
	for _, root := range []string{c.Root, c.Common, plans} {
		if host.Grants == root || strings.HasPrefix(host.Grants, root+string(filepath.Separator)) {
			return nil, errors.New("landing journal must stay outside code, Git metadata and plans")
		}
	}
	name := "land-" + strings.TrimSuffix(filepath.Base(initRecord(c, host.Grants)), ".json")
	path := filepath.Join(host.Grants, name)
	if create {
		if err := os.Mkdir(path, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		root, err := os.OpenRoot(host.Grants)
		if err != nil {
			return nil, err
		}
		err = errors.Join(initSyncLandingRefsJournal(root), root.Close())
		if err != nil {
			return nil, err
		}
	}
	fi, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !fi.IsDir() || !initChipolataPrivate(fi, host.Owner) {
		return nil, errors.New("landing journal must be a private host directory")
	}
	return os.OpenRoot(path)
}
