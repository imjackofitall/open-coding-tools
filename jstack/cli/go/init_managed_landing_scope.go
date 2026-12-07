package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Fresh landing only. The caller holds the checkout and allocation locks,
// revalidates owner scope, the retained candidate ref and the current check and
// review, then holds those locks through ref preparation. Recovery does not
// use the old approval to initiate a new mutation.
func initValidateManagedLandingScope(ctx context.Context, c initCheckout, sealed initManagedCandidate) error {
	if c.Root == "" || c.Root != c.Worktree || sealed.Checkout != c || sealed.Authority.Code != c.Root ||
		sealed.ID != sealed.key() || sealed.Request.Nonce != "" {
		return errors.New("history scope requires the exact sealed candidate and canonical checkout")
	}
	if actual, err := initIdentity(c.Worktree); err != nil || actual != c {
		return errors.New("history scope checkout identity changed")
	}
	paths := sealed.Authority.Paths
	if len(paths) == 0 {
		return errors.New("candidate has no signed path scope")
	}
	for _, path := range paths {
		if !initLandingPath(path) {
			return fmt.Errorf("invalid literal signed path %q", path)
		}
	}
	base, head := sealed.Request.Base, sealed.Request.Head
	if !initCommitID.MatchString(base) || !initCommitID.MatchString(head) || len(base) != len(head) || base == head {
		return errors.New("history scope requires separate full base and candidate commits")
	}
	kind, err := initLandingGit(ctx, c.Root, "rev-parse", "--show-object-format", "--is-shallow-repository").Output()
	if err != nil || (string(kind) != "sha1\nfalse\n" || len(base) != 40) && (string(kind) != "sha256\nfalse\n" || len(base) != 64) {
		return errors.New("history scope requires complete Git history and exact repository-format IDs")
	}
	if _, err := os.Lstat(filepath.Join(c.Common, "info", "grafts")); !errors.Is(err, os.ErrNotExist) {
		return errors.New("history scope refuses repository grafts")
	}
	if err := initLandingGit(ctx, c.Root, "merge-base", "--is-ancestor", base, head).Run(); err != nil {
		return errors.New("candidate history must descend from its exact base")
	}

	// No pathspec truncation, combined merge diff, rename similarity or config
	// hiding gitlinks. Each merge is compared separately with every parent.
	cmd := initLandingGit(ctx, c.Root, "log", "--format=format:", "--raw", "-r", "-z", "--root", "--diff-merges=separate",
		"--no-renames", "--ignore-submodules=none", "--no-ext-diff", "--no-textconv", "--no-color",
		"--no-decorate", "--no-notes", "--no-show-signature", base+".."+head, "--")
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		out.Close()
		return err
	}
	if err := initScanManagedLandingScope(out, paths); err != nil {
		cmd.Process.Kill()
		cmd.Wait()
		return err
	}
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("cannot read complete candidate history: %w", err)
	}
	return nil
}

func initScanManagedLandingScope(diff io.Reader, paths []string) error {
	scan := bufio.NewScanner(diff)
	scan.Split(initSplitLandingNUL)
	for scan.Scan() {
		meta := strings.TrimPrefix(scan.Text(), "\n")
		if meta == "" { // Separator between commits, not a path token.
			continue
		}
		old, rest, first := strings.Cut(meta, " ")
		newMode, _, second := strings.Cut(rest, " ")
		if !first || !second || len(old) != 7 || old[0] != ':' || len(newMode) != 6 || !scan.Scan() {
			return errors.New("unexpected Git history difference record")
		}
		path := scan.Text()
		if old == ":160000" || newMode == "160000" {
			return fmt.Errorf("history scope does not authorise a gitlink change: %q", path)
		}
		if !initLandingPath(path) || !initManagedPathAllowed(path, paths) {
			return fmt.Errorf("candidate history changes path outside signed scope: %q", path)
		}
	}
	return scan.Err()
}

func initSplitLandingNUL(data []byte, atEOF bool) (int, []byte, error) {
	for i, b := range data {
		if b == 0 {
			return i + 1, data[:i], nil
		}
	}
	if atEOF && len(data) != 0 {
		return 0, nil, errors.New("unterminated Git history difference record")
	}
	return 0, nil, nil
}

func initManagedPathAllowed(path string, allowed []string) bool {
	for _, scope := range allowed {
		if path == scope || len(path) > len(scope) && path[len(scope)] == '/' && strings.HasPrefix(path, scope) {
			return true
		}
	}
	return false
}
