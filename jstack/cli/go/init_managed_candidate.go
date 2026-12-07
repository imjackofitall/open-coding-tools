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
	"slices"
	"strings"
)

// The installed authority boundary supplies these fields together after verifying both owner signatures.
type initManagedAuthorityID struct {
	Code              string `json:"code"`
	Plans             string `json:"plans"`
	Project           string `json:"project"`
	IntegrationRef    string `json:"integrationRef"`
	Revision          string `json:"revision"`
	Requirement       string `json:"requirement"`
	RequirementDigest string `json:"requirementDigest"`
	GrantDigest       string `json:"grantDigest"`
	CheckRevision     string `json:"checkRevision"`
}

type initManagedAuthority struct {
	initManagedAuthorityID
	Paths []string `json:"paths"`
}

func (authority initManagedAuthority) same(other initManagedAuthority) bool {
	return authority.initManagedAuthorityID == other.initManagedAuthorityID && slices.Equal(authority.Paths, other.Paths)
}

type initManagedHandIn struct {
	Authority initManagedAuthority
	Lease     initLease
	Actors    []initManagedActor
	Base      string
	BriefSHA  string
	CheckSHA  string
	Current   func(context.Context) (initManagedAuthority, error)
}

type initManagedCandidate struct {
	ID           string               `json:"id"`
	Authority    initManagedAuthority `json:"authority"`
	Checkout     initCheckout         `json:"checkout"`
	Allocation   initLease            `json:"allocation"`
	Holders      []string             `json:"holderHistory"`
	Actors       []initManagedActor   `json:"actors"`
	Session      string               `json:"cookSession"`
	AssignedHead string               `json:"assignedHead"`
	BriefSHA     string               `json:"briefSHA256"`
	CheckSHA     string               `json:"cookCheckSHA256"`
	Request      initLandingRequest   `json:"reviewRequest"`
	DiffSHA      string               `json:"diffSHA256"`
}

func (candidate initManagedCandidate) key() string {
	candidate.ID, candidate.DiffSHA = "", ""
	encoded, _ := json.Marshal(candidate)
	return fmt.Sprintf("%x", sha256.Sum256(encoded))
}

func initManagedCandidateRoot(host initHost, scope initManagedAuthority) (string, error) {
	if err := host.local(host.Grants, true); err != nil {
		return "", err
	}
	for _, root := range []string{scope.Code, scope.Plans} {
		if host.Grants == root || strings.HasPrefix(host.Grants, root+string(filepath.Separator)) {
			return "", errors.New("candidate evidence must be outside code and private plans checkouts")
		}
	}
	path := filepath.Join(host.Grants, "candidates")
	if err := os.Mkdir(path, 0700); err == nil {
		parent, err := os.Open(host.Grants)
		if err != nil {
			return "", err
		}
		if err := errors.Join(parent.Sync(), parent.Close()); err != nil {
			return "", err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return "", err
	}
	fi, err := os.Lstat(path)
	if err != nil || !fi.IsDir() || !initChipolataPrivate(fi, host.Owner) {
		return "", errors.New("candidate evidence directory must be private")
	}
	return path, nil
}

const initManagedDiffLimit = 16 << 20

func initManagedReadCandidate(path string, owner uint32) (initManagedCandidate, []byte, error) {
	var candidate initManagedCandidate
	fi, err := os.Lstat(path)
	if err != nil {
		return candidate, nil, err
	}
	if !fi.IsDir() || !initChipolataPrivate(fi, owner) {
		return candidate, nil, errors.New("candidate record must be a private directory")
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return candidate, nil, err
	}
	defer root.Close()
	read := func(name string, limit int) ([]byte, error) {
		f, err := initChipolataEvidenceFile(root, name, owner)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		data, err := io.ReadAll(io.LimitReader(f, int64(limit)+1))
		if len(data) > limit {
			return nil, fmt.Errorf("candidate %s exceeds its size limit", name)
		}
		return data, err
	}
	data, err := read("candidate.json", 256<<10)
	if err != nil {
		return candidate, nil, fmt.Errorf("read sealed candidate metadata: %v", err)
	}
	if err := initChipolataJSON(data, &candidate); err != nil {
		return candidate, nil, err
	}
	if candidate.ID != filepath.Base(path) || candidate.ID != candidate.key() || candidate.Request.Nonce != "" {
		return candidate, nil, errors.New("candidate seal identity mismatch")
	}
	diff, err := read("diff.patch", initManagedDiffLimit)
	if err != nil || candidate.DiffSHA != fmt.Sprintf("%x", sha256.Sum256(diff)) {
		return candidate, nil, errors.New("retained candidate diff does not match its seal")
	}
	return candidate, diff, nil
}

func initManagedSaveCandidate(root string, candidate initManagedCandidate, diff []byte) error {
	staged, err := os.MkdirTemp(root, ".candidate-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staged)
	metadata, err := json.Marshal(candidate)
	if err != nil {
		return err
	}
	for _, item := range []struct {
		name string
		data []byte
	}{{"candidate.json", metadata}, {"diff.patch", diff}} {
		if err := initManagedWriteEvidence(staged, item.name, item.data); err != nil {
			return err
		}
	}
	return initManagedPublishDir(staged, filepath.Join(root, candidate.ID))
}

func initManagedWriteEvidence(dir, name string, data []byte) error {
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(data)
	return errors.Join(writeErr, f.Sync(), f.Close())
}

func initManagedPublishDir(staged, destination string) error {
	stageDir, err := os.Open(staged)
	if err != nil {
		return err
	}
	if err := errors.Join(stageDir.Sync(), stageDir.Close()); err != nil {
		return err
	}
	parent, err := os.Open(filepath.Dir(destination))
	if err != nil {
		return err
	}
	defer parent.Close()
	if err := os.Rename(staged, destination); err != nil {
		return err
	}
	return parent.Sync()
}

func initManagedRetainCommit(ctx context.Context, c initCheckout, ref, head string) error {
	current, err := initLandingGit(ctx, c.Root, "show-ref", "--verify", "--hash", "--", ref).Output()
	if err == nil && string(current) == head+"\n" {
		return nil
	}
	if err == nil {
		return errors.New("candidate retention ref names a different commit")
	}
	cmd := initLandingGit(ctx, c.Root, "-c", "core.fsync=objects,reference", "-c", "core.fsyncMethod=fsync", "update-ref", "--no-deref", ref, head, strings.Repeat("0", len(head)))
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("retain exact candidate commit: %w", err)
	}
	return nil
}

func (assigned initManagedHandIn) validate(ctx context.Context, c initCheckout, runtime string, lease initLease, input initChipolataRequest) error {
	a := assigned.Authority
	if assigned.Current == nil || assigned.Lease != lease || lease.Card != input.Card || lease.Holder != input.Holder ||
		lease.AllocationID != input.AllocationID || lease.Slice != input.Slice || !initCommitID.MatchString(input.Head) ||
		assigned.BriefSHA != fmt.Sprintf("%x", sha256.Sum256([]byte(input.Brief))) || assigned.CheckSHA != initChipolataCheckHash(runtime, input.Check) ||
		a.Code != c.Root || !initInstallationID.MatchString(a.GrantDigest) || !initInstallationID.MatchString(a.RequirementDigest) ||
		!initCommitID.MatchString(a.Revision) || len(a.Paths) == 0 || !initManagedActorsCover(assigned.Actors, []string{lease.Holder}) {
		return errors.New("hand-in does not match the authenticated managed allocation")
	}
	current, err := assigned.Current(ctx)
	if err != nil || !a.same(current) {
		return errors.New("current owner grant or pinned outcome differs from the admitted hand-in")
	}
	return nil
}

func initSealManagedCandidate(ctx context.Context, c initCheckout, host initHost, assigned initManagedHandIn, runtime string, lease initLease,
	input initChipolataRequest, handIn initChipolataCompletion, history []string,
) (initManagedCandidate, error) {
	var empty initManagedCandidate
	a := assigned.Authority
	if !initAllocationID.MatchString(handIn.SessionID) || !slices.Contains(history, lease.Holder) || !initManagedActorsCover(assigned.Actors, history) {
		return empty, errors.New("hand-in does not match the current holder history")
	}
	if err := assigned.validate(ctx, c, runtime, lease, input); err != nil {
		return empty, err
	}
	if initLandingGit(ctx, c.Root, "merge-base", "--is-ancestor", input.Head, handIn.Commit).Run() != nil {
		return empty, errors.New("candidate does not descend from the assigned station head")
	}
	req, err := initResolveLandingRequest(ctx, c.Root, a.IntegrationRef, a.Project, assigned.Base, handIn.Commit, a.CheckRevision, lease.AllocationID)
	if err != nil {
		return empty, err
	}
	checkout := c
	checkout.Worktree = c.Root
	candidate := initManagedCandidate{Authority: a, Checkout: checkout, Allocation: lease, Holders: history, Actors: assigned.Actors, Session: handIn.SessionID,
		AssignedHead: input.Head, BriefSHA: assigned.BriefSHA, CheckSHA: assigned.CheckSHA, Request: req}
	candidate.ID = candidate.key()
	root, err := initManagedCandidateRoot(host, a)
	if err != nil {
		return empty, err
	}
	ref := "refs/jstack/candidates/" + candidate.ID
	if saved, _, err := initManagedReadCandidate(filepath.Join(root, candidate.ID), host.Owner); err == nil {
		// Do not silently recreate evidence objects after a seal exists.
		out, err := initLandingGit(ctx, c.Root, "show-ref", "--verify", "--hash", "--", ref).Output()
		if err != nil || string(out) != req.Head+"\n" || saved.Request.Head != req.Head || saved.Request.Policy != req.Policy {
			return empty, errors.New("saved candidate retention or policy does not match the seal")
		}
		return saved, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return empty, err
	}
	var diff bytes.Buffer
	cmd := initLandingGit(ctx, c.Root, "diff", "--no-ext-diff", "--no-textconv", "--binary", "--full-index", req.Base, req.Head, "--")
	cmd.Stdout = &initPatchSink{w: &diff, left: initManagedDiffLimit}
	if err := cmd.Run(); err != nil {
		return empty, fmt.Errorf("retain exact candidate diff: %w", err)
	}
	candidate.DiffSHA = fmt.Sprintf("%x", sha256.Sum256(diff.Bytes()))
	if err := initManagedRetainCommit(ctx, c, ref, req.Head); err != nil {
		return empty, err
	}
	if err := initManagedSaveCandidate(root, candidate, diff.Bytes()); err != nil {
		return empty, err
	}
	return candidate, nil
}
