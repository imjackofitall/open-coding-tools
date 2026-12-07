package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func checkManagedRepair(t *testing.T, c initCheckout, host initHost, sealed initManagedCandidate,
	assign func(context.Context) (initManagedAuthority, error), review func(context.Context) (initManagedReviewState, error),
) {
	t.Helper()
	ctx := t.Context()
	id := func(n int) string { return fmt.Sprintf("%064x", n) }
	approach, alternative := id(1), id(2)
	policy := sealed.Request.Policy
	base, err := assign(ctx)
	if err != nil {
		t.Fatal(err)
	}
	admission := initRepairAdmission{base, id(3), policy}
	live := func(ctx context.Context) (initRepairAdmission, error) {
		a, err := assign(ctx)
		return initRepairAdmission{a, admission.Gap, admission.Policy}, err
	}
	deny := func(err error, text string) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), text) {
			t.Fatalf("want refusal containing %q, got %v", text, err)
		}
	}
	source := initRepairFailureSource{Candidate: sealed.ID, Measurement: strings.Repeat("a", 32), Approach: approach}
	selection := func(ctx context.Context) (initRepairCurrentFailure, error) {
		current, err := review(ctx)
		return initRepairCurrentFailure{current, admission.Gap, source}, err
	}
	_, err = initObserveManagedRepairFailure(ctx, c, host, live, selection, source)
	deny(err, "exact retained broker measurement")
	var second initRepairAdmission
	for _, changed := range []bool{true, false} {
		current := func(ctx context.Context) (initRepairAdmission, error) {
			if changed {
				if second.Gap != "" {
					return initRepairAdmission{}, errors.New("fixture approval removed")
				}
				second = admission
			}
			return live(ctx)
		}
		// State-machine input, not a measurement file or a successful VM check.
		_, err := initUpdateManagedRepair(ctx, c, host, current, func(_ initRepairAdmission, ledger *initRepairLedger) error {
			return ledger.failure(initRepairFailure{id(4), sealed.ID, sealed.Allocation.AllocationID, policy, approach}, sealed.Actors)
		})
		if changed {
			deny(err, "approval changed")
			if _, err := initAdmitManagedRepairAllocation(ctx, c, host, live, nil); err != nil {
				t.Fatalf("revoked mutation leaked into the ledger: %v", err)
			}
		} else if err != nil {
			t.Fatal(err)
		}
	}
	_, err = initAdmitManagedRepairAllocation(ctx, c, host, live, nil)
	deny(err, "retained gap")

	fresh, _ := managedFixtureActor("fresh-diagnostician", 31)
	cook, _ := managedFixtureActor("new-cook", 32)
	order := func(n int, kind initRepairKind, actor initManagedActor) initRepairOrder {
		return initRepairOrder{Operation: fmt.Sprintf("%032x", n), Kind: kind, Allocation: fmt.Sprintf("a5a3dc01-54bc-4116-9215-%012x", n),
			Actor: actor, Approach: approach, Policy: admission.Policy}
	}
	reserve := func(o initRepairOrder, refusal string) initRepairAttempt {
		t.Helper()
		a, err := initAdmitManagedRepairAllocation(ctx, c, host, live, &o)
		if refusal != "" {
			deny(err, refusal)
		} else if err != nil {
			t.Fatal(err)
		}
		return a
	}
	dispatch := func(o initRepairOrder, state, run, reason string, charged int) {
		t.Helper()
		ledger, err := initRecordManagedRepairDispatch(ctx, c, host, live, o.Operation, state, run, reason)
		if err != nil || ledger.charged() != charged {
			t.Fatalf("dispatch %s: charged %d want %d: %v", state, ledger.charged(), charged, err)
		}
	}
	failed := func(o initRepairOrder, n int, charged int) {
		t.Helper()
		failure := initRepairFailure{id(n), id(n + 16), o.Allocation, o.Policy, o.Approach}
		for range 2 {
			ledger, err := initUpdateManagedRepair(ctx, c, host, live, func(_ initRepairAdmission, ledger *initRepairLedger) error {
				return ledger.failure(failure, []initManagedActor{o.Actor})
			})
			if err != nil || ledger.charged() != charged || ledger.active() != nil {
				t.Fatalf("record/replay failure: charged %d want %d: %v", ledger.charged(), charged, err)
			}
		}
	}
	for n, reason := range []string{"stale base", "missing runner", "expired lease"} {
		o := order(10+n, initRepairCorrection, cook)
		reserve(o, "")
		dispatch(o, "not-started", "", reason, 0)
		if a := reserve(o, ""); a.State != "not-started" || a.Reason != reason {
			t.Fatalf("replay did not recover the no-start result: %+v", a)
		}
	}
	first := order(20, initRepairCorrection, cook)
	reserve(first, "")
	dispatch(first, "unknown", id(20), "spawn receipt not yet corroborated", 0)
	reserve(order(21, initRepairCorrection, cook), "pending dispatch")
	dispatch(first, "started", id(20), "", 1)
	dispatch(first, "started", id(20), "", 1)
	_, err = initRecordManagedRepairDispatch(ctx, c, host, live, first.Operation, "not-started", id(20), "expired lease")
	deny(err, "established launch outcome")
	failed(first, 30, 1)
	secondCorrection := order(22, initRepairCorrection, sealed.Actors[0])
	reserve(secondCorrection, "")
	dispatch(secondCorrection, "started", id(22), "", 2)
	failed(secondCorrection, 32, 2)
	reserve(order(23, initRepairCorrection, fresh), "exhausted")
	_, err = initAdmitManagedRepairAllocation(ctx, c, host, live, nil)
	deny(err, "retained gap")

	// A fresh process must see the actual retained budget, not in-memory state.
	body, err := json.Marshal(struct {
		Checkout  initCheckout
		Host      initHost
		Admission initRepairAdmission
		Order     initRepairOrder
	}{c, host, admission, order(26, initRepairCorrection, fresh)})
	if err != nil {
		t.Fatal(err)
	}
	probe := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestManagedRepairRestartProbe$")
	probe.Env = append(os.Environ(), "JSTACK_TEST_REPAIR_RESTART="+string(body))
	if out, err := probe.CombinedOutput(); err != nil {
		t.Fatalf("restarted allocator: %s: %v", out, err)
	}

	unrelated := func(ctx context.Context) (initRepairAdmission, error) {
		a, err := live(ctx)
		a.Gap = id(40)
		return a, err
	}
	if _, err := initAdmitManagedRepairAllocation(ctx, c, host, unrelated, nil); err != nil {
		t.Fatalf("an unrelated admitted gap was blocked by repair exhaustion: %v", err)
	}
	lock, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
	if err != nil {
		t.Fatal(err)
	}
	_, err = initAdmitManagedRepairAllocation(ctx, c, host, live, nil)
	lock.Close()
	if err == nil {
		t.Fatal("concurrent allocator bypassed the checkout lock")
	}

	diagnosis := order(24, initRepairDiagnosis, fresh)
	alias := diagnosis
	alias.Actor = initManagedActor{Subject: fresh.Subject, KeyID: cook.KeyID}
	reserve(alias, "fresh actor")
	if reserve(diagnosis, "").needsWriteLease() {
		t.Fatal("read-only diagnosis obtained write lease eligibility")
	}
	dispatch(diagnosis, "started", id(24), "", 2)
	diagnostic := initRepairDiagnosticEvidence{Operation: diagnosis.Operation, Actor: fresh, Evidence: id(32), Approach: alternative, Policy: id(41)}
	_, err = initRecordManagedRepairDiagnosis(ctx, c, host, live, diagnostic)
	deny(err, "new evidence")
	diagnostic.Evidence, diagnostic.Policy = id(43), policy
	_, err = initRecordManagedRepairDiagnosis(ctx, c, host, live, diagnostic)
	deny(err, "distinguishing check")
	diagnostic.Policy = id(41)
	for range 2 {
		if _, err := initRecordManagedRepairDiagnosis(ctx, c, host, live, diagnostic); err != nil {
			t.Fatal(err)
		}
	}
	trial := order(25, initRepairAlternative, cook)
	trial.Approach, trial.Policy = alternative, diagnostic.Policy
	reserve(trial, "current accepted check policy")
	admission.Policy = diagnostic.Policy // Distinct policy selection supplied by the state-machine harness.
	reserve(trial, "")
	dispatch(trial, "started", id(25), "", 2)
	failed(trial, 45, 2)
	trial.Operation, trial.Allocation = order(27, initRepairAlternative, fresh).Operation, order(27, initRepairAlternative, fresh).Allocation
	reserve(trial, "closed")
	entries, err := os.ReadDir(filepath.Join(host.Grants, "repairs"))
	if err != nil || len(entries) != 1 {
		t.Fatalf("inspectable retained repair ledger: %v %v", entries, err)
	}
	t.Log("signed fixture refused missing measurement; ledger retained two corrections across process restart, kept unrelated gap eligible and refused a second alternative")
}

func TestManagedRepairRestartProbe(t *testing.T) {
	payload := os.Getenv("JSTACK_TEST_REPAIR_RESTART")
	if payload == "" {
		return
	}
	var fixture struct {
		Checkout  initCheckout
		Host      initHost
		Admission initRepairAdmission
		Order     initRepairOrder
	}
	if err := json.Unmarshal([]byte(payload), &fixture); err != nil {
		t.Fatal(err)
	}
	_, err := initAdmitManagedRepairAllocation(t.Context(), fixture.Checkout, fixture.Host, func(context.Context) (initRepairAdmission, error) {
		return fixture.Admission, nil
	}, &fixture.Order)
	if err == nil || !strings.Contains(err.Error(), "exhausted") {
		t.Fatalf("after restart, expected exhausted repair budget: %v", err)
	}
}
