package main

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

const initLandingManifest = "jstack-checks.json"

var initLandingProject = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

type initLandingRepo struct {
	Path string `json:"path"`
	Head string `json:"head"`
}

type initLandingFile struct {
	Path       string `json:"path"`
	Blob       string `json:"blob"`
	Executable bool   `json:"executable"`
}

type initLandingPolicy struct {
	Bundle string     `json:"bundle"`
	Checks [][]string `json:"checks"`
	Frozen string     `json:"frozen"`
}

type initLandingBinding struct {
	Project       string `json:"project"`
	Base          string `json:"base"`
	Head          string `json:"head"`
	CheckRevision string `json:"checkRevision"`
	Allocation    string `json:"allocation"`
	Nonce         string `json:"nonce,omitempty"`
	Policy        string `json:"policy"`
}

type initLandingRequest struct {
	initLandingBinding
	Checks [][]string        `json:"checks"`
	Frozen string            `json:"frozen"`
	Files  []initLandingFile `json:"files"`
	Repos  []initLandingRepo `json:"repos"`
}

func initLandingGit(ctx context.Context, root string, args ...string) *exec.Cmd {
	cmd := initLaunchGit(ctx, initCheckout{Worktree: root}, append([]string{"--literal-pathspecs"}, args...)...)
	cmd.Env = append(cmd.Env, "GIT_NO_REPLACE_OBJECTS=1", "GIT_NO_LAZY_FETCH=1", "GIT_ALLOW_PROTOCOL=")
	return cmd
}

func initLandingPath(path string) bool {
	if !filepath.IsLocal(path) || filepath.Clean(path) != path || path == "." || strings.ContainsAny(path, "\\\x00\r\n\t") {
		return false
	}
	for _, part := range strings.Split(path, "/") {
		if strings.EqualFold(part, ".git") || strings.EqualFold(part, ".plans") {
			return false
		}
	}
	return true
}

type initLandingTreeEntry struct{ mode, kind, oid, path string }

func initLandingTree(ctx context.Context, root, revision, path string) ([]initLandingTreeEntry, error) {
	out, err := initLandingGit(ctx, root, "ls-tree", "-r", "-t", "-z", revision, "--", path).Output()
	if err != nil {
		return nil, fmt.Errorf("read pinned Git tree %s: %w", revision, err)
	}
	var tree []initLandingTreeEntry
	for entry := range strings.SplitSeq(strings.TrimSuffix(string(out), "\x00"), "\x00") {
		if entry == "" {
			continue
		}
		meta, name, _ := strings.Cut(entry, "\t")
		fields := strings.Split(meta, " ")
		if len(fields) != 3 || !initCommitID.MatchString(fields[2]) || !initLandingPath(name) {
			return nil, fmt.Errorf("unsafe or private tree path %q", name)
		}
		tree = append(tree, initLandingTreeEntry{fields[0], fields[1], fields[2], name})
	}
	return tree, nil
}

func initLandingSmallBlob(ctx context.Context, root, oid string, limit int) ([]byte, error) {
	var result bytes.Buffer
	cmd := initLandingGit(ctx, root, "cat-file", "blob", oid)
	cmd.Stdout = &initPatchSink{w: &result, left: limit}
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("read bounded check input %s: %w", oid, err)
	}
	return result.Bytes(), nil
}

// Accepted commands and all their helper files come from the owner's check revision, not the candidate.
func initResolveLandingRequest(ctx context.Context, root, ref, project, base, head, checkRevision, allocation string) (initLandingRequest, error) {
	var req initLandingRequest
	if !initLandingProject.MatchString(project) || !initAllocationID.MatchString(allocation) || !strings.HasPrefix(ref, "refs/heads/") ||
		!initCommitID.MatchString(base) || !initCommitID.MatchString(head) || !initCommitID.MatchString(checkRevision) || head == base {
		return req, errors.New("need a registered project, exact base and candidate, check revision and allocation")
	}
	current, err := initLandingGit(ctx, root, "show-ref", "--verify", "--hash", "--", ref).Output()
	if err != nil || string(current) != base+"\n" {
		return req, errors.New("integration ref no longer points at the reviewed base")
	}
	for _, oid := range []string{base, head, checkRevision} {
		out, err := initLandingGit(ctx, root, "cat-file", "-t", oid).Output()
		if err != nil || string(out) != "commit\n" {
			return req, fmt.Errorf("%s is not an exact available commit", oid)
		}
	}
	if initLandingGit(ctx, root, "merge-base", "--is-ancestor", checkRevision, base).Run() != nil ||
		initLandingGit(ctx, root, "merge-base", "--is-ancestor", base, head).Run() != nil {
		return req, errors.New("check revision and candidate must descend in order from the registered history")
	}
	manifest, err := initLandingTree(ctx, root, checkRevision, initLandingManifest)
	if err != nil || len(manifest) != 1 || manifest[0].mode != "100644" || manifest[0].path != initLandingManifest {
		return req, fmt.Errorf("commit a regular %s at the accepted check revision", initLandingManifest)
	}
	body, err := initLandingSmallBlob(ctx, root, manifest[0].oid, 32<<10)
	if err != nil {
		return req, err
	}
	var policy initLandingPolicy
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if !json.Valid(body) || decoder.Decode(&policy) != nil || !initLandingPath(policy.Bundle) || !initLandingFrozen(policy.Frozen) || len(policy.Checks) == 0 {
		return req, fmt.Errorf("invalid accepted policy at %s", checkRevision)
	}
	entries, err := initLandingTree(ctx, root, checkRevision, policy.Bundle)
	if err != nil || len(entries) < 2 || entries[0].kind != "tree" || entries[0].path != policy.Bundle {
		return req, errors.New("accepted policy bundle must be a tracked directory")
	}
	files := make([]initLandingFile, 0, len(entries)-1)
	executables := make(map[string]bool)
	seen := make(map[string]bool, len(entries))
	for _, entry := range entries[1:] {
		path, ok := strings.CutPrefix(entry.path, policy.Bundle+"/")
		name := strings.ToLower(path)
		if !ok || seen[name] {
			return req, fmt.Errorf("ambiguous path in accepted policy: %s", entry.path)
		}
		seen[name] = true
		if entry.kind == "tree" {
			continue
		}
		if entry.mode != "100644" && entry.mode != "100755" {
			return req, fmt.Errorf("check bundle must contain regular files: %s", entry.path)
		}
		executable := entry.mode == "100755"
		executables[path] = executable
		files = append(files, initLandingFile{path, entry.oid, executable})
	}
	for _, argv := range policy.Checks {
		if len(argv) == 0 || !executables[argv[0]] {
			return req, errors.New("accepted check must be an exact executable in the pinned bundle")
		}
		for _, arg := range argv {
			if strings.ContainsRune(arg, 0) {
				return req, errors.New("invalid accepted command argument")
			}
		}
	}
	repos, err := initLandingRepos(ctx, root, head)
	if err != nil {
		return req, err
	}
	binding := initLandingBinding{Project: project, Base: base, Head: head, CheckRevision: checkRevision, Allocation: allocation,
		Policy: fmt.Sprintf("%x", sha256.Sum256([]byte(manifest[0].oid+"\x00"+entries[0].oid)))}
	return initLandingRequest{binding, policy.Checks, policy.Frozen, files, repos}, nil
}

func initLandingRepos(ctx context.Context, root, head string) ([]initLandingRepo, error) {
	repos := []initLandingRepo{{Head: head}}
	// Finding nested gitlinks extends this walk, so the loop rereads the length.
	for i := 0; i < len(repos); i++ {
		repo := repos[i]
		dir := filepath.Join(root, repo.Path)
		if repo.Path != "" {
			real, err := filepath.EvalSymlinks(dir)
			top, topErr := initLandingGit(ctx, dir, "rev-parse", "--show-toplevel").Output()
			if err != nil || real != dir || topErr != nil || string(top) != dir+"\n" {
				return nil, fmt.Errorf("initialise the registered local submodule %s", repo.Path)
			}
		}
		tree, err := initLandingTree(ctx, dir, repo.Head, ".")
		if err != nil {
			return nil, err
		}
		for _, entry := range tree {
			if entry.mode == "160000" {
				repos = append(repos, initLandingRepo{filepath.Join(repo.Path, entry.path), entry.oid})
			}
		}
	}
	return repos, nil
}

func initLandingPayload(ctx context.Context, root, scratch string, request initLandingRequest, to io.Writer) error {
	manifest, err := json.Marshal(request)
	if err != nil {
		return err
	}
	if len(manifest) > 128<<10 {
		return errors.New("landing request exceeds its size limit")
	}
	w := tar.NewWriter(to)
	write := func(name string, body []byte) error {
		if err := w.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: int64(len(body))}); err != nil {
			return err
		}
		_, err := w.Write(body)
		return err
	}
	if err := write("request.json", manifest); err != nil {
		return err
	}
	remaining := 16 << 20
	for i, file := range request.Files {
		body, err := initLandingSmallBlob(ctx, root, file.Blob, remaining)
		if err != nil {
			return err
		}
		remaining -= len(body)
		if err := write(fmt.Sprintf("%d.input", i), body); err != nil {
			return err
		}
	}
	for i, repo := range request.Repos {
		if err := initLandingPack(ctx, w, filepath.Join(root, repo.Path), scratch, repo.Head, fmt.Sprintf("%d.pack", i)); err != nil {
			return err
		}
	}
	return w.Close()
}

// Do not transfer history: old code commits may contain private plans moved to a separate checkout.
func initLandingPack(ctx context.Context, w *tar.Writer, root, scratch, head, name string) error {
	tree, err := initLandingTree(ctx, root, head, ".")
	if err != nil {
		return err
	}
	top, err := initLandingGit(ctx, root, "rev-parse", "--verify", head+"^{tree}").Output()
	if err != nil {
		return err
	}
	var objects strings.Builder
	fmt.Fprintf(&objects, "%s\n%s", head, top)
	for _, entry := range tree {
		if entry.mode != "160000" {
			fmt.Fprintln(&objects, entry.oid)
		}
	}
	pack, err := os.CreateTemp(scratch, "landing-pack-")
	if err != nil {
		return err
	}
	defer os.Remove(pack.Name())
	defer pack.Close()
	cmd := initLandingGit(ctx, root, "pack-objects", "--stdout")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = strings.NewReader(objects.String()), pack, os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("pack exact code snapshot %s: %w", head, err)
	}
	size, err := pack.Seek(0, io.SeekCurrent)
	if err != nil {
		return err
	}
	if _, err := pack.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if err := w.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: size}); err != nil {
		return err
	}
	_, err = io.Copy(w, pack)
	return err
}
