package main

import (
	"crypto/ed25519"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagedLandingCurrentDisposition(t *testing.T) {
	host := initHost{Grants: initIdentityTestDir(t, t.TempDir()), Owner: uint32(os.Getuid())}
	sealed := initManagedCandidate{ID: strings.Repeat("a", 64), Request: initLandingRequest{initLandingBinding: initLandingBinding{
		CheckRevision: strings.Repeat("b", 40),
	}}}
	contributor, _ := managedFixtureActor("cook", 40)
	sealed.Actors, sealed.Holders = []initManagedActor{contributor}, []string{contributor.Subject}
	owner, key := managedFixtureActor("reviewer", 41)
	other, otherKey := managedFixtureActor("second-reviewer", 42)
	record := func(verdict, supersedes string, actor initManagedActor, key ed25519.PrivateKey) initManagedDisposition {
		d := initManagedReviewDecision{Candidate: sealed.ID, Supersedes: supersedes, CheckRevision: sealed.Request.CheckRevision,
			Measurement: strings.Repeat("c", 32), MeasurementSHA: strings.Repeat("d", 64), ReviewerKey: actor.KeyID,
			Verdict: verdict, Findings: "Fixture review metadata. No broker measurement is manufactured."}
		signed := initSignedManagedReviewDecision{d, ed25519.Sign(key, initManagedDecisionPayload(d))}
		return initManagedDisposition{ID: signed.id(), Actor: actor, Signed: signed}
	}
	first := record("pass", "", owner, key)
	issues := record("issues", first.ID, owner, key)
	blocked := record("blocked", issues.ID, other, otherKey)
	withdrawn := record("withdrawn", blocked.ID, other, otherKey)
	foreignWithdrawal := record("withdrawn", blocked.ID, owner, key)
	if _, err := initManagedDispositionAdvances(blocked, foreignWithdrawal); err == nil {
		t.Fatal("another reviewer withdrew the current review")
	}

	path := initIdentityTestDir(t, filepath.Join(host.Grants, "candidates", sealed.ID))
	write := func(r initManagedDisposition) {
		t.Helper()
		dir := filepath.Join(path, initManagedDispositionPrefix+r.ID)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		body, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		// The structural fixture writes only synthetic decision history. Nothing
		// grants or certifies a candidate, and no check receipt is created.
		if err := os.WriteFile(filepath.Join(dir, "decision.json"), body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	// A stage folder with an unfinished decision, written here by hand: reading the history must skip it.
	stage, err := os.MkdirTemp(path, ".review-")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stage, "decision.json"), []byte("unfinished stage"), 0600); err != nil {
		t.Fatal(err)
	}
	var previous initManagedDisposition
	for _, next := range []initManagedDisposition{first, issues, blocked, withdrawn} {
		if advance, err := initManagedDispositionAdvances(previous, next); !advance || err != nil {
			t.Fatalf("signed successor %s refused: %v", next.Signed.Decision.Verdict, err)
		}
		write(next)
		tip, err := initReadManagedDispositionTip(path, host.Owner, sealed)
		if err != nil || tip.ID != next.ID {
			t.Fatalf("reopened history selected %s rather than %s: %v", tip.ID, next.ID, err)
		}
		if advance, err := initManagedDispositionAdvances(tip, next); advance || err != nil {
			t.Fatalf("current review replay advanced history: %v", err)
		}
		if previous.ID != "" {
			if advance, err := initManagedDispositionAdvances(tip, first); advance || err == nil {
				t.Fatal("historical PASS could supersede the current record by replay")
			}
			if _, err := initCurrentManagedDisposition(t.Context(), initCheckout{}, host, sealed, first.ID, "pass", nil); err == nil ||
				!strings.Contains(err.Error(), "not current") {
				t.Fatalf("historical PASS is selectable after %s: %v", next.Signed.Decision.Verdict, err)
			}
		}
		previous = tip
	}
	if _, err := initCurrentManagedDisposition(t.Context(), initCheckout{}, host, sealed, withdrawn.ID, "withdrawn", nil); err == nil ||
		!strings.Contains(err.Error(), "no current reviewer registration") {
		t.Fatalf("missing reviewer delegation fell back to history: %v", err)
	}
	if _, err := initCurrentManagedDisposition(t.Context(), initCheckout{}, host, sealed, withdrawn.ID, "pass", nil); err == nil ||
		!strings.Contains(err.Error(), "not current") {
		t.Fatalf("withdrawal satisfied a passing gate: %v", err)
	}
	write(record("blocked", first.ID, other, otherKey))
	if _, err := initReadManagedDispositionTip(path, host.Owner, sealed); err == nil || !strings.Contains(err.Error(), "conflicting") {
		t.Fatalf("forked history selected an approval: %v", err)
	}
}
