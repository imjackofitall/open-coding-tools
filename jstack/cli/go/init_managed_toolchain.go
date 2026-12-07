package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type initManagedToolchainApproval struct {
	Installation string               `json:"installation"`
	Project      string               `json:"project"`
	GrantDigest  string               `json:"grantDigest"`
	Protocol     string               `json:"protocol"`
	Toolchain    initLandingToolchain `json:"toolchain"`
}

type initSignedManagedToolchain struct {
	Approval  initManagedToolchainApproval `json:"approval"`
	Signature []byte                       `json:"signature"`
}

func initManagedToolchainPayload(approval initManagedToolchainApproval) []byte {
	body, _ := json.Marshal(approval)
	return append([]byte("jstack-managed-toolchain-v1\x00"), body...)
}

func initManagedToolchainName(installation, project string) string {
	return fmt.Sprintf("%x.json", sha256.Sum256([]byte(installation+"\x00"+project)))
}

// The caller holds the checkout lock and supplies current signed action
// admission. This proves which pins the installed owner approves, not that
// the image is available or that its guest has run a check.
func initReadManagedLandingToolchain(c initCheckout, host initHost, authority initManagedAuthority) (initLandingToolchain, error) {
	var empty initLandingToolchain
	if c.Root == "" || c.Worktree != c.Root || authority.Code != c.Root ||
		!initLandingProject.MatchString(authority.Project) || !initInstallationID.MatchString(authority.GrantDigest) {
		return empty, errors.New("toolchain approval requires a current registered checkout and project grant")
	}
	if err := host.local(host.Grants, true); err != nil {
		return empty, err
	}
	for _, root := range []string{c.Root, c.Common, authority.Plans} {
		if host.Grants == root || strings.HasPrefix(host.Grants, root+string(filepath.Separator)) {
			return empty, errors.New("toolchain approvals must be retained outside code, Git metadata and plans")
		}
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
		return empty, fmt.Errorf("read current installed checkout approval: %w", err)
	}
	owner, err := initVerifyGrant(c, installed, host.Owner, program)
	if err != nil {
		return empty, err
	}

	// One owner-controlled current slot. Replacing or removing that file
	// invalidates old pins; neither an image name nor a digest selects a file.
	path := filepath.Join(host.Grants, "landing-toolchains")
	if err := host.local(path, true); err != nil {
		return empty, fmt.Errorf("no current owner-approved landing toolchain: %w", err)
	}
	fi, err := os.Lstat(path)
	if err != nil || !initChipolataPrivate(fi, host.Owner) {
		return empty, errors.New("landing toolchain directory must be private host state")
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return empty, err
	}
	defer root.Close()
	f, err := initChipolataEvidenceFile(root, initManagedToolchainName(installed.Grant.Installation, authority.Project), host.Owner)
	if err != nil {
		return empty, fmt.Errorf("no current owner-approved landing toolchain: %w", err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, (16<<10)+1))
	var signed initSignedManagedToolchain
	if err != nil || len(data) > 16<<10 || initChipolataJSON(data, &signed) != nil {
		return empty, errors.New("invalid signed landing toolchain record")
	}
	approval := signed.Approval
	if approval.Installation != installed.Grant.Installation || approval.Project != authority.Project || approval.GrantDigest != authority.GrantDigest ||
		approval.Protocol+"\n" != initLandingReady || !approval.Toolchain.approvedPins() {
		return empty, errors.New("landing toolchain does not match this installation, current project grant and v6 protocol")
	}
	if !ed25519.Verify(owner, initManagedToolchainPayload(approval), signed.Signature) {
		return empty, errors.New("landing toolchain was not signed by the current installed owner")
	}
	tart := initLandingTart(host)
	if err := host.local(tart, false); err != nil {
		return empty, fmt.Errorf("install the owner-approved Tart build: %w", err)
	}
	if actual, err := initProgramID(tart); err != nil || actual != approval.Toolchain.Tart {
		return empty, errors.New("installed Tart changed; obtain approval for its exact build")
	}
	return approval.Toolchain, nil
}
