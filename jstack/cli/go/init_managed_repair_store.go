package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

type initRepairKey struct {
	Checkout    initCheckout `json:"checkout"`
	Project     string       `json:"project"`
	Requirement string       `json:"requirement"`
	Outcome     string       `json:"approvedOutcome"`
	Gap         string       `json:"gap"`
}

// Gap is the durable admitted gap identity. It is not a card or a label in the launch request.
type initRepairAdmission struct {
	initManagedAuthority
	Gap    string
	Policy string // Current broker-resolved manifest and bundle digest at CheckRevision.
}

type initRepairAuthority func(context.Context) (initRepairAdmission, error)

// The current selection comes from the protected review ledger, not the repair request.
type initRepairCurrentFailure struct {
	initManagedReviewState
	Gap    string
	Source initRepairFailureSource
}

type initRepairReview func(context.Context) (initRepairCurrentFailure, error)

const initRepairLedgerLimit = 256 << 10

// All admission routes use this boundary with the current signed assign scope,
// not a card ID. Only a corroborated launch resolves a durable reservation.
func initUpdateManagedRepair(ctx context.Context, c initCheckout, host initHost, current initRepairAuthority,
	update func(initRepairAdmission, *initRepairLedger) error,
) (initRepairLedger, error) {
	var empty initRepairLedger
	if current == nil || c.Root != c.Worktree {
		return empty, errors.New("repair requires the current owner-approved outcome and checkout")
	}
	lock, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
	if err != nil {
		return empty, err
	}
	defer lock.Close()
	authority, err := current(ctx)
	if err != nil || authority.Code != c.Root || !initLandingProject.MatchString(authority.Project) ||
		!initInstallationID.MatchString(authority.RequirementDigest) || authority.Requirement == "" ||
		!initInstallationID.MatchString(authority.Gap) || !initInstallationID.MatchString(authority.Policy) {
		return empty, errors.New("no current managed authority for this repair outcome")
	}
	if err := host.local(host.Grants, true); err != nil {
		return empty, err
	}
	for _, root := range []string{authority.Code, authority.Plans} {
		if host.Grants == root || strings.HasPrefix(host.Grants, root+string(filepath.Separator)) {
			return empty, errors.New("repair ledger must be outside code and private plans checkouts")
		}
	}
	key := initRepairKey{c, authority.Project, authority.Requirement, authority.RequirementDigest, authority.Gap}
	encoded, _ := json.Marshal(key)
	file := fmt.Sprintf("%x.json", sha256.Sum256(encoded))
	dir := filepath.Join(host.Grants, "repairs")
	ledger := initRepairLedger{Key: key}
	previous, err := initReadRepairLedger(dir, file, host.Owner)
	if err == nil {
		if err := initChipolataJSON(previous, &ledger); err != nil || ledger.Key != key {
			return empty, errors.New("retained repair ledger does not match this outcome")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return empty, err
	}
	if err := update(authority, &ledger); err != nil {
		return empty, err
	}
	next, err := json.Marshal(ledger)
	if err != nil {
		return empty, err
	}
	if bytes.Equal(previous, next) || (previous == nil && len(ledger.Failures) == 0 && len(ledger.Attempts) == 0) {
		return ledger, nil
	}
	if len(next) > initRepairLedgerLimit {
		return empty, errors.New("repair ledger exceeds the retained record limit")
	}
	live, err := current(ctx)
	if err != nil || authority.Gap != live.Gap || authority.Policy != live.Policy || !authority.same(live.initManagedAuthority) || ctx.Err() != nil {
		return empty, errors.New("owner approval changed before recording the repair operation")
	}
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return empty, err
	}
	if err := initSyncRepairDir(host.Grants); err != nil {
		return empty, err
	}
	tmp, err := os.CreateTemp(dir, ".repair-")
	if err != nil {
		return empty, err
	}
	defer os.Remove(tmp.Name())
	_, writeErr := tmp.Write(next)
	if err := errors.Join(writeErr, tmp.Sync(), tmp.Close()); err != nil {
		return empty, err
	}
	if err := os.Rename(tmp.Name(), filepath.Join(dir, file)); err != nil {
		return empty, err
	}
	return ledger, initSyncRepairDir(dir)
}

// Call after runner, base and lease preflight, before committing any write allocation.
// Ready and --serves use the same admission; omitting the repair intent is not a bypass.
func initAdmitManagedRepairAllocation(ctx context.Context, c initCheckout, host initHost, current initRepairAuthority,
	order *initRepairOrder,
) (initRepairAttempt, error) {
	var attempt initRepairAttempt
	_, err := initUpdateManagedRepair(ctx, c, host, current, func(a initRepairAdmission, ledger *initRepairLedger) error {
		if order == nil {
			if len(ledger.Failures) != 0 {
				return errors.New("outcome has a retained gap; allocate only a permitted repair")
			}
			return nil
		}
		if order.Policy != a.Policy {
			return errors.New("repair request does not match the current accepted check policy")
		}
		var err error
		attempt, err = ledger.reserve(*order)
		return err
	})
	return attempt, err
}

func initRecordManagedRepairDispatch(ctx context.Context, c initCheckout, host initHost, current initRepairAuthority,
	operation, state, run, reason string,
) (initRepairLedger, error) {
	return initUpdateManagedRepair(ctx, c, host, current, func(_ initRepairAdmission, ledger *initRepairLedger) error {
		return ledger.dispatch(operation, state, run, reason)
	})
}

// The read-only supervisor supplies the retained diagnosis and its scope and actor evidence.
// It cannot itself approve a new policy or grant a write lease.
func initRecordManagedRepairDiagnosis(ctx context.Context, c initCheckout, host initHost, current initRepairAuthority,
	evidence initRepairDiagnosticEvidence,
) (initRepairLedger, error) {
	return initUpdateManagedRepair(ctx, c, host, current, func(_ initRepairAdmission, ledger *initRepairLedger) error {
		return ledger.diagnosis(evidence)
	})
}

func initSyncRepairDir(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}

func initReadRepairLedger(dir, file string, owner uint32) ([]byte, error) {
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || !initChipolataPrivate(info, owner) {
		return nil, errors.New("repair ledger directory must be private host state")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := initChipolataEvidenceFile(root, file, owner)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	body, err := io.ReadAll(io.LimitReader(f, initRepairLedgerLimit+1))
	if err != nil || len(body) > initRepairLedgerLimit {
		return nil, errors.New("repair ledger is unreadable or exceeds the retained record limit")
	}
	return body, nil
}

type initRepairFailureSource struct {
	Candidate   string
	Measurement string
	Review      string
	Approach    string
}

// Acquire the failure from the protected evidence store. User text, a cook PASS,
// an infrastructure error and a reviewer blocked verdict never fund a retry.
func initObserveManagedRepairFailure(ctx context.Context, c initCheckout, host initHost, assign initRepairAuthority,
	review initRepairReview, source initRepairFailureSource,
) (initRepairLedger, error) {
	return initUpdateManagedRepair(ctx, c, host, assign, func(authority initRepairAdmission, r *initRepairLedger) error {
		path, err := initManagedCandidateCheckPath(host, source.Candidate)
		if err != nil {
			return err
		}
		sealed, _, err := initManagedReadCandidate(path, host.Owner)
		if err != nil || !sealed.Authority.same(authority.initManagedAuthority) || !initInstallationID.MatchString(source.Approach) {
			return errors.New("failure is not for the current approved outcome and approach")
		}
		receipt, digest, err := initManagedReadCheckReceipt(host, sealed, source.Measurement)
		if err != nil {
			return errors.New("repair requires an exact retained broker measurement")
		}
		currentReview := func(ctx context.Context) (initManagedReviewState, error) {
			if review == nil {
				return initManagedReviewState{}, errors.New("no current protected failure selection")
			}
			selected, err := review(ctx)
			if err != nil || selected.Gap != authority.Gap || selected.Source != source {
				return initManagedReviewState{}, errors.New("repair does not name the current protected failure and approach")
			}
			return selected.initManagedReviewState, nil
		}
		if receipt.passes(len(sealed.Request.Checks)) {
			disposition, err := initCurrentManagedDisposition(ctx, c, host, sealed, source.Review, "issues", currentReview)
			if err != nil || disposition.Signed.Decision.Measurement != source.Measurement || disposition.Signed.Decision.MeasurementSHA != digest {
				return errors.New("repair requires a current authenticated issues disposition on this measurement")
			}
			digest = disposition.ID
		} else if err := initManagedValidateMeasurementToolchain(ctx, c, host, sealed, receipt.Toolchain, currentReview); err != nil {
			return err
		}
		return r.failure(initRepairFailure{digest, sealed.ID, sealed.Allocation.AllocationID, sealed.Request.Policy, source.Approach}, sealed.Actors)
	})
}
