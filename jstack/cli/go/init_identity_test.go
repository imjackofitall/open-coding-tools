package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
)

func initIdentityTestGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("/usr/bin/git", append([]string{"-c", "core.hooksPath=/dev/null"}, args...)...)
	cmd.Dir = dir
	cmd.Env = []string{"LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null"}
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func initIdentityTestDir(t *testing.T, path string) string {
	t.Helper()
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return canonical
}

func initIdentityTestRepo(t *testing.T, path string) string {
	t.Helper()
	root := initIdentityTestDir(t, path)
	initIdentityTestGit(t, root, "init", "--template=")
	initIdentityTestGit(t, root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "Fixture")
	return root
}

func initIdentityTestGet(t *testing.T, dir string) initCheckout {
	t.Helper()
	id, err := initIdentity(dir)
	if err != nil {
		t.Fatalf("identify %s: %v", dir, err)
	}
	return id
}

func TestInitIdentityMain(t *testing.T) {
	root := initIdentityTestRepo(t, filepath.Join(t.TempDir(), "kitchen with spaces"))
	nested := initIdentityTestDir(t, filepath.Join(root, "src", "deep"))
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(nested, alias); err != nil {
		t.Fatal(err)
	}
	common := filepath.Join(root, ".git")
	info, err := os.Stat(common)
	if err != nil {
		t.Fatal(err)
	}
	stat := info.Sys().(*syscall.Stat_t)
	want := initCheckout{Root: root, Common: common, Worktree: root, Device: uint64(stat.Dev), Inode: uint64(stat.Ino)}
	if got := initIdentityTestGet(t, alias); got != want {
		t.Fatalf("identity = %+v, want %+v", got, want)
	}
}

func TestInitIdentityStation(t *testing.T) {
	root := initIdentityTestRepo(t, filepath.Join(t.TempDir(), "kitchen"))
	station := filepath.Join(initIdentityTestDir(t, filepath.Join(root, ".stations")), "Slice-1")
	initIdentityTestGit(t, root, "worktree", "add", "-b", "slice/Slice-1", station)
	want := initIdentityTestGet(t, root)
	want.Worktree = station
	if got := initIdentityTestGet(t, initIdentityTestDir(t, filepath.Join(station, "src"))); got != want {
		t.Fatalf("station identity = %+v, want %+v", got, want)
	}

	// A copied marker is not a registration, even in a direct station path.
	copied := initIdentityTestDir(t, filepath.Join(root, ".stations", "Slice-2"))
	marker, err := os.ReadFile(filepath.Join(station, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(copied, ".git"), marker, 0600); err != nil {
		t.Fatal(err)
	}
	if id, err := initIdentity(copied); err == nil || id != (initCheckout{}) {
		t.Fatalf("copied registration: identity = %+v, err = %v", id, err)
	}
}

func TestInitIdentityDistinctRepos(t *testing.T) {
	base := t.TempDir()
	root := initIdentityTestRepo(t, filepath.Join(base, "one", "kitchen"))
	nested := initIdentityTestRepo(t, filepath.Join(root, "nested"))
	cloneParent := initIdentityTestDir(t, filepath.Join(base, "two"))
	initIdentityTestGit(t, cloneParent, "clone", "--local", root, "kitchen")
	main := initIdentityTestGet(t, root)
	for _, other := range []string{nested, filepath.Join(cloneParent, "kitchen")} {
		id := initIdentityTestGet(t, other)
		if id.Root != other || id.Common != filepath.Join(other, ".git") || id.Worktree != other ||
			(id.Device == main.Device && id.Inode == main.Inode) {
			t.Errorf("%s shares or misidentifies the original checkout: main = %+v, other = %+v", other, main, id)
		}
	}

	if err := os.Rename(main.Common, filepath.Join(base, "old-git")); err != nil {
		t.Fatal(err)
	}
	initIdentityTestGit(t, root, "init", "--template=")
	replacement := initIdentityTestGet(t, root)
	if replacement.Common != main.Common || (replacement.Device == main.Device && replacement.Inode == main.Inode) {
		t.Fatalf("replacement at same path reused identity: original = %+v, replacement = %+v", main, replacement)
	}
}

func TestInitIdentityRefusesNonStations(t *testing.T) {
	base := initIdentityTestDir(t, t.TempDir())
	root := initIdentityTestRepo(t, filepath.Join(base, "kitchen"))
	outside := filepath.Join(base, "linked")
	initIdentityTestGit(t, root, "worktree", "add", "--detach", outside)
	deep := filepath.Join(initIdentityTestDir(t, filepath.Join(root, ".stations", "deep")), "nested")
	initIdentityTestGit(t, root, "worktree", "add", "--detach", deep)
	bare := filepath.Join(root, "bare.git")
	initIdentityTestGit(t, root, "clone", "--bare", root, bare)
	wrong := initIdentityTestDir(t, filepath.Join(root, "wrong"))
	if err := os.Symlink(filepath.Join(root, ".git"), filepath.Join(wrong, ".git")); err != nil {
		t.Fatal(err)
	}
	broken := initIdentityTestDir(t, filepath.Join(root, "broken"))
	if err := os.WriteFile(filepath.Join(broken, ".git"), []byte("not a Git marker\n"), 0600); err != nil {
		t.Fatal(err)
	}
	configOnly := initIdentityTestDir(t, filepath.Join(base, "config-only"))
	if err := os.WriteFile(filepath.Join(configOnly, "kitchen.config"), []byte("name = \"Kitchen\"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{outside, deep, bare, wrong, broken, configOnly} {
		t.Run(filepath.Base(path), func(t *testing.T) {
			if id, err := initIdentity(path); err == nil || id != (initCheckout{}) {
				t.Fatalf("identity = %+v, err = %v, want clean refusal", id, err)
			}
		})
	}
}

func TestInitIdentityIgnoresOverrides(t *testing.T) {
	root := initIdentityTestRepo(t, filepath.Join(t.TempDir(), "kitchen"))
	other := initIdentityTestRepo(t, filepath.Join(t.TempDir(), "other"))
	want := initIdentityTestGet(t, root)
	fakeBin := t.TempDir()
	fakeGit := filepath.Join(fakeBin, "git")
	if err := os.WriteFile(fakeGit, []byte("#!/bin/sh\n: >\"$0.ran\"\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}
	initIdentityTestGit(t, root, "config", "core.fsmonitor", fakeGit)
	t.Setenv("PATH", fakeBin)
	t.Setenv("GIT_DIR", filepath.Join(other, ".git"))
	t.Setenv("GIT_COMMON_DIR", filepath.Join(other, ".git"))
	t.Setenv("GIT_WORK_TREE", other)
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "core.bare")
	t.Setenv("GIT_CONFIG_VALUE_0", "true")
	if got := initIdentityTestGet(t, root); got != want {
		t.Fatalf("identity with inherited Git overrides = %+v, want %+v", got, want)
	}
	if _, err := os.Stat(fakeGit + ".ran"); !os.IsNotExist(err) {
		t.Fatalf("unexpected execution sentinel: %v", err)
	}
}
