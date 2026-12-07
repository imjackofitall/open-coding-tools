package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func managedFixtureActor(subject string, seed byte) (initManagedActor, ed25519.PrivateKey) {
	key := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{seed}, ed25519.SeedSize))
	public := key.Public().(ed25519.PublicKey)
	return initManagedActor{Subject: subject, KeyID: fmt.Sprintf("%x", sha256.Sum256(public))}, key
}

func checkManagedReviewerDisposition(t *testing.T, c initCheckout, host initHost, sealed initManagedCandidate,
	current func(context.Context) (initManagedReviewState, error),
) {
	t.Helper()
	ctx := t.Context()
	installation, err := initReadSignedGrant(c, host.Grants)
	if err != nil {
		t.Fatal(err)
	}
	owner := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	dir := filepath.Join(host.Grants, "reviewers")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	register := func(actor initManagedActor, key ed25519.PrivateKey) string {
		t.Helper()
		grant := initManagedReviewerGrant{Installation: installation.Grant.Installation, Project: sealed.Authority.Project,
			GrantDigest: sealed.Authority.GrantDigest, Actor: actor, PublicKey: hex.EncodeToString(key.Public().(ed25519.PublicKey))}
		registered := initSignedManagedReviewerGrant{grant, ed25519.Sign(owner, initManagedReviewerPayload(grant))}
		raw, err := json.Marshal(registered)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, actor.KeyID+".json")
		if err := os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	independent, reviewerKey := managedFixtureActor("independent-reviewer", 14)
	credential := register(independent, reviewerKey)
	decision := initManagedReviewDecision{Candidate: sealed.ID, CheckRevision: sealed.Request.CheckRevision, ReviewerKey: independent.KeyID,
		Measurement: strings.Repeat("c", 32), MeasurementSHA: strings.Repeat("d", 64), Verdict: "pass", Findings: "Independent fixture decision records the approved change."}
	sign := func(decision initManagedReviewDecision, key ed25519.PrivateKey) []byte {
		t.Helper()
		wire, err := json.Marshal(initSignedManagedReviewDecision{decision, ed25519.Sign(key, initManagedDecisionPayload(decision))})
		if err != nil {
			t.Fatal(err)
		}
		return wire
	}
	refuse := func(want string, raw []byte) {
		t.Helper()
		if _, err := initRecordManagedDisposition(ctx, c, host, sealed.ID, raw, current); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("expected reviewer refusal %q: %v", want, err)
		}
	}
	refuse("signed structured record", []byte("PASS "+sealed.Request.Head+"\nBy: independent-reviewer\n"))
	_, holderKey := managedFixtureActor("managed-cook", 11)
	refuse("no valid signature", sign(decision, holderKey))
	for _, v := range []struct {
		subject string
		seed    byte
	}{
		{"managed-cook", 11},
		{"previous-cook", 12},
		{"config-contributor", 13},
		{"previous-cook-claimed-alias", 12},
		{"previous-cook", 15},
	} {
		actor, key := managedFixtureActor(v.subject, v.seed)
		register(actor, key)
		own := decision
		own.ReviewerKey = actor.KeyID
		refuse("cannot independently review", sign(own, key))
	}
	old := decision
	old.Candidate = strings.Repeat("1", 64)
	refuse("exact candidate", sign(old, reviewerKey))
	old = decision
	old.CheckRevision = strings.Repeat("2", len(sealed.Request.CheckRevision))
	refuse("accepted check revision", sign(old, reviewerKey))
	var changed initSignedManagedReviewDecision
	if err := json.Unmarshal(sign(decision, reviewerKey), &changed); err != nil {
		t.Fatal(err)
	}
	changed.Decision.Supersedes = strings.Repeat("e", 64)
	raw, err := json.Marshal(changed)
	if err != nil {
		t.Fatal(err)
	}
	refuse("no valid signature", raw)
	// This is a genuinely separate signature. Authentication must reach the
	// missing-measurement check without an installed Tart image or a fake receipt.
	refuse("exact retained broker measurement", sign(decision, reviewerKey))
	if err := os.Remove(credential); err != nil {
		t.Fatal(err)
	}
	refuse("no current reviewer registration", sign(decision, reviewerKey))
	path, err := initManagedCandidateCheckPath(host, sealed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(path); err != nil || len(entries) != 2 {
		t.Fatalf("untrusted reviewer input published a disposition: %v %v", entries, err)
	}
}

func TestManagedLandingFailedMeasurementsCannotApprove(t *testing.T) {
	// Construct failed/incomplete exit values to exercise the approval decision,
	// not fake runner receipts or provision an image.
	sealed := initManagedCandidate{Request: initLandingRequest{Checks: [][]string{{"first"}, {"second"}}}}
	for _, exits := range [][]initLandingGuestStatus{{23}, {0, 23}, {0}} {
		r := initManagedCheckReceipt{Measured: initLandingGuestResult{Exits: exits}}
		if initManagedVerdictSupported("pass", sealed, r) {
			t.Fatalf("failed or incomplete check exits accepted as a passing review: %v", exits)
		}
	}
}
