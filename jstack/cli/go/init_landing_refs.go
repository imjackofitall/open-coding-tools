package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

const initLandingRefsPending = "pending-ref-landing.json"

var initLandingRefID = regexp.MustCompile(`^[a-f0-9]{32}$`)
var initLandingRefsAbsent = errors.New("no protected landing intent")

type initLandingRefsRequest struct {
	Operation, IntegrationRef, SealID, Base, Candidate string
}

func (r initLandingRefsRequest) retainedRef() string {
	return "refs/jstack/candidates/" + r.SealID
}

func initLandingRefsForCandidate(c initCheckout, operation string, seal initManagedCandidate) (initLandingRefsRequest, error) {
	if !initInstallationID.MatchString(seal.ID) || seal.ID != seal.key() || seal.Checkout != c ||
		seal.Authority.Code != c.Root || seal.Request.Nonce != "" {
		return initLandingRefsRequest{}, errors.New("landing requires the exact candidate seal for this checkout")
	}
	return initLandingRefsRequest{operation, seal.Authority.IntegrationRef, seal.ID, seal.Request.Base, seal.Request.Head}, nil
}

type initLandingRefsIntent struct {
	Checkout            initCheckout
	Request             initLandingRefsRequest
	Token, ReflogBefore string
}

type initLandingRefState string

const (
	initLandingRefApplied initLandingRefState = "applied"
	initLandingRefAborted initLandingRefState = "aborted"
)

type initLandingRefReceipt struct {
	Operation, SealID, Ref, Before, SHA string
	State                               initLandingRefState
}

// Every ref write runs with Git's own syncs pinned, as "What durable means" sets out: objects and refs synced, by
// fsync, whatever the user's config says.
func initLandingRefGit(ctx context.Context, c initCheckout, args ...string) *exec.Cmd {
	return initLaunchGit(ctx, c, append([]string{
		"--no-replace-objects", "--no-lazy-fetch", "--no-optional-locks", "-c", "core.fsync=objects,reference", "-c", "core.fsyncMethod=fsync",
		"-c", "submodule.recurse=false", "-c", "core.ignoreStat=false", "-c", "core.fileMode=true",
	}, args...)...)
}

func initLandingRefRead(ctx context.Context, c initCheckout, args ...string) (string, error) {
	out, err := initLandingRefGit(ctx, c, args...).Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) && len(exit.Stderr) != 0 {
		return "", fmt.Errorf("%w: %s", err, strings.TrimSpace(string(exit.Stderr)))
	}
	return string(out), err
}

func initLandingRefExitOne(err error) bool {
	var exit *exec.ExitError
	return errors.As(err, &exit) && exit.ExitCode() == 1
}

func initCodeRefWidth(ctx context.Context, c initCheckout) (int, error) {
	format, err := initLandingRefRead(ctx, c, "rev-parse", "--show-object-format")
	if err != nil {
		return 0, err
	}
	switch format {
	case "sha1\n":
		return 40, nil
	case "sha256\n":
		return 64, nil
	default:
		return 0, fmt.Errorf("unsupported Git object format %q", strings.TrimSpace(format))
	}
}

type initCodeRefPin struct{ Ref, SHA string }
type initCodeRefPins struct{ Planning, Integration initCodeRefPin }

type initCodeRefHold struct{ pipe *os.File }

func (hold initCodeRefHold) inherit(cmd *exec.Cmd) {
	if hold.pipe != nil {
		cmd.ExtraFiles = append(cmd.ExtraFiles, hold.pipe)
	}
}

// The caller holds the host approval lock and verifies signed authority with
// these pins held. The Plans callback waits for its actual ref writer, which
// inherits the hold so broker death alone cannot unlock the code refs.
func initWithCodeRefsLocked(ctx context.Context, c initCheckout, pins initCodeRefPins, writePlans func(initCodeRefHold) error) (retErr error) {
	if c.Root == "" || c.Worktree != c.Root {
		return errors.New("code ref verification requires the canonical integration checkout")
	}
	if actual, err := initIdentity(c.Root); err != nil || actual != c {
		return errors.New("code checkout identity changed")
	}
	width, err := initCodeRefWidth(ctx, c)
	if err != nil {
		return err
	}
	if !strings.HasPrefix(pins.Integration.Ref, "refs/heads/") {
		return errors.New("integration pin must name a full local branch")
	}
	verify := []initCodeRefPin{pins.Planning, pins.Integration}
	if pins.Planning.Ref == pins.Integration.Ref {
		if pins.Planning.SHA != pins.Integration.SHA {
			return errors.New("planning and integration pins disagree on the same ref")
		}
		verify = verify[:1]
	}
	for _, pin := range verify {
		if !strings.HasPrefix(pin.Ref, "refs/") || initLandingRefGit(ctx, c, "check-ref-format", pin.Ref).Run() != nil ||
			len(pin.SHA) != width || !initCommitID.MatchString(pin.SHA) {
			return errors.New("code pins require full refs and exact commit IDs")
		}
		kind, err := initLandingRefRead(ctx, c, "cat-file", "-t", pin.SHA)
		if err != nil || kind != "commit\n" {
			return fmt.Errorf("code pin %s does not name a direct commit", pin.Ref)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Cancellation may stop the writer, but it cannot release the pins while
	// the writer is still reconciling or returning from a Plans commit.
	tx, err := initStartLandingRefTransaction(context.WithoutCancel(ctx), c, nil, verify...)
	if err != nil {
		return err
	}
	defer func() { retErr = errors.Join(retErr, tx.close()) }()
	for _, pin := range verify {
		if err := initLandingRefGit(ctx, c, "symbolic-ref", "-q", pin.Ref).Run(); !initLandingRefExitOne(err) {
			return fmt.Errorf("code pin %s is not a direct ref", pin.Ref)
		}
	}
	return writePlans(initCodeRefHold{tx.in})
}

// The caller supplies a protected candidate seal and holds the checkout and
// allocation locks across admission, application and recovery. The journal is
// outside the writable checkout.
func initApplyLandingRefs(ctx context.Context, c initCheckout, journal *os.Root, operation string, seal initManagedCandidate) (initLandingRefReceipt, error) {
	req, err := initLandingRefsForCandidate(c, operation, seal)
	if err != nil {
		return initLandingRefReceipt{}, err
	}
	if receipt, err := initRecoverLandingRefs(ctx, c, journal, req); !errors.Is(err, initLandingRefsAbsent) {
		return receipt, err
	}
	if err := ctx.Err(); err != nil {
		return initLandingRefReceipt{}, err
	}
	// Once prepared, normal cancellation must not interrupt index/ref mutation.
	ctx = context.WithoutCancel(ctx)
	tx, err := initPrepareLandingRefs(ctx, c, journal, req)
	if err != nil {
		return initLandingRefReceipt{}, err
	}
	defer tx.close()
	crashPoint("landing-prepared")
	if err := tx.checkout(ctx); err != nil {
		return initLandingRefReceipt{}, err
	}
	crashPoint("landing-checkout")
	if err := tx.commit(); err != nil {
		return initLandingRefReceipt{}, err
	}
	crashPoint("landing-ref")
	return initRecoverLandingRefs(ctx, c, journal, req)
}

func initValidateLandingRefs(ctx context.Context, c initCheckout, req initLandingRefsRequest) error {
	if c.Root == "" || c.Root != c.Worktree || !initLandingRefID.MatchString(req.Operation) || !initInstallationID.MatchString(req.SealID) ||
		!initCommitID.MatchString(req.Base) || !initCommitID.MatchString(req.Candidate) || req.Base == req.Candidate || len(req.Base) != len(req.Candidate) {
		return errors.New("landing requires a protected checkout, a seal, an operation ID and exact base and candidate commits")
	}
	if actual, err := initIdentity(c.Worktree); err != nil || actual != c {
		return errors.New("protected landing checkout identity changed")
	}
	if !strings.HasPrefix(req.IntegrationRef, "refs/heads/") || initLandingRefGit(ctx, c, "check-ref-format", req.IntegrationRef).Run() != nil {
		return fmt.Errorf("landing requires a full local branch: %q", req.IntegrationRef)
	}
	width, err := initCodeRefWidth(ctx, c)
	if err != nil || len(req.Base) != width {
		return errors.New("landing commit IDs must use the repository's full object format")
	}
	for _, sha := range []string{req.Base, req.Candidate} {
		kind, err := initLandingRefRead(ctx, c, "cat-file", "-t", sha)
		if err != nil || kind != "commit\n" {
			return fmt.Errorf("landing requires a direct commit: %s", sha)
		}
	}
	if err := initLandingRefGit(ctx, c, "merge-base", "--is-ancestor", req.Base, req.Candidate).Run(); err != nil {
		return fmt.Errorf("candidate is not a fast-forward from the reviewed base: %w", err)
	}
	format, err := initLandingRefRead(ctx, c, "config", "--get", "extensions.refStorage")
	if (err != nil && !initLandingRefExitOne(err)) || (format != "" && format != "files\n") {
		return errors.New("landing receipts require Git files ref storage")
	}
	return nil
}

type initLandingRefTransaction struct {
	intent initLandingRefsIntent
	cmd    *exec.Cmd
	in     *os.File
	out    *bufio.Reader
	stderr bytes.Buffer
}

type initLandingRefUpdate struct {
	Ref, Before, After, Message string
	Hold                        initCodeRefHold
}

func initPrepareLandingRefs(ctx context.Context, c initCheckout, journal *os.Root, req initLandingRefsRequest) (*initLandingRefTransaction, error) {
	if err := initValidateLandingRefs(ctx, c, req); err != nil {
		return nil, err
	}
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return nil, err
	}
	intent := initLandingRefsIntent{Checkout: c, Request: req, Token: hex.EncodeToString(token[:])}
	update := &initLandingRefUpdate{Ref: req.IntegrationRef, Before: req.Base, After: req.Candidate, Message: intent.message()}
	tx, err := initStartLandingRefTransaction(ctx, c, update, initCodeRefPin{req.retainedRef(), req.Candidate})
	if err != nil {
		return nil, err
	}
	tx.intent = intent
	if err := tx.recordIntent(ctx, journal); err != nil {
		return nil, errors.Join(err, tx.close())
	}
	return tx, nil
}

func (pin initCodeRefPin) validWire() bool {
	return strings.HasPrefix(pin.Ref, "refs/") && !strings.ContainsAny(pin.Ref, " \t\r\n\x00") && initCommitID.MatchString(pin.SHA)
}

func initStartLandingRefTransaction(ctx context.Context, c initCheckout, update *initLandingRefUpdate, verify ...initCodeRefPin) (*initLandingRefTransaction, error) {
	args := []string{"update-ref", "--no-deref", "--stdin"}
	var request strings.Builder
	request.WriteString("start\n")
	if update != nil {
		if !(initCodeRefPin{update.Ref, update.Before}).validWire() || !initCommitID.MatchString(update.After) {
			return nil, errors.New("malformed protected ref update")
		}
		args = append(args, "--create-reflog", "-m", update.Message)
		fmt.Fprintf(&request, "update %s %s %s\n", update.Ref, update.After, update.Before)
	}
	for _, pin := range verify {
		if !pin.validWire() {
			return nil, errors.New("malformed protected ref verification")
		}
		fmt.Fprintf(&request, "verify %s %s\n", pin.Ref, pin.SHA)
	}
	request.WriteString("prepare\n")
	tx := &initLandingRefTransaction{}
	tx.cmd = initLandingRefGit(ctx, c, args...)
	if update != nil {
		update.Hold.inherit(tx.cmd)
	}
	tx.cmd.Stderr = &tx.stderr
	read, in, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer read.Close()
	tx.cmd.Stdin = read
	tx.in = in
	out, err := tx.cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	tx.out = bufio.NewReader(out)
	if err := tx.cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return nil, err
	}
	if _, err := io.WriteString(tx.in, request.String()); err != nil {
		return nil, errors.Join(err, tx.close())
	}
	for _, ack := range []string{"start: ok", "prepare: ok"} {
		if err := tx.expect(ack); err != nil {
			return nil, errors.Join(err, tx.close())
		}
	}
	return tx, nil
}

func (tx *initLandingRefTransaction) expect(want string) error {
	got, err := tx.out.ReadString('\n')
	if got != want+"\n" || err != nil {
		return fmt.Errorf("Git ref transaction expected %q, received %q: %v", want, got, err)
	}
	return nil
}

func initCheckLandingCheckoutBranch(ctx context.Context, c initCheckout, ref string) error {
	head, err := initLandingRefRead(ctx, c, "symbolic-ref", "-q", "HEAD")
	if err != nil || head != ref+"\n" {
		return errors.New("landing requires the checked-out integration branch")
	}
	if err := initLandingRefGit(ctx, c, "symbolic-ref", "-q", ref).Run(); !initLandingRefExitOne(err) {
		return fmt.Errorf("landing requires a direct branch: %s", ref)
	}
	return nil
}

func (tx *initLandingRefTransaction) recordIntent(ctx context.Context, journal *os.Root) error {
	c, r := tx.intent.Checkout, tx.intent.Request
	if err := initCheckLandingCheckoutBranch(ctx, c, r.IntegrationRef); err != nil {
		return err
	}
	if ref := r.retainedRef(); !initLandingRefExitOne(initLandingRefGit(ctx, c, "symbolic-ref", "-q", ref).Run()) {
		return fmt.Errorf("landing requires a direct candidate retention ref: %s", ref)
	}
	if _, err := initLandingCheckoutEndpoint(ctx, c, r, r.Base); err != nil {
		return err
	}
	digest, observed, err := initLandingRefHistory(c, tx.intent)
	if err != nil {
		return err
	}
	if observed {
		return errors.New("landing transition token already exists")
	}
	tx.intent.ReflogBefore = digest
	return initWriteLandingRefsIntent(journal, tx.intent)
}

func (tx *initLandingRefTransaction) checkout(ctx context.Context) error {
	r := tx.intent.Request
	_, err := initLandingRefRead(ctx, tx.intent.Checkout, "read-tree", "-m", "-u", r.Base, r.Candidate)
	return err
}

func (tx *initLandingRefTransaction) commit() error {
	_, err := io.WriteString(tx.in, "commit\n")
	if err == nil {
		err = tx.expect("commit: ok")
	}
	return errors.Join(err, tx.close())
}

func (tx *initLandingRefTransaction) close() error {
	if tx.cmd == nil {
		return nil
	}
	tx.in.Close() // EOF aborts an uncommitted prepared transaction.
	err := tx.cmd.Wait()
	tx.cmd = nil
	if err != nil && tx.stderr.Len() != 0 {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(tx.stderr.String()))
	}
	return err
}

// Report an endpoint only when the index and worktree agree on every
// touched path. Changes outside those paths are not part of the proof.
func initLandingCheckoutEndpoint(ctx context.Context, c initCheckout, r initLandingRefsRequest, endpoints ...string) (string, error) {
	filters, err := initLandingRefRead(ctx, c, "config", "--get-regexp", `^filter\..*\.(clean|smudge|process)$`)
	if err != nil && !initLandingRefExitOne(err) {
		return "", err
	}
	if filters != "" {
		return "", errors.New("landing refuses executable checkout filters")
	}
	changes, err := initLandingRefRead(ctx, c, "diff-tree", "-r", "-z", "--no-renames", r.Base, r.Candidate)
	if err != nil {
		return "", err
	}
	paths := make(map[string]bool)
	var baseFiles, candidateFiles []initLandingEndpointFile
	entries := strings.Split(changes, "\x00")
	if len(entries)%2 != 1 || entries[len(entries)-1] != "" {
		return "", errors.New("unexpected Git tree difference")
	}
	for i := 0; i < len(entries)-1; i += 2 {
		meta := strings.Fields(entries[i])
		if len(meta) != 5 || !strings.HasPrefix(meta[0], ":") {
			return "", errors.New("unexpected Git tree difference")
		}
		if meta[0] == ":160000" || meta[1] == "160000" {
			return "", fmt.Errorf("landing scope does not authorise a gitlink change: %q", entries[i+1])
		}
		path := entries[i+1]
		baseFiles = append(baseFiles, initLandingEndpointFile{path, meta[0][1:], meta[2]})
		candidateFiles = append(candidateFiles, initLandingEndpointFile{path, meta[1], meta[3]})
		p := strings.ToLower(entries[i+1])
		paths[p] = true
		for slash := strings.LastIndexByte(p, '/'); slash >= 0; slash = strings.LastIndexByte(p, '/') {
			p = p[:slash]
			if _, seen := paths[p]; seen {
				break
			}
			paths[p] = false
		}
	}
	overlaps := func(p string) bool {
		p = strings.ToLower(strings.TrimSuffix(p, "/"))
		if _, ok := paths[p]; ok {
			return true
		}
		for slash := strings.LastIndexByte(p, '/'); slash >= 0; slash = strings.LastIndexByte(p, '/') {
			p = p[:slash]
			if paths[p] {
				return true
			}
		}
		return false
	}
	status, err := initLandingRefRead(ctx, c, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal", "--ignored=matching", "--ignore-submodules=none")
	if err != nil {
		return "", err
	}
	for item := range strings.SplitSeq(status, "\x00") {
		if len(item) >= 4 && (item[0] == '?' || item[0] == '!') && overlaps(item[3:]) {
			return "", fmt.Errorf("landing would overwrite local path %q", item[3:])
		}
	}
	index, err := initLandingRefRead(ctx, c, "ls-files", "-v", "-z")
	if err != nil {
		return "", err
	}
	for item := range strings.SplitSeq(index, "\x00") {
		if len(item) >= 3 && (item[0] == 'S' || (item[0] >= 'a' && item[0] <= 'z')) && overlaps(item[2:]) {
			return "", fmt.Errorf("landing refuses hidden index path %q", item[2:])
		}
	}
	var conflict string
	for _, endpoint := range endpoints {
		staged, err := initLandingRefRead(ctx, c, "diff", "--cached", "--name-only", "-z", "--no-ext-diff", "--no-renames", "--ignore-submodules=none", endpoint, "--")
		if err != nil {
			return "", err
		}
		conflict = ""
		for path := range strings.SplitSeq(staged, "\x00") {
			if overlaps(path) {
				conflict = path
				break
			}
		}
		if conflict == "" {
			files := baseFiles
			if endpoint == r.Candidate {
				files = candidateFiles
			}
			for _, file := range files {
				if err := initCheckLandingFile(c.Root, file, files); err != nil {
					return "", err
				}
			}
			return endpoint, nil
		}
	}
	return "", fmt.Errorf("landing would overwrite staged path %q", conflict)
}

type initLandingEndpointFile struct {
	path, mode, oid string
}

func initCheckLandingFile(root string, file initLandingEndpointFile, files []initLandingEndpointFile) error {
	path := filepath.Join(root, file.path)
	fi, err := os.Lstat(path)
	mismatch := func() error {
		return fmt.Errorf("landing would overwrite a path without exact worktree bytes at %q", file.path)
	}
	if file.mode == "000000" {
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
			return nil
		}
		if err == nil && fi.IsDir() {
			for _, other := range files {
				if other.mode != "000000" && strings.HasPrefix(other.path, file.path+"/") {
					return nil
				}
			}
		}
		return mismatch()
	}
	if err != nil {
		return mismatch()
	}
	// Hash the physical bytes: Git status can hide changes normalised by
	// clean attributes, such as a line ending edit.
	sum := sha256.New()
	if len(file.oid) == 40 {
		sum = sha1.New()
	}
	if file.mode == "120000" && fi.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(path)
		if err != nil {
			return err
		}
		fmt.Fprintf(sum, "blob %d\x00%s", len(target), target)
	} else if fi.Mode().IsRegular() && (file.mode == "100644" || file.mode == "100755") &&
		(fi.Mode().Perm()&0100 != 0) == (file.mode == "100755") {
		f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if err != nil {
			return err
		}
		defer f.Close()
		if opened, err := f.Stat(); err != nil || !os.SameFile(fi, opened) {
			return mismatch()
		}
		fmt.Fprintf(sum, "blob %d\x00", fi.Size())
		if n, err := io.Copy(sum, f); err != nil || n != fi.Size() {
			return mismatch()
		}
	} else {
		return mismatch()
	}
	if hex.EncodeToString(sum.Sum(nil)) != file.oid {
		return mismatch()
	}
	return nil
}

func (intent initLandingRefsIntent) message() string {
	return "jstack ref landing [" + intent.Token + "]"
}

func initWriteLandingRefsIntent(journal *os.Root, intent initLandingRefsIntent) error {
	name := ".ref-intent-" + intent.Token
	f, err := journal.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer journal.Remove(name)
	if err := errors.Join(json.NewEncoder(f).Encode(intent), f.Sync(), f.Close()); err != nil {
		return err
	}
	if err := journal.Link(name, initLandingRefsPending); err != nil {
		return err
	}
	return initSyncLandingRefsJournal(journal)
}

func initSyncLandingRefsJournal(journal *os.Root) error {
	dir, err := journal.Open(".")
	if err != nil {
		return err
	}
	return errors.Join(dir.Sync(), dir.Close())
}

// Recovery never moves refs. It may undo a proven pre-ref checkout and retains
// the typed result for retries independently of any plans publication.
func initRecoverLandingRefs(ctx context.Context, c initCheckout, journal *os.Root, r initLandingRefsRequest) (initLandingRefReceipt, error) {
	return initRecoverLandingRefsThen(ctx, c, journal, r, nil)
}

// Recovery, with then run once a pending landing is proven applied and its ref synced, before its receipt exists:
// so whatever then records is durable whenever the receipt is. A stop inside then leaves the intent pending, and the
// next recovery runs it again.
func initRecoverLandingRefsThen(ctx context.Context, c initCheckout, journal *os.Root, r initLandingRefsRequest, then func() error) (initLandingRefReceipt, error) {
	var zero initLandingRefReceipt
	if !initLandingRefID.MatchString(r.Operation) {
		return zero, errors.New("invalid landing operation ID")
	}
	applied := "ref-receipt-" + r.Operation + ".json"
	aborted := "ref-abort-" + r.Operation + ".json"
	name, state := applied, initLandingRefApplied
	data, err := initReadSmall(journal, name)
	if errors.Is(err, os.ErrNotExist) {
		name, state = aborted, initLandingRefAborted
		data, err = initReadSmall(journal, name)
	}
	pending := errors.Is(err, os.ErrNotExist)
	if pending {
		data, err = initReadSmall(journal, initLandingRefsPending)
	}
	if pending && errors.Is(err, os.ErrNotExist) {
		return zero, initLandingRefsAbsent
	}
	if err != nil {
		return zero, err
	}
	var intent initLandingRefsIntent
	if err := json.Unmarshal(data, &intent); err != nil || intent.Checkout != c || !initLandingRefID.MatchString(intent.Token) || len(intent.ReflogBefore) != sha256.Size*2 {
		return zero, errors.New("invalid protected landing intent")
	}
	if intent.Request != r {
		return zero, errors.New("landing intent is for a different operation or request")
	}
	if pending {
		state, err = initReconcileLandingCheckout(ctx, c, intent)
		if err != nil {
			return zero, fmt.Errorf("landing unconfirmed; intent retained: %w", err)
		}
		if state == initLandingRefApplied {
			name = applied
			if err := initSyncLandingRef(c, r.IntegrationRef); err != nil {
				return zero, err
			}
			if then != nil {
				if err := then(); err != nil {
					return zero, err
				}
			}
		} else {
			name = aborted
		}
		if err := journal.Rename(initLandingRefsPending, name); err != nil {
			return zero, err
		}
	}
	if err := initSyncLandingRefsJournal(journal); err != nil {
		return zero, err
	}
	receipt := initLandingRefReceipt{Operation: r.Operation, SealID: r.SealID, Ref: r.IntegrationRef, Before: r.Base, State: state}
	if state == initLandingRefApplied {
		receipt.SHA = r.Candidate
	}
	return receipt, nil
}

// The ref sync the Plans writer's commit effect and the event log's drain run. A test replaces it to see when it runs
// against the events it guards.
var syncLandingRef = initSyncLandingRef

// Syncs a moved ref as "What durable means" sets out, before its receipt: the ref's file, its reflog, and the folders
// that hold them. Git's own syncs cover the objects and the ref; the reflog and the folders are jstack's to sync. A
// ref Git keeps packed has no loose file to sync.
func initSyncLandingRef(c initCheckout, ref string) error {
	for _, file := range []string{filepath.Join(c.Common, ref), filepath.Join(c.Common, "logs", ref)} {
		f, err := os.Open(file)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		err = errors.Join(fullSync(f), f.Close())
		for dir := filepath.Dir(file); err == nil && dir != c.Common && strings.HasPrefix(dir, c.Common); dir = filepath.Dir(dir) {
			err = syncDir(dir)
		}
		if err != nil {
			return err
		}
	}
	return syncDir(c.Common)
}

func initReconcileLandingCheckout(ctx context.Context, c initCheckout, intent initLandingRefsIntent) (initLandingRefState, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	ctx = context.WithoutCancel(ctx)
	r := intent.Request
	if actual, err := initIdentity(c.Worktree); err != nil || actual != c {
		return "", errors.New("protected landing checkout identity changed")
	}
	tip, err := initLandingRefRead(ctx, c, "rev-parse", "--verify", r.IntegrationRef)
	if err != nil {
		return "", err
	}
	tip = strings.TrimSpace(tip)
	if tip != r.Base && tip != r.Candidate {
		return "", errors.New("integration branch is at neither landing endpoint")
	}
	// A verify-only transaction keeps the destination stable during inspection
	// and any reverse checkout, without creating a ref or reflog transition.
	tx, err := initStartLandingRefTransaction(ctx, c, nil, initCodeRefPin{r.IntegrationRef, tip})
	if err != nil {
		return "", err
	}
	defer tx.close()
	if err := initCheckLandingCheckoutBranch(ctx, c, r.IntegrationRef); err != nil {
		return "", err
	}
	digest, observed, err := initLandingRefHistory(c, intent)
	if err != nil {
		return "", err
	}
	if digest != intent.ReflogBefore || observed != (tip == r.Candidate) {
		return "", errors.New("ref and protected reflog do not corroborate the landing intent")
	}
	if observed {
		if _, err := initLandingCheckoutEndpoint(ctx, c, r, r.Candidate); err != nil {
			return "", err
		}
		return initLandingRefApplied, nil
	}
	endpoint, err := initLandingCheckoutEndpoint(ctx, c, r, r.Base, r.Candidate)
	if err != nil {
		return "", err
	}
	if endpoint == r.Candidate {
		// Two-tree checkout restores only the delta; never reset the whole checkout.
		if _, err := initLandingRefRead(ctx, c, "read-tree", "-m", "-u", r.Candidate, r.Base); err != nil {
			return "", err
		}
		if _, err := initLandingCheckoutEndpoint(ctx, c, r, r.Base); err != nil {
			return "", err
		}
	}
	return initLandingRefAborted, nil
}

func initLandingRefHistory(c initCheckout, intent initLandingRefsIntent) (string, bool, error) {
	r := intent.Request
	digest := sha256.New()
	git, err := initBoundGit(c)
	if err != nil {
		return "", false, err
	}
	defer git.Close()
	f, err := git.OpenFile("logs/"+r.IntegrationRef, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return hex.EncodeToString(digest.Sum(nil)), false, nil
	}
	if err != nil {
		return "", false, err
	}
	defer f.Close()
	if fi, err := f.Stat(); err != nil || !fi.Mode().IsRegular() {
		return "", false, errors.New("branch reflog is not a regular file")
	}
	reader := bufio.NewReaderSize(f, 64<<10)
	message := []byte(intent.message() + "\n")
	seen := false
	for {
		line, err := reader.ReadSlice('\n')
		if err == io.EOF && len(line) == 0 {
			break
		}
		if err != nil || seen {
			return "", false, errors.New("branch reflog is incomplete or advanced after the landing")
		}
		old, rest, _ := bytes.Cut(line, []byte{' '})
		next, rest, _ := bytes.Cut(rest, []byte{' '})
		_, note, ok := bytes.Cut(rest, []byte{'\t'})
		if ok && bytes.Equal(note, message) {
			if string(old) != r.Base || string(next) != r.Candidate {
				return "", false, errors.New("branch reflog transition does not match the reviewed commits")
			}
			seen = true
		} else {
			digest.Write(line)
		}
	}
	return hex.EncodeToString(digest.Sum(nil)), seen, nil
}
