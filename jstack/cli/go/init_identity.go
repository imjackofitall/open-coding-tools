package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

type initCheckout struct {
	Root, Common, Worktree string
	Device, Inode           uint64
}

var initStationName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)

// The common directory identifies the approved checkout. A station may share it
// only if its local Git marker and the main checkout's registration agree.
func initIdentity(dir string) (initCheckout, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return initCheckout{}, err
	}
	dir, err = filepath.EvalSymlinks(dir)
	if err != nil {
		return initCheckout{}, err
	}

	// Stop at the first marker even if Git would skip an invalid one and
	// discover a parent repository. A nested checkout never inherits approval.
	worktree := dir
	for {
		marker := filepath.Join(worktree, ".git")
		info, err := os.Lstat(marker)
		if err == nil {
			return initIdentityAt(dir, worktree, marker, info)
		}
		if !errors.Is(err, os.ErrNotExist) {
			return initCheckout{}, err
		}
		parent := filepath.Dir(worktree)
		if parent == worktree {
			return initCheckout{}, fmt.Errorf("%s is not in a Git worktree", dir)
		}
		worktree = parent
	}
}

func initIdentityAt(dir, worktree, marker string, info os.FileInfo) (initCheckout, error) {
	root, admin := worktree, marker
	switch {
	case info.IsDir():
	case info.Mode().IsRegular():
		stations := filepath.Dir(worktree)
		if filepath.Base(stations) != ".stations" || !initStationName.MatchString(filepath.Base(worktree)) {
			return initCheckout{}, fmt.Errorf("%s is not a direct station", worktree)
		}
		root = filepath.Dir(stations)
		var err error
		admin, err = initGitPointer(marker, "gitdir: ")
		if err != nil {
			return initCheckout{}, err
		}
	default:
		return initCheckout{}, fmt.Errorf("%s must be a real Git directory or station marker", marker)
	}

	common := filepath.Join(root, ".git")
	commonInfo, err := initRealGitDir(common)
	if err != nil {
		return initCheckout{}, err
	}
	if root != worktree {
		registrations := filepath.Join(common, "worktrees")
		if filepath.Dir(admin) != registrations {
			return initCheckout{}, fmt.Errorf("%s has no local Git worktree registration", worktree)
		}
		if _, err := initRealGitDir(registrations); err != nil {
			return initCheckout{}, err
		}
		if _, err := initRealGitDir(admin); err != nil {
			return initCheckout{}, err
		}
		backlink, err := initGitPointer(filepath.Join(admin, "gitdir"), "")
		if err != nil {
			return initCheckout{}, err
		}
		if backlink != marker {
			return initCheckout{}, fmt.Errorf("%s does not match its registered Git worktree", worktree)
		}
		if err := initCheckGit(root, root, common, common); err != nil {
			return initCheckout{}, err
		}
	}
	if err := initCheckGit(dir, worktree, admin, common); err != nil {
		return initCheckout{}, err
	}

	current, err := initRealGitDir(common)
	if err != nil {
		return initCheckout{}, err
	}
	if !os.SameFile(commonInfo, current) {
		return initCheckout{}, fmt.Errorf("%s changed while identifying the checkout", common)
	}
	// Darwin and Linux expose the device and inode in Stat_t.
	stat := current.Sys().(*syscall.Stat_t)
	return initCheckout{Root: root, Common: common, Worktree: worktree, Device: uint64(stat.Dev), Inode: uint64(stat.Ino)}, nil
}

func initRealGitDir(path string) (os.FileInfo, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%s must be a real directory", path)
	}
	return info, nil
}

func initGitPointer(path, prefix string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	// A Git pathname cannot be longer than this on Darwin or Linux.
	if !info.Mode().IsRegular() || info.Size() > 8192 {
		return "", fmt.Errorf("%s is not a Git worktree pointer", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	value, ok := strings.CutPrefix(strings.TrimRight(string(data), "\r\n"), prefix)
	if !ok || value == "" || strings.ContainsRune(value, 0) {
		return "", fmt.Errorf("%s is not a Git worktree pointer", path)
	}
	if !filepath.IsAbs(value) {
		value = filepath.Join(filepath.Dir(path), value)
	}
	return filepath.Clean(value), nil
}

func initCheckGit(dir, worktree, admin, common string) error {
	// Git's path output is newline-delimited. safe.directory treats a
	// trailing /* as a wildcard, not a literal checkout name.
	if strings.ContainsRune(worktree, '\n') || strings.ContainsRune(admin, '\n') || strings.HasSuffix(worktree, "/*") {
		return fmt.Errorf("%q cannot be identified as a Git worktree", worktree)
	}
	// Ask only for paths. rev-parse does not run repository hooks or helpers.
	// Do not inherit Git redirection, config injection, PATH or loader overrides.
	cmd := exec.Command("/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
		"rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir")
	cmd.Dir = dir
	cmd.Env = []string{"LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_TERMINAL_PROMPT=0"}
	out, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("%s is not in a Git worktree: %w", dir, err)
	}
	if string(out) != worktree+"\n"+admin+"\n"+common+"\n" {
		return fmt.Errorf("%s does not match its Git worktree metadata", dir)
	}
	return nil
}
