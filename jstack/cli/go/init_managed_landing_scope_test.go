package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagedLandingScope(t *testing.T) {
	root := initIdentityTestRepo(t, filepath.Join(t.TempDir(), "code"))
	initIdentityTestGit(t, root, "config", "user.name", "Fixture")
	initIdentityTestGit(t, root, "config", "user.email", "fixture@example.invalid")
	for k, v := range map[string]string{"diff.renames": "true", "diff.ignoreSubmodules": "all"} {
		initIdentityTestGit(t, root, "config", k, v)
	}
	c := initIdentityTestGet(t, root)
	git := func(root string, args ...string) string {
		t.Helper()
		cmd := initLandingGit(t.Context(), root, args...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	write := func(root, name, body string) {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	commit := func(root, message string) string {
		t.Helper()
		git(root, "add", "-A")
		git(root, "commit", "-qm", message)
		return git(root, "rev-parse", "HEAD")
	}
	write(root, "outside.txt", "initial\n")
	write(root, "src/file.txt", "initial\n")
	previous := commit(root, "before accepted base")
	write(root, "outside.txt", "accepted\n")
	base := commit(root, "accepted base")
	station := filepath.Join(t.TempDir(), "station")
	git(root, "worktree", "add", "--detach", station, base)
	at := func(sha string) {
		t.Helper()
		git(station, "switch", "--detach", sha)
	}
	require := func(head, refused string, paths ...string) {
		t.Helper()
		seal := initManagedCandidate{Checkout: c, Authority: initManagedAuthority{initManagedAuthorityID: initManagedAuthorityID{Code: c.Root}, Paths: paths},
			Request: initLandingRequest{initLandingBinding: initLandingBinding{Base: base, Head: head}}}
		seal.ID = seal.key()
		err := initValidateManagedLandingScope(t.Context(), c, seal)
		if refused == "" && err != nil || refused != "" && (err == nil || !strings.Contains(err.Error(), refused)) {
			t.Fatalf("validate %s for %q, expected %q; got %v", head, paths, refused, err)
		}
	}
	write(station, "src/file.txt", "begin work\n")
	allowed := commit(station, "allowed file")
	write(station, "src/name with spaces.txt", "also allowed\n")
	secondAllowed := commit(station, "allowed path with spaces")
	require(secondAllowed, "", "src")

	t.Run("reverted out-of-scope change", func(t *testing.T) {
		at(allowed)
		write(station, "outside.txt", "temporary unapproved value\n")
		wrong := commit(station, "unauthorised intermediate edit")
		git(station, "revert", "--no-edit", wrong)
		head := git(station, "rev-parse", "HEAD")
		if diff := git(station, "diff", "--name-only", base, head); diff != "src/file.txt" {
			t.Fatalf("endpoint unexpectedly exposes reverted edit: %q", diff)
		}
		require(head, `outside signed scope: "outside.txt"`, "src")
	})
	t.Run("rename across scope", func(t *testing.T) {
		at(allowed)
		git(station, "mv", "outside.txt", "src/inside.txt")
		require(commit(station, "move across allowed boundary"), `outside signed scope: "outside.txt"`, "src")
	})
	t.Run("literal bracket and segment boundary", func(t *testing.T) {
		at(base)
		write(station, "src/[actual].txt", "literal authorised name\n")
		literal := commit(station, "literal file")
		require(literal, "", "src/[actual].txt")
		write(station, "src/a.txt", "glob would grant this\n")
		require(commit(station, "not a literal match"), `outside signed scope: "src/a.txt"`, "src/[actual].txt")
		at(base)
		write(station, "src-secret/leak.txt", "prefix would grant this\n")
		require(commit(station, "not a path segment"), `outside signed scope: "src-secret/leak.txt"`, "src")
	})
	t.Run("each merge parent", func(t *testing.T) {
		at(base)
		write(station, "src/alternate.txt", "allowed on a second line of history\n")
		other := commit(station, "second parent")
		tree := git(station, "rev-parse", allowed+"^{tree}")
		merged := git(station, "commit-tree", tree, "-p", allowed, "-p", other, "-m", "merge allowed parents")
		require(merged, "", "src")
		// The endpoint and first parent changes are allowed. Only the second
		// parent edge exposes the out-of-scope change in this newly visible merge.
		wrong := git(station, "commit-tree", tree, "-p", allowed, "-p", previous, "-m", "merge before accepted outside edit")
		require(wrong, `outside signed scope: "outside.txt"`, "src")
	})
	t.Run("reverted gitlink", func(t *testing.T) {
		at(allowed)
		git(station, "update-index", "--add", "--cacheinfo", "160000,"+base+",src/vendor")
		git(station, "commit", "-qm", "unauthorised gitlink")
		git(station, "revert", "--no-edit", "HEAD")
		require(git(station, "rev-parse", "HEAD"), `gitlink change: "src/vendor"`, "src")
	})
	t.Run("ancestry tampering", func(t *testing.T) {
		grafts := filepath.Join(c.Common, "info", "grafts")
		write(c.Common, "info/grafts", allowed+" "+previous+"\n")
		require(allowed, "refuses repository grafts", "src")
		if err := os.Remove(grafts); err != nil {
			t.Fatal(err)
		}
		write(c.Common, "shallow", allowed+"\n")
		require(allowed, "requires complete Git history", "src")
	})
}
