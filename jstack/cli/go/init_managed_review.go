package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

// The protected allocator records canonical actors, not free-text author or holder labels.
type initManagedActor struct {
	Subject string `json:"subject"`
	KeyID   string `json:"keyID"`
}

func (a initManagedActor) valid() bool {
	return initAgentID.MatchString(a.Subject) && strings.ToLower(a.Subject) == a.Subject && initInstallationID.MatchString(a.KeyID)
}

func initManagedActorsCover(actors []initManagedActor, history []string) bool {
	if len(history) == 0 {
		return false
	}
	for _, actor := range actors {
		if !actor.valid() {
			return false
		}
	}
	for _, holder := range history {
		if !slices.ContainsFunc(actors, func(actor initManagedActor) bool { return actor.Subject == holder }) {
			return false
		}
	}
	return true
}

type initManagedReviewerGrant struct {
	Installation string           `json:"installation"`
	Project      string           `json:"project"`
	GrantDigest  string           `json:"grantDigest"`
	Actor        initManagedActor `json:"actor"`
	PublicKey    string           `json:"publicKey"`
}

type initSignedManagedReviewerGrant struct {
	Grant     initManagedReviewerGrant `json:"grant"`
	Signature []byte                   `json:"signature"`
}

func initManagedReviewerPayload(grant initManagedReviewerGrant) []byte {
	body, _ := json.Marshal(grant)
	return append([]byte("jstack-managed-reviewer-v1\x00"), body...)
}

type initManagedReviewDecision struct {
	Candidate      string `json:"candidate"`
	Supersedes     string `json:"supersedes"`
	Measurement    string `json:"measurement"`
	MeasurementSHA string `json:"measurementSHA256"`
	CheckRevision  string `json:"checkRevision"`
	ReviewerKey    string `json:"reviewerKey"`
	Verdict        string `json:"verdict"`
	Findings       string `json:"findings"`
}

type initSignedManagedReviewDecision struct {
	Decision  initManagedReviewDecision `json:"decision"`
	Signature []byte                    `json:"signature"`
}

func initManagedDecisionPayload(decision initManagedReviewDecision) []byte {
	body, _ := json.Marshal(decision)
	return append([]byte("jstack-managed-review-decision-v2\x00"), body...)
}

func (s initSignedManagedReviewDecision) id() string {
	body, _ := json.Marshal(s)
	return fmt.Sprintf("%x", sha256.Sum256(body))
}

type initManagedDisposition struct {
	ID     string                          `json:"id"`
	Actor  initManagedActor                `json:"actor"`
	Signed initSignedManagedReviewDecision `json:"signed"`
}

func initAuthenticateManagedReviewer(c initCheckout, host initHost, sealed initManagedCandidate, signed initSignedManagedReviewDecision) (initManagedActor, error) {
	var empty initManagedActor
	d := signed.Decision
	if !initInstallationID.MatchString(d.ReviewerKey) || !initManagedActorsCover(sealed.Actors, sealed.Holders) {
		return empty, errors.New("reviewer key or sealed contributor identity is unavailable")
	}
	dir := filepath.Join(host.Grants, "reviewers")
	if err := host.local(dir, true); err != nil {
		return empty, errors.New("no current reviewer registration")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return empty, err
	}
	defer root.Close()
	name := d.ReviewerKey + ".json"
	// This record is private host data, not a key supplied by the reviewing agent.
	f, err := initChipolataEvidenceFile(root, name, host.Owner)
	if err != nil {
		return empty, errors.New("no current reviewer registration")
	}
	defer f.Close()
	body, err := io.ReadAll(io.LimitReader(f, (128<<10)+1))
	var registered initSignedManagedReviewerGrant
	if err != nil || len(body) > 128<<10 || initChipolataJSON(body, &registered) != nil {
		return empty, errors.New("invalid reviewer registration")
	}
	grant := registered.Grant
	public, err := hex.DecodeString(grant.PublicKey)
	if err != nil || len(public) != ed25519.PublicKeySize || !grant.Actor.valid() || grant.Actor.KeyID != d.ReviewerKey ||
		fmt.Sprintf("%x", sha256.Sum256(public)) != d.ReviewerKey || grant.Project != sealed.Authority.Project || grant.GrantDigest != sealed.Authority.GrantDigest {
		return empty, errors.New("reviewer registration does not match the project or current grant")
	}
	if err := host.local(host.Executable, false); err != nil {
		return empty, err
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		return empty, err
	}
	installed, err := initReadSignedGrant(c, host.Grants)
	if err != nil {
		return empty, err
	}
	owner, err := initVerifyGrant(c, installed, host.Owner, program)
	if err != nil || grant.Installation != installed.Grant.Installation ||
		!ed25519.Verify(owner, initManagedReviewerPayload(grant), registered.Signature) {
		return empty, errors.New("reviewer is not registered by the current installed checkout owner")
	}
	if !ed25519.Verify(ed25519.PublicKey(public), initManagedDecisionPayload(d), signed.Signature) {
		return empty, errors.New("review decision has no valid signature from the registered actor")
	}
	for _, actor := range sealed.Actors {
		if actor.Subject == grant.Actor.Subject || actor.KeyID == grant.Actor.KeyID {
			return empty, errors.New("a contributor or current or former lease holder cannot independently review this candidate")
		}
	}
	return grant.Actor, nil
}

func initManagedVerdictSupported(verdict string, sealed initManagedCandidate, receipt initManagedCheckReceipt) bool {
	return verdict != "pass" || receipt.passes(len(sealed.Request.Checks))
}

func initValidateManagedDisposition(ctx context.Context, c initCheckout, host initHost, sealed initManagedCandidate,
	signed initSignedManagedReviewDecision, current func(context.Context) (initManagedReviewState, error),
) (initManagedDisposition, error) {
	var empty initManagedDisposition
	d := signed.Decision
	if d.Candidate != sealed.ID || d.CheckRevision != sealed.Request.CheckRevision ||
		!initManagedRunNonce.MatchString(d.Measurement) || !initInstallationID.MatchString(d.MeasurementSHA) ||
		(d.Supersedes != "" && !initInstallationID.MatchString(d.Supersedes)) ||
		(d.Verdict != "pass" && d.Verdict != "issues" && d.Verdict != "blocked" && d.Verdict != "withdrawn") ||
		strings.TrimSpace(d.Findings) == "" || len(d.Findings) > 64<<10 {
		return empty, errors.New("review decision must name the exact candidate, accepted check revision and measured attempt")
	}
	actor, err := initAuthenticateManagedReviewer(c, host, sealed, signed)
	if err != nil {
		return empty, err
	}
	receipt, digest, err := initManagedReadCheckReceipt(host, sealed, d.Measurement)
	if err != nil || d.MeasurementSHA != digest {
		return empty, errors.New("review requires the exact retained broker measurement")
	}
	if err := initManagedValidateMeasurementToolchain(ctx, c, host, sealed, receipt.Toolchain, current); err != nil {
		return empty, err
	}
	if !initManagedVerdictSupported(d.Verdict, sealed, receipt) {
		return empty, errors.New("a failed or incomplete measurement cannot support a passing review")
	}
	return initManagedDisposition{ID: signed.id(), Actor: actor, Signed: signed}, nil
}

// The caller submits signed decision bytes, not a reviewer identity or a proposed measurement.
func initRecordManagedDisposition(ctx context.Context, c initCheckout, host initHost, candidate string, raw []byte,
	current func(context.Context) (initManagedReviewState, error),
) (initManagedDisposition, error) {
	var empty initManagedDisposition
	var signed initSignedManagedReviewDecision
	if len(raw) > 128<<10 || initChipolataJSON(raw, &signed) != nil {
		return empty, errors.New("review decisions require a signed structured record")
	}
	lock, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
	if err != nil {
		return empty, err
	}
	defer lock.Close()
	path, err := initManagedCandidateCheckPath(host, candidate)
	if err != nil {
		return empty, err
	}
	sealed, _, err := initManagedReadCandidate(path, host.Owner)
	if err != nil {
		return empty, err
	}
	if c.Worktree != c.Root || sealed.Checkout != c {
		return empty, errors.New("review candidate belongs to a different checkout")
	}
	disposition, err := initValidateManagedDisposition(ctx, c, host, sealed, signed, current)
	if err != nil {
		return empty, err
	}
	tip, err := initReadManagedDispositionTip(path, host.Owner, sealed)
	if err != nil {
		return empty, err
	}
	advance, err := initManagedDispositionAdvances(tip, disposition)
	if err != nil {
		return empty, err
	}
	if !advance {
		if tip.Actor != disposition.Actor {
			return empty, errors.New("current reviewer identity no longer matches its record")
		}
		parent, err := os.Open(path)
		if err != nil {
			return empty, err
		}
		return disposition, errors.Join(parent.Sync(), parent.Close())
	}
	body, err := json.Marshal(disposition)
	if err != nil {
		return empty, err
	}
	destination := filepath.Join(path, initManagedDispositionPrefix+disposition.ID)
	staged, err := os.MkdirTemp(path, ".review-")
	if err != nil {
		return empty, err
	}
	defer os.RemoveAll(staged)
	if err := initManagedWriteEvidence(staged, "decision.json", body); err != nil {
		return empty, err
	}
	if err := initManagedPublishDir(staged, destination); err != nil {
		return empty, err
	}
	return disposition, nil
}
