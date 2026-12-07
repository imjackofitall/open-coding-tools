package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"syscall"
)

const initManagedCheckLogLimit = 1 << 20

var initManagedRunNonce = regexp.MustCompile(`^[a-f0-9]{32}$`)

// Current is resolved by the installed host using the review action and the protected allocation history.
type initManagedReviewState struct {
	Authority  initManagedAuthority
	Allocation string
	Card       string
	State      string
	History    []string
	Actors     []initManagedActor
}

type initManagedCheckReceipt struct {
	Candidate string                 `json:"candidate"`
	Toolchain initLandingToolchain   `json:"toolchain"`
	Measured  initLandingGuestResult `json:"measured"`
	LogSHA    string                 `json:"logSHA256"`
	LogBytes  int64                  `json:"logBytes"`
}

type initManagedCheckLog struct {
	mu        sync.Mutex
	file      *os.File
	bytes     int64
	truncated bool
}

func (l *initManagedCheckLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	limit := min(int64(len(p)), initManagedCheckLogLimit-l.bytes)
	l.truncated = l.truncated || limit != int64(len(p))
	if limit != 0 {
		n, err := l.file.Write(p[:limit])
		l.bytes += int64(n)
		if err != nil {
			return n, err
		}
	}
	return len(p), nil
}

// A measured pass is not a review disposition. Approval also requires an authenticated independent reviewer.
func (r initManagedCheckReceipt) passes(checks int) bool {
	if checks == 0 || len(r.Measured.Exits) != checks {
		return false
	}
	for _, code := range r.Measured.Exits {
		if code != 0 {
			return false
		}
	}
	return true
}

func initManagedCheckReceiptMatches(sealed initManagedCandidate, r initManagedCheckReceipt) bool {
	req := sealed.Request
	req.Nonce = r.Measured.Nonce
	if r.Candidate != sealed.ID || !initManagedRunNonce.MatchString(req.Nonce) || !r.Toolchain.approvedPins() ||
		!initInstallationID.MatchString(r.LogSHA) || r.LogBytes < 0 || r.LogBytes > initManagedCheckLogLimit ||
		r.Measured.initLandingBinding != req.initLandingBinding || r.Measured.Frozen != req.Frozen ||
		!slices.Equal(r.Measured.Repos, req.Repos) || len(r.Measured.Exits) == 0 || len(r.Measured.Exits) > len(req.Checks) {
		return false
	}
	if r.passes(len(req.Checks)) {
		return true
	}
	for i, code := range r.Measured.Exits {
		if code != 0 {
			return i == len(r.Measured.Exits)-1 && code > 0 && code <= 255
		}
	}
	return false
}

func initManagedCandidateCheckPath(host initHost, id string) (string, error) {
	if !initInstallationID.MatchString(id) {
		return "", errors.New("supply an exact candidate seal ID")
	}
	path := filepath.Join(host.Grants, "candidates", id)
	if err := host.local(path, true); err != nil {
		return "", err
	}
	return path, nil
}

func initManagedCheckToolchain(ctx context.Context, c initCheckout, host initHost, sealed initManagedCandidate,
	current func(context.Context) (initManagedReviewState, error),
) (initLandingToolchain, error) {
	var empty initLandingToolchain
	if current == nil || c.Root != c.Worktree || sealed.Checkout != c {
		return empty, errors.New("no current authority for this candidate and checkout")
	}
	live, err := current(ctx)
	if err != nil || !sealed.Authority.same(live.Authority) {
		return empty, errors.New("owner grant, approved outcome or accepted checks changed since hand-in")
	}
	if (live.State != "held" && live.State != "released") || live.Allocation != sealed.Allocation.AllocationID ||
		live.Card != sealed.Allocation.Card || !slices.Equal(live.History, sealed.Holders) || !slices.Equal(live.Actors, sealed.Actors) {
		return empty, errors.New("candidate allocation was revoked, superseded or no longer has matching holder history")
	}
	base, err := initLandingGit(ctx, c.Root, "show-ref", "--verify", "--hash", "--", sealed.Authority.IntegrationRef).Output()
	if err != nil || string(base) != sealed.Request.Base+"\n" {
		return empty, errors.New("the integration ref no longer matches the sealed base")
	}
	pin, err := initLandingGit(ctx, c.Root, "show-ref", "--verify", "--hash", "--", "refs/jstack/candidates/"+sealed.ID).Output()
	if err != nil || string(pin) != sealed.Request.Head+"\n" {
		return empty, errors.New("the sealed candidate no longer has its exact retained commit")
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	return initReadManagedLandingToolchain(c, host, live.Authority)
}

func initManagedValidateMeasurementToolchain(ctx context.Context, c initCheckout, host initHost, sealed initManagedCandidate,
	measured initLandingToolchain, current func(context.Context) (initManagedReviewState, error),
) error {
	live, err := initManagedCheckToolchain(ctx, c, host, sealed, current)
	if err != nil {
		return err
	}
	if measured != live {
		return errors.New("the retained measurement used a toolchain that is no longer approved")
	}
	return nil
}

// Only this host operation invokes the approved runner and turns its output into a receipt.
// The current-authority lookup runs under the checkout lock; guest execution holds no repo lock.
func initRunManagedCandidate(ctx context.Context, c initCheckout, host initHost, id string,
	current func(context.Context) (initManagedReviewState, error),
) (initManagedCheckReceipt, error) {
	var empty initManagedCheckReceipt
	path, err := initManagedCandidateCheckPath(host, id)
	if err != nil {
		return empty, err
	}
	sealed, _, err := initManagedReadCandidate(path, host.Owner)
	if err != nil {
		return empty, err
	}
	validate := func() (*os.File, initLandingToolchain, error) {
		lock, err := initCheckoutLock(c, syscall.LOCK_EX|syscall.LOCK_NB)
		if err != nil {
			return nil, initLandingToolchain{}, err
		}
		tools, err := initManagedCheckToolchain(ctx, c, host, sealed, current)
		if err != nil {
			lock.Close()
			return nil, initLandingToolchain{}, err
		}
		return lock, tools, nil
	}
	lock, tools, err := validate()
	if err != nil {
		return empty, err
	}
	lock.Close()
	staged, err := os.MkdirTemp(path, ".check-")
	if err != nil {
		return empty, err
	}
	defer os.RemoveAll(staged)
	work, err := os.MkdirTemp(path, ".work-")
	if err != nil {
		return empty, err
	}
	defer os.RemoveAll(work)
	f, err := os.OpenFile(filepath.Join(staged, "check.log"), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return empty, err
	}
	defer f.Close()
	log := &initManagedCheckLog{file: f}
	result, runErr := initRunLandingChecks(ctx, c, host, tools, work, sealed.Request, log)
	var failed *initLandingCheckFailure
	if runErr != nil && (!errors.As(runErr, &failed) || errors.Is(runErr, errInitLandingDisposal)) {
		return empty, runErr
	}
	if log.truncated {
		return empty, errors.New("isolated runner diagnostics exceeded the retained log limit")
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return empty, err
	}
	hash := sha256.New()
	size, err := io.Copy(hash, f)
	if err != nil {
		return empty, err
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return empty, err
	}
	receipt := initManagedCheckReceipt{sealed.ID, tools, result, fmt.Sprintf("%x", hash.Sum(nil)), size}
	if !initManagedCheckReceiptMatches(sealed, receipt) {
		return empty, errors.New("measured exit evidence did not match the sealed candidate")
	}
	lock, live, err := validate()
	if err != nil {
		return empty, err
	}
	defer lock.Close()
	if live != tools {
		return empty, errors.New("owner-approved landing toolchain changed during the measured check")
	}
	body, err := json.Marshal(receipt)
	if err != nil {
		return empty, err
	}
	if err := initManagedWriteEvidence(staged, "receipt.json", body); err != nil {
		return empty, err
	}
	if err := initManagedPublishDir(staged, filepath.Join(path, "check-"+result.Nonce)); err != nil {
		return empty, err
	}
	return receipt, runErr
}

func initManagedReadCheckReceipt(host initHost, sealed initManagedCandidate, nonce string) (initManagedCheckReceipt, string, error) {
	var receipt initManagedCheckReceipt
	if !initManagedRunNonce.MatchString(nonce) {
		return receipt, "", errors.New("supply an exact check attempt ID")
	}
	candidatePath, err := initManagedCandidateCheckPath(host, sealed.ID)
	if err != nil {
		return receipt, "", err
	}
	path := filepath.Join(candidatePath, "check-"+nonce)
	if err := host.local(path, true); err != nil {
		return receipt, "", err
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return receipt, "", err
	}
	defer root.Close()
	f, err := initChipolataEvidenceFile(root, "receipt.json", host.Owner)
	if err != nil {
		return receipt, "", err
	}
	defer f.Close()
	body, err := io.ReadAll(io.LimitReader(f, (256<<10)+1))
	if err != nil || len(body) > 256<<10 || initChipolataJSON(body, &receipt) != nil || receipt.Measured.Nonce != nonce || !initManagedCheckReceiptMatches(sealed, receipt) {
		return initManagedCheckReceipt{}, "", errors.New("retained check receipt does not match the exact sealed candidate")
	}
	log, err := initChipolataEvidenceFile(root, "check.log", host.Owner)
	if err != nil {
		return initManagedCheckReceipt{}, "", err
	}
	defer log.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, io.LimitReader(log, initManagedCheckLogLimit+1))
	if err != nil || size != receipt.LogBytes || fmt.Sprintf("%x", hash.Sum(nil)) != receipt.LogSHA {
		return initManagedCheckReceipt{}, "", errors.New("retained runner log differs from its receipt")
	}
	return receipt, fmt.Sprintf("%x", sha256.Sum256(body)), nil
}
