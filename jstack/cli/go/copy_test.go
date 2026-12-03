package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func skillsFixture(t *testing.T, checkout bool, names ...string) (src, kitchen string) {
	t.Helper()
	root := t.TempDir()
	src = filepath.Join(root, "jstack")
	kitchen = root
	if !checkout {
		kitchen = filepath.Join(root, "kitchen-repo")
		if err := os.Mkdir(kitchen, 0777); err != nil {
			t.Fatal(err)
		}
	}
	writeSkillFixture(t, filepath.Join(src, "worker.md"), "worker rules")
	for _, name := range names {
		writeSkillFixture(t, filepath.Join(src, "skills", name, "SKILL.md"), name)
	}
	return src, kitchen
}

func writeSkillFixture(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0777); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0666); err != nil {
		t.Fatal(err)
	}
}

func syncSkillFixture(t *testing.T, src, kitchen string, dry bool) copySyncData {
	t.Helper()
	env, err := copySync(src, kitchen, true, dry, nil)
	if err != nil || env.Exit != 0 {
		t.Fatalf("sync: exit %d, errors %v, error %v", env.Exit, env.Errors, err)
	}
	return env.Data.(copySyncData)
}

func TestSkillsLink(t *testing.T) {
	for _, tc := range []struct {
		name     string
		checkout bool
		prefix   string
	}{
		{"generated kitchen", false, "../../../jstack/skills/"},
		{"source checkout", true, "../../jstack/skills/"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src, kitchen := skillsFixture(t, tc.checkout, "fast-checks", "second")
			writeSkillFixture(t, filepath.Join(src, "skills", "notes", "README.md"), "not a skill")
			want := []string{".omp/skills/fast-checks", ".omp/skills/second"}
			if got := syncSkillFixture(t, src, kitchen, true).Linked; !slices.Equal(got, want) {
				t.Fatalf("dry run linked %v, want %v", got, want)
			}
			if _, err := os.Lstat(filepath.Join(kitchen, ".omp")); !errors.Is(err, fs.ErrNotExist) {
				t.Fatalf("dry run changed .omp: %v", err)
			}
			if got := syncSkillFixture(t, src, kitchen, false).Linked; !slices.Equal(got, want) {
				t.Fatalf("linked %v, want %v", got, want)
			}
			for _, rel := range want {
				path := filepath.Join(kitchen, rel)
				name := filepath.Base(rel)
				if got, err := os.Readlink(path); err != nil || got != tc.prefix+name {
					t.Fatalf("readlink %s = %q, %v", rel, got, err)
				}
				if got, err := os.ReadFile(filepath.Join(path, "SKILL.md")); err != nil || string(got) != name {
					t.Fatalf("read skill %s = %q, %v", rel, got, err)
				}
			}
			if tc.checkout {
				if _, err := os.Lstat(filepath.Join(kitchen, "kitchen")); !errors.Is(err, fs.ErrNotExist) {
					t.Fatalf("self-sync created a generated kitchen: %v", err)
				}
			}
			if env, err := copyCheck(kitchen); err != nil || env.Exit != 0 {
				t.Fatalf("check after sync: exit %d, errors %v, error %v", env.Exit, env.Errors, err)
			}
		})
	}
}

func TestSkillsIdempotent(t *testing.T) {
	src, kitchen := skillsFixture(t, false, "fast-checks")
	syncSkillFixture(t, src, kitchen, false)
	link := filepath.Join(kitchen, ".omp/skills/fast-checks")
	before, err := os.Lstat(link)
	if err != nil {
		t.Fatal(err)
	}
	if data := syncSkillFixture(t, src, kitchen, false); len(data.Linked) != 0 || len(data.Kept) != 0 {
		t.Fatalf("second sync reported new or conflicting links: %+v", data)
	}
	if after, err := os.Lstat(link); err != nil || !os.SameFile(before, after) {
		t.Fatalf("second sync replaced the link: %v", err)
	}
}

func TestSkillsKeep(t *testing.T) {
	src, kitchen := skillsFixture(t, false, "own-dir", "own-link", "shipped")
	skillDir := filepath.Join(kitchen, ".omp/skills")
	ownDir := filepath.Join(skillDir, "own-dir", "SKILL.md")
	ownLink := filepath.Join(skillDir, "own-link")
	writeSkillFixture(t, ownDir, "kitchen skill")
	if err := os.Symlink("own-dir", ownLink); err != nil {
		t.Fatal(err)
	}
	data := syncSkillFixture(t, src, kitchen, false)
	if want := []string{".omp/skills/own-dir", ".omp/skills/own-link"}; !slices.Equal(data.Kept, want) {
		t.Fatalf("kept %v, want %v", data.Kept, want)
	}
	if got, err := os.ReadFile(ownDir); err != nil || string(got) != "kitchen skill" {
		t.Fatalf("kitchen directory changed: %q, %v", got, err)
	}
	if got, err := os.Readlink(ownLink); err != nil || got != "own-dir" {
		t.Fatalf("kitchen symlink changed: %q, %v", got, err)
	}
	if got, err := os.ReadFile(filepath.Join(skillDir, "shipped", "SKILL.md")); err != nil || string(got) != "shipped" {
		t.Fatalf("collision prevented other skills from linking: %q, %v", got, err)
	}
	if env, err := copyCheck(kitchen); err != nil || env.Exit != 0 {
		t.Fatalf("check treated kept entries as managed: exit %d, errors %v, error %v", env.Exit, env.Errors, err)
	}
}

func TestSkillsCheck(t *testing.T) {
	src, kitchen := skillsFixture(t, false, "fast-checks", "second")
	syncSkillFixture(t, src, kitchen, false)
	missing := ".omp/skills/fast-checks"
	stale := ".omp/skills/second"
	for _, rel := range []string{missing, stale} {
		if err := os.Remove(filepath.Join(kitchen, rel)); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("../../../jstack/skills/fast-checks", filepath.Join(kitchen, stale)); err != nil {
		t.Fatal(err)
	}
	assertDrift := func(paths, codes []string) {
		t.Helper()
		env, err := copyCheck(kitchen)
		if err != nil || env.Exit != 3 || len(env.Errors) != len(paths) {
			t.Fatalf("check: exit %d, errors %v, error %v", env.Exit, env.Errors, err)
		}
		for i, p := range env.Errors {
			if p.Code != codes[i] || !strings.Contains(p.Message, paths[i]) {
				t.Fatalf("expected %s for %s, got %+v", codes[i], paths[i], p)
			}
		}
	}
	assertDrift([]string{missing, stale}, []string{"missing-skill-link", "stale-skill-link"})
	syncSkillFixture(t, src, kitchen, false)
	assertDrift([]string{stale}, []string{"stale-skill-link"})
}

func TestCopyCLIRequiresApprovalOnlyForWrites(t *testing.T) {
	src, kitchen := skillsFixture(t, false, "fast-checks")
	if _, err := copyGit(kitchen, "init", "-q"); err != nil {
		t.Fatal(err)
	}
	if _, err := copyGit(kitchen, "config", "core.hooksPath", ".githooks"); err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(kitchen, ".git/config")
	before, err := os.ReadFile(config)
	if err != nil {
		t.Fatal(err)
	}
	settings := filepath.Join(kitchen, ".claude/settings.json")
	const own = `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"own.sh"}]}]}}`
	writeSkillFixture(t, settings, own)
	writeSkillFixture(t, filepath.Join(kitchen, "kitchen/git-hooks/pre-commit"), "#!/bin/sh\n")
	writeSkillFixture(t, filepath.Join(kitchen, "kitchen/hooks/archive-not-delete.sh"), "#!/bin/sh\n")

	for _, args := range [][]string{
		{"sync", "--from", src, "--to", kitchen, "--allow-uncommitted"},
		{"hooks", "--kitchen", kitchen, "--runtime", "git"},
		{"hooks", "--kitchen", kitchen, "--runtime", "claude-code"},
	} {
		t.Run(strings.Join(append([]string{args[0]}, args[len(args)-1]), " "), func(t *testing.T) {
			if code := runCopyCLI(append(args, "--dry-run")); code != 0 {
				t.Fatalf("preview exited %d", code)
			}
			if code := runCopyCLI(args); code != 3 {
				t.Fatalf("unapproved write exited %d", code)
			}
		})
	}
	for _, rel := range []string{copyKitchenLock, "kitchen/worker.md", ".omp"} {
		if _, err := os.Lstat(filepath.Join(kitchen, rel)); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("%s was not left absent: %v", rel, err)
		}
	}
	if got, err := os.ReadFile(settings); err != nil || string(got) != own {
		t.Fatalf("settings changed: %q, %v", got, err)
	}
	if got, err := os.ReadFile(config); err != nil || string(got) != string(before) {
		t.Fatalf("Git config changed: %q, %v", got, err)
	}
	if code := runCopyCLI([]string{"check", "--kitchen", kitchen}); code != 2 {
		t.Fatalf("check should report the missing lock, got exit %d", code)
	}
}
