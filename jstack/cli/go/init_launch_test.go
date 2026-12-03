package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitLaunchRefusesCheckoutBinary(t *testing.T) {
	for _, args := range [][]string{{"launch", "chef", "brief.md"}, {"launch", "cook"}} {
		if code := dispatch(args); code != 3 {
			t.Fatalf("checkout binary %v exited %d; wanted refusal", args, code)
		}
	}
}

func TestInitLaunchArchivesCommittedFilesAndSeparateBrief(t *testing.T) {
	root := t.TempDir()
	c := initCheckout{Root: root, Worktree: root}
	git := func(args ...string) string {
		t.Helper()
		cmd := initLaunchGit(t.Context(), c, args...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q", "--template=")
	file := filepath.Join(root, "brief.md")
	if err := os.WriteFile(file, []byte("tracked file"), 0600); err != nil {
		t.Fatal(err)
	}
	git("add", "brief.md")
	git("-c", "user.name=Fixture", "-c", "user.email=test@example.test", "commit", "-qm", "baseline")
	sha := git("rev-parse", "HEAD")
	if err := os.WriteFile(file, []byte("dirty checkout"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "untracked.txt"), []byte("untracked"), 0600); err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	if err := initArchive(context.Background(), &archive, c, sha, []byte("approved brief")); err != nil {
		t.Fatal(err)
	}
	r := tar.NewReader(&archive)
	files := map[string]string{}
	for {
		h, err := r.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if h.Typeflag != tar.TypeReg {
			continue
		}
		b, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		files[h.Name] = string(b)
	}
	if len(files) != 2 || files["checkout/brief.md"] != "tracked file" || files["brief.md"] != "approved brief" {
		t.Fatalf("wrong files in snapshot: %v", files)
	}
}

func TestInitLaunchRefusesAnEditedNodetermProfile(t *testing.T) {
	h := initHost{Home: t.TempDir()}
	h.Executable = filepath.Join(h.Home, initLocalHome, "bin", "jstack")
	dir := filepath.Join(h.Home, "Library", "Application Support", "node-terminal")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	const id = "custom:fixture"
	writeProfile := func(launch string) {
		t.Helper()
		b, err := json.Marshal(map[string]any{"customAgents": []map[string]string{{"id": id, "launchCmd": launch}}})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "settings.json"), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeProfile("'" + h.Executable + "' launch cook")
	if err := h.cookProfile(id); err != nil {
		t.Fatalf("approved launch command refused: %v", err)
	}
	writeProfile("bun jstack/executive-chef/open-cook.ts --start")
	if err := h.cookProfile(id); err == nil {
		t.Fatal("edited profile can run a repo-relative host program")
	}
}
