package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProjectOrdersUsesTheExactStagedProject(t *testing.T) {
	fixture, err := os.ReadFile("../fixtures/kitchen/.plans/studio/cards/PS-13.md")
	if err != nil {
		t.Fatal(err)
	}
	alpha := strings.Replace(string(fixture), "area: studio", "area: alpha", 1)
	beta := strings.Replace(string(fixture), "area: studio", "area: beta", 1)
	root := initIdentityTestRepo(t, t.TempDir())
	plans := initIdentityTestGet(t, root)
	git := func(args ...string) string { return strings.TrimSpace(initRefTestGit(t, plans, args...)) }
	write := func(path, body string) {
		t.Helper()
		initIdentityTestDir(t, filepath.Join(root, filepath.Dir(path)))
		initRefTestWrite(t, plans, path, body)
	}
	commit := func() string {
		git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-m", "seed approved plans")
		return git("rev-parse", "HEAD")
	}
	fallback := func(string) (any, error) { return nil, fmt.Errorf("unexpected external front matter decoder") }
	check := func(base, tree, want string) {
		t.Helper()
		err := checkProjectOrders(t.Context(), plans, "alpha", base, tree, fallback)
		if want == "" && err != nil || want != "" && (err == nil || !strings.Contains(err.Error(), want)) {
			t.Fatalf("staged Orders error = %v; want %q", err, want)
		}
		if head := git("rev-parse", "HEAD"); head != base {
			t.Fatalf("Orders moved plans HEAD: %s, wanted %s", head, base)
		}
	}

	const a = ".plans/alpha/cards/PS-13.md"
	const b = ".plans/beta/cards/PS-13.md"
	for _, area := range []string{"alpha", "beta"} {
		write(".plans/"+area+"/README.md", "---\ntitle: "+area+"\nprefix: PS\nstatus: active\n---\n")
	}
	write(b, beta)
	git("add", "--", ".plans")
	base := commit()
	write(a, alpha)
	git("add", "--", a)
	staged := git("write-tree")

	// An unchanged neighbour can repeat a card ID. The checked bytes are from
	// the saved index tree, even after the working file and index diverge.
	write(a, strings.Replace(alpha, "id: PS-13", "id: PS-14", 1))
	check(base, staged, "")
	git("add", "--", a)
	check(base, git("write-tree"), "id PS-14 does not match the file name")
	check(base, staged, "")

	write(a, alpha)
	write(b, beta+"\nChanged in the neighbouring project.\n")
	git("add", "--", a, b)
	check(base, git("write-tree"), "exactly one new card or linked menu")
	git("restore", "--source=HEAD", "--staged", "--worktree", "--", b)
	base = commit()

	const menu = ".plans/alpha/menus/UD1-spec-card.md"
	write(menu, "[Open PS-13](../cards/PS-13.md)\n")
	git("add", "--", menu)
	check(base, git("write-tree"), "")
	git("restore", "--source=HEAD", "--staged", "--", menu)

	const link = ".plans/alpha/plans/alias.md"
	initIdentityTestDir(t, filepath.Join(root, filepath.Dir(link)))
	if err := os.Symlink("../../beta/cards/PS-13.md", filepath.Join(root, link)); err != nil {
		t.Fatal(err)
	}
	git("add", "--", link)
	base = commit()
	git("add", "--", menu)
	check(base, git("write-tree"), "expects regular tracked records")
}
