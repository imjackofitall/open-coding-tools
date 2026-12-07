package main

import (
	"errors"
	"slices"
)

type initRepairKind string

const (
	initRepairCorrection  initRepairKind = "correction"
	initRepairDiagnosis   initRepairKind = "diagnosis"
	initRepairAlternative initRepairKind = "alternative"
)

type initRepairFailure struct {
	ID         string `json:"id"`
	Candidate  string `json:"candidate"`
	Allocation string `json:"allocation"`
	Policy     string `json:"policy"`
	Approach   string `json:"approach"`
}

type initRepairOrder struct {
	Operation  string           `json:"operation"`
	Kind       initRepairKind   `json:"kind"`
	Allocation string           `json:"allocation"`
	Actor      initManagedActor `json:"actor"`
	Approach   string           `json:"approach"`
	Policy     string           `json:"policy"`
}

type initRepairAttempt struct {
	initRepairOrder
	State  string `json:"state"`
	Run    string `json:"run,omitempty"`
	Reason string `json:"reason,omitempty"`
}

func (a initRepairAttempt) needsWriteLease() bool { return a.Kind != initRepairDiagnosis }

type initRepairDiagnosticEvidence struct {
	Operation string           `json:"operation"`
	Actor     initManagedActor `json:"actor"`
	Evidence  string           `json:"evidence"`
	Approach  string           `json:"alternativeApproach,omitempty"`
	Policy    string           `json:"distinguishingPolicy,omitempty"`
}

type initRepairLedger struct {
	Key          initRepairKey                 `json:"key"`
	Failures     []initRepairFailure           `json:"failures"`
	Attempts     []initRepairAttempt           `json:"attempts"`
	Diagnosis    *initRepairDiagnosticEvidence `json:"diagnosis,omitempty"`
	Participants []initManagedActor            `json:"participants"`
}

func (r *initRepairLedger) active() *initRepairAttempt {
	if len(r.Attempts) == 0 {
		return nil
	}
	last := &r.Attempts[len(r.Attempts)-1]
	switch last.State {
	case "reserved", "unknown", "started":
		return last
	default:
		return nil
	}
}

func (r *initRepairLedger) failure(failure initRepairFailure, actors []initManagedActor) error {
	if !initInstallationID.MatchString(failure.ID) || !initInstallationID.MatchString(failure.Candidate) ||
		!initAllocationID.MatchString(failure.Allocation) || !initInstallationID.MatchString(failure.Policy) ||
		!initInstallationID.MatchString(failure.Approach) || len(actors) == 0 {
		return errors.New("repair requires exact failure and contributor evidence")
	}
	for _, actor := range actors {
		if !actor.valid() {
			return errors.New("repair failure has no canonical contributor identity")
		}
	}
	for _, existing := range r.Failures {
		if existing.ID == failure.ID {
			if existing != failure {
				return errors.New("failure identity already has different evidence")
			}
			return nil
		}
	}
	if len(r.Failures) != 0 {
		active := r.active()
		if active == nil || active.State != "started" || active.Kind == initRepairDiagnosis || active.Allocation != failure.Allocation ||
			active.Approach != failure.Approach || active.Policy != failure.Policy || !slices.Contains(actors, active.Actor) {
			return errors.New("failure does not belong to a dispatched correction for this gap")
		}
		active.State = "failed"
	}
	r.Failures = append(r.Failures, failure)
	for _, actor := range actors {
		if !slices.Contains(r.Participants, actor) {
			r.Participants = append(r.Participants, actor)
		}
	}
	return nil
}

func (r *initRepairLedger) charged() int {
	n := 0
	for _, attempt := range r.Attempts {
		if attempt.Kind == initRepairCorrection && (attempt.State == "started" || attempt.State == "failed" || attempt.State == "passed") {
			n++
		}
	}
	return n
}

func (r *initRepairLedger) reserve(order initRepairOrder) (initRepairAttempt, error) {
	if !initManagedRunNonce.MatchString(order.Operation) || !initAllocationID.MatchString(order.Allocation) ||
		!order.Actor.valid() || !initInstallationID.MatchString(order.Approach) || !initInstallationID.MatchString(order.Policy) {
		return initRepairAttempt{}, errors.New("repair needs an operation ID, allocation, approach and accepted check policy")
	}
	for _, attempt := range r.Attempts {
		if attempt.Operation == order.Operation {
			if attempt.initRepairOrder != order {
				return initRepairAttempt{}, errors.New("repair operation already binds different immutable inputs")
			}
			return attempt, nil
		}
		if attempt.Allocation == order.Allocation {
			return initRepairAttempt{}, errors.New("repair allocation already belongs to another operation")
		}
	}
	if r.active() != nil || len(r.Failures) == 0 {
		return initRepairAttempt{}, errors.New("repair needs current failure evidence and no pending dispatch for this gap")
	}
	for _, attempt := range r.Attempts {
		if attempt.State == "passed" || attempt.Kind == initRepairAlternative && attempt.State == "failed" {
			return initRepairAttempt{}, errors.New("repair path is closed for this outcome")
		}
	}
	charged := r.charged()
	last := r.Failures[len(r.Failures)-1]
	switch order.Kind {
	case initRepairCorrection:
		if charged >= 2 || order.Approach != r.Failures[0].Approach {
			return initRepairAttempt{}, errors.New("two corrections are exhausted or the planned approach changed")
		}
	case initRepairDiagnosis:
		if charged != 2 || r.Diagnosis != nil || order.Approach != r.Failures[0].Approach || order.Policy != last.Policy {
			return initRepairAttempt{}, errors.New("read-only diagnosis requires two failed corrections and no completed diagnosis")
		}
		if slices.ContainsFunc(r.Participants, func(actor initManagedActor) bool {
			return actor.Subject == order.Actor.Subject || actor.KeyID == order.Actor.KeyID
		}) {
			return initRepairAttempt{}, errors.New("diagnosis requires a fresh actor who did not contribute to the failed approaches")
		}
	case initRepairAlternative:
		if r.Diagnosis == nil || r.Diagnosis.Approach == "" || order.Approach != r.Diagnosis.Approach || order.Policy != r.Diagnosis.Policy {
			return initRepairAttempt{}, errors.New("alternative requires a materially different approach and a distinguishing approved check")
		}
	default:
		return initRepairAttempt{}, errors.New("unknown repair request")
	}
	next := initRepairAttempt{initRepairOrder: order, State: "reserved"}
	r.Attempts = append(r.Attempts, next)
	return next, nil
}

// Only the launch broker resolves a reservation, using corroborated start or refusal evidence.
func (r *initRepairLedger) dispatch(operation, state, run, reason string) error {
	if (state != "not-started" && state != "unknown" && state != "started") ||
		(run != "" && !initInstallationID.MatchString(run)) || (state != "not-started" && run == "") ||
		(state == "not-started" && reason == "") || len(reason) > 128 {
		return errors.New("repair dispatch needs verified launch evidence")
	}
	for i := range r.Attempts {
		a := &r.Attempts[i]
		if a.Operation != operation {
			continue
		}
		if a.Run == run && (a.State == state && a.Reason == reason ||
			state == "started" && (a.State == "failed" || a.State == "passed" || a.State == "diagnosed")) {
			return nil
		}
		if (a.State != "reserved" && a.State != "unknown") || (a.Run != "" && a.Run != run) {
			return errors.New("dispatch cannot replace an established launch outcome")
		}
		a.State, a.Run, a.Reason = state, run, reason
		return nil
	}
	return errors.New("no matching repair reservation")
}

func (r *initRepairLedger) diagnosis(evidence initRepairDiagnosticEvidence) error {
	if r.Diagnosis != nil {
		if *r.Diagnosis == evidence {
			return nil
		}
		return errors.New("diagnosis already has a retained outcome")
	}
	active := r.active()
	if active == nil || active.Kind != initRepairDiagnosis || active.State != "started" || active.Operation != evidence.Operation ||
		active.Actor != evidence.Actor || !initInstallationID.MatchString(evidence.Evidence) ||
		slices.ContainsFunc(r.Failures, func(f initRepairFailure) bool { return f.ID == evidence.Evidence }) {
		return errors.New("new evidence must come from the dispatched read-only diagnosis")
	}
	if evidence.Approach != "" {
		if !initInstallationID.MatchString(evidence.Approach) || !initInstallationID.MatchString(evidence.Policy) ||
			evidence.Approach == active.Approach || evidence.Policy == active.Policy {
			return errors.New("alternative must change the approach and have a distinguishing check")
		}
	} else if evidence.Policy != "" {
		return errors.New("a check alone does not supply a materially different approach")
	}
	r.Diagnosis = &evidence
	active.State = "diagnosed"
	return nil
}
