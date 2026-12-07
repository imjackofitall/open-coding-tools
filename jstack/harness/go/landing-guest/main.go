package main

import (
	"archive/tar"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var commit = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)
var frozenKey = regexp.MustCompile(`^(?:none|[0-9a-f]{64})$`)

type repository struct{ Path, Head string }
type checkFile struct {
	Path, Blob string
	Executable bool
}
type binding struct {
	Project       string `json:"project"`
	Base          string `json:"base"`
	Head          string `json:"head"`
	CheckRevision string `json:"checkRevision"`
	Allocation    string `json:"allocation"`
	Nonce         string `json:"nonce"`
	Policy        string `json:"policy"`
}
type request struct {
	binding
	Checks [][]string
	Frozen string
	Files  []checkFile
	Repos  []repository
}
type result struct {
	binding
	Frozen string       `json:"frozen"`
	Repos  []repository `json:"repos"`
	Exits  []int        `json:"exits"`
}

func imageOwned(path string) error {
	for p := path; ; p = filepath.Dir(p) {
		fi, err := os.Lstat(p)
		if err != nil || fi.Mode()&os.ModeSymlink != 0 || fi.Mode().Perm()&0022 != 0 || fi.Sys().(*syscall.Stat_t).Uid != 0 {
			return fmt.Errorf("untrusted image path: %s", p)
		}
		if p == "/" {
			return nil
		}
	}
}

func standardUser(uid int, groups []int) bool {
	if uid == 0 {
		return false
	}
	for _, id := range groups {
		if id == 0 || id == 80 {
			return false
		}
	}
	return true
}

const systemPath = "/usr/bin:/bin:/usr/sbin:/sbin"

func stepUser(program string) (*syscall.Credential, error) {
	groups, err := os.Getgroups()
	if err != nil {
		return nil, err
	}
	if os.Geteuid() != 0 || !standardUser(os.Getuid(), append(groups, os.Getgid())) {
		return nil, errors.New("use the image-owned setuid landing supervisor from a standard guest account")
	}
	if err := imageOwned(program); err != nil {
		return nil, err
	}
	id := func(flag string) ([]int, error) {
		cmd := exec.Command("/usr/bin/id", flag, "jstack_step")
		cmd.Env = []string{"PATH=" + systemPath}
		out, err := cmd.Output()
		if err != nil {
			return nil, fmt.Errorf("look up the dedicated jstack_step guest account: %w", err)
		}
		var ids []int
		for _, word := range strings.Fields(string(out)) {
			id, err := strconv.Atoi(word)
			if err != nil {
				return nil, err
			}
			ids = append(ids, id)
		}
		return ids, nil
	}
	uid, err := id("-u")
	if err != nil {
		return nil, err
	}
	gid, err := id("-g")
	if err != nil {
		return nil, err
	}
	groups, err = id("-G")
	if err != nil {
		return nil, err
	}
	if len(uid) != 1 || len(gid) != 1 || uid[0] < 501 || uid[0] == os.Getuid() || !standardUser(uid[0], append(groups, gid[0])) {
		return nil, errors.New("jstack_step must be a separate standard guest account")
	}
	cred := &syscall.Credential{Uid: uint32(uid[0]), Gid: uint32(gid[0])}
	for _, group := range groups {
		cred.Groups = append(cred.Groups, uint32(group))
	}
	return cred, nil
}

// A session or process group does not cover descendants that detach. The
// dedicated account has no login session or other jobs in the image.
func reap(cred *syscall.Credential) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	uid := strconv.FormatUint(uint64(cred.Uid), 10)
	for {
		cmd := exec.CommandContext(ctx, "/usr/bin/pkill", "-KILL", "-U", uid)
		cmd.Env = []string{"PATH=" + systemPath}
		if err := cmd.Run(); err != nil {
			var status *exec.ExitError
			if errors.As(err, &status) && status.ExitCode() == 1 {
				probe := exec.CommandContext(ctx, "/usr/bin/pgrep", "-U", uid)
				probe.Env = cmd.Env
				if errors.As(probe.Run(), &status) && status.ExitCode() == 1 {
					return nil
				}
			}
			return fmt.Errorf("retire the landing step's processes: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

type runner struct {
	tools      string
	cred       *syscall.Credential
	run        func(*exec.Cmd, string) error
	imageOwned func(string) error
}

func (r runner) mkdir(path string) error {
	if err := os.Mkdir(path, 0700); err != nil {
		return err
	}
	if r.cred != nil {
		return os.Chown(path, int(r.cred.Uid), int(r.cred.Gid))
	}
	return nil
}

func (r runner) process(cmd *exec.Cmd, dir string, env []string) *exec.Cmd {
	cmd.Dir, cmd.Env, cmd.Stderr = dir, env, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Credential: r.cred, Setsid: true}
	return cmd
}

func sandboxCheck(cmd *exec.Cmd, step string) error {
	const profile = `(version 1)
(allow default)
(deny file-write* network* mach-register mach-lookup ipc-posix-shm* ipc-posix-sem* ipc-sysv*)
(allow file-write* (literal "/dev/null") (subpath (param "STEP")))
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`
	cmd.Args = append([]string{"/usr/bin/sandbox-exec", "-D", "STEP=" + step, "-p", profile, cmd.Path}, cmd.Args[1:]...)
	cmd.Path = cmd.Args[0]
	// Only the image-owned supervisor writes reports to stdout.
	cmd.Stdout = os.Stderr
	return cmd.Run()
}

func (r runner) git(ctx context.Context, dir string, env []string, in io.Reader, args ...string) *exec.Cmd {
	flags := []string{"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false"}
	cmd := r.process(exec.CommandContext(ctx, "/usr/bin/git", append(flags, args...)...), dir, env)
	cmd.Stdin = in
	return cmd
}

func (r runner) restore(ctx context.Context, archive *tar.Reader, root string, env []string, req request) error {
	expected := map[string]string{"": req.Head}
	for i, repo := range req.Repos {
		if !commit.MatchString(repo.Head) || expected[repo.Path] != repo.Head {
			return fmt.Errorf("unexpected pinned repository %q at %s", repo.Path, repo.Head)
		}
		delete(expected, repo.Path)
		dir := filepath.Join(root, repo.Path)
		if real, err := filepath.EvalSymlinks(dir); err != nil || real != dir {
			return fmt.Errorf("missing or unsafe gitlink directory %s", dir)
		}
		if _, err := os.Lstat(filepath.Join(dir, ".git")); !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("Git directory already exists at %s", dir)
		}
		header, err := archive.Next()
		if err != nil || header.Name != fmt.Sprintf("%d.pack", i) || header.Typeflag != tar.TypeReg || header.Size <= 0 {
			return errors.New("missing pinned Git pack in landing snapshot")
		}
		algorithm := "sha1"
		if len(repo.Head) == 64 {
			algorithm = "sha256"
		}
		if err := r.git(ctx, dir, env, nil, "init", "-q", "-b", "main", "--template=", "--object-format="+algorithm).Run(); err != nil {
			return err
		}
		// The host checked ancestry before packing only the exact code snapshot.
		// Register the missing parent boundary before verifying the pack.
		if err := os.WriteFile(filepath.Join(dir, ".git", "shallow"), []byte(repo.Head+"\n"), 0644); err != nil {
			return err
		}
		if err := r.git(ctx, dir, env, archive, "index-pack", "--stdin", "--strict").Run(); err != nil {
			return fmt.Errorf("read pinned Git pack for %q: %w", repo.Path, err)
		}
		if err := r.git(ctx, dir, env, nil, "update-ref", "refs/heads/main", repo.Head).Run(); err != nil {
			return err
		}
		if err := r.git(ctx, dir, env, nil, "read-tree", "-u", "-m", repo.Head).Run(); err != nil {
			return err
		}
		tree, err := r.git(ctx, dir, env, nil, "ls-tree", "-r", "-z", repo.Head+"^{commit}").Output()
		if err != nil {
			return err
		}
		for entry := range strings.SplitSeq(string(tree), "\x00") {
			meta, path, _ := strings.Cut(entry, "\t")
			head, link := strings.CutPrefix(meta, "160000 commit ")
			if !link {
				continue
			}
			if !landingPath(path) || !commit.MatchString(head) {
				return fmt.Errorf("invalid pinned gitlink %q", path)
			}
			expected[filepath.Join(repo.Path, path)] = head
		}
	}
	if len(expected) != 0 {
		return errors.New("landing snapshot is missing pinned submodules")
	}
	if _, err := archive.Next(); err != io.EOF {
		return errors.New("unexpected data in landing snapshot")
	}
	for _, repo := range req.Repos {
		dir := filepath.Join(root, repo.Path)
		if head, err := r.git(ctx, dir, env, nil, "rev-parse", "--verify", "HEAD^{commit}").Output(); err != nil || string(head) != repo.Head+"\n" {
			return fmt.Errorf("restored repository %q lacks its exact pin", repo.Path)
		}
		status, err := r.git(ctx, dir, env, nil, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none").Output()
		if err != nil {
			return err
		}
		if len(status) != 0 {
			return fmt.Errorf("restored repository %q is not clean at %s", repo.Path, repo.Head)
		}
	}
	return nil
}

func landingPath(path string) bool {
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

func readRequest(archive *tar.Reader) (request, error) {
	header, err := archive.Next()
	if err != nil || header.Name != "request.json" || header.Typeflag != tar.TypeReg || header.Size > 128<<10 {
		return request{}, errors.New("missing landing request")
	}
	var req request
	body, err := io.ReadAll(archive)
	if err != nil || json.Unmarshal(body, &req) != nil || len(req.Checks) == 0 || len(req.Files) == 0 || len(req.Repos) == 0 ||
		!frozenKey.MatchString(req.Frozen) || req.Repos[0] != (repository{Head: req.Head}) ||
		!commit.MatchString(req.Head) || !commit.MatchString(req.Base) || !commit.MatchString(req.CheckRevision) {
		return request{}, errors.New("invalid landing request")
	}
	return req, nil
}

func (r runner) checkout(ctx context.Context, snapshot *os.File, step string, req request) (string, []string, error) {
	root, tmp, home := filepath.Join(step, "checkout"), filepath.Join(step, "tmp"), filepath.Join(step, "home")
	for _, dir := range []string{step, root, tmp, home} {
		if err := r.mkdir(dir); err != nil {
			return "", nil, err
		}
	}
	gitconfig := filepath.Join(home, ".gitconfig")
	if err := os.WriteFile(gitconfig, []byte("[user]\nname = jstack guest fixture\nemail = fixture@example.invalid\n"), 0644); err != nil {
		return "", nil, err
	}
	env := []string{"HOME=" + home, "TMPDIR=" + tmp, "PATH=" + filepath.Join(r.tools, "bin") + ":" + systemPath,
		"GO=" + filepath.Join(r.tools, "bin/go"), "BUN=" + filepath.Join(r.tools, "bin/bun"), "JSTACK_ROOT=" + root,
		"GIT_CONFIG_GLOBAL=" + gitconfig, "GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0",
		"GIT_NO_REPLACE_OBJECTS=1", "GIT_ALLOW_PROTOCOL="}
	if _, err := snapshot.Seek(0, io.SeekStart); err != nil {
		return "", nil, err
	}
	archive := tar.NewReader(snapshot)
	for range 1 + len(req.Files) {
		if _, err := archive.Next(); err != nil {
			return "", nil, err
		}
	}
	if err := r.restore(ctx, archive, root, env, req); err != nil {
		return "", nil, err
	}
	return root, env, nil
}

func (r runner) prepareFrozen(root, key string) (string, error) {
	lock, err := snapshotPath(root, "bun.lock")
	if err != nil {
		return "", err
	}
	actual := "none"
	if lock != "" {
		body, err := os.ReadFile(lock)
		if err != nil {
			return "", err
		}
		actual = fmt.Sprintf("%x", sha256.Sum256(body))
	}
	if actual != key {
		return "", errors.New("candidate dependency lock does not match the accepted frozen key")
	}
	if key == "none" {
		return key, nil
	}
	frozen := filepath.Join(r.tools, "frozen", key)
	if err := r.imageOwned(filepath.Join(frozen, "node_modules")); err != nil {
		return "", fmt.Errorf("provision frozen dependencies for key %s: %w", key, err)
	}
	for _, p := range []string{"node_modules", "jstack/dashboard/node_modules"} {
		from, to := filepath.Join(frozen, p), filepath.Join(root, p)
		if _, err := os.Stat(from); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return "", err
		}
		if real, err := filepath.EvalSymlinks(filepath.Dir(to)); err != nil || real != filepath.Dir(to) {
			return "", fmt.Errorf("unsafe dependency destination %s", to)
		}
		if err := os.Symlink(from, to); err != nil {
			return "", err
		}
	}
	return key, nil
}

func snapshotPath(root, path string) (string, error) {
	path = filepath.Join(root, path)
	fi, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(path); err != nil || real != path || !fi.Mode().IsRegular() {
		return "", fmt.Errorf("unsafe snapshot file %s", path)
	}
	return path, nil
}

func unpackBundle(archive *tar.Reader, bundle string, req request) error {
	if err := os.Mkdir(bundle, 0755); err != nil {
		return err
	}
	executables := make(map[string]bool)
	remaining := int64(16 << 20)
	for i, file := range req.Files {
		header, err := archive.Next()
		if err != nil || header.Name != fmt.Sprintf("%d.input", i) || header.Typeflag != tar.TypeReg ||
			header.Size < 0 || header.Size > remaining || !landingPath(file.Path) || !commit.MatchString(file.Blob) {
			return errors.New("invalid accepted check bundle")
		}
		remaining -= header.Size
		path := filepath.Join(bundle, file.Path)
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return err
		}
		var digest hash.Hash = sha1.New()
		if len(file.Blob) == 64 {
			digest = sha256.New()
		}
		fmt.Fprintf(digest, "blob %d\x00", header.Size)
		mode := os.FileMode(0444)
		if file.Executable {
			mode = 0555
		}
		fd, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if err != nil {
			return err
		}
		_, err = io.Copy(io.MultiWriter(fd, digest), archive)
		if err := errors.Join(err, fd.Close()); err != nil {
			return err
		}
		if fmt.Sprintf("%x", digest.Sum(nil)) != file.Blob {
			return fmt.Errorf("accepted check input %s differs from its pinned blob", file.Path)
		}
		executables[file.Path] = file.Executable
	}
	for _, argv := range req.Checks {
		if len(argv) == 0 || !executables[argv[0]] {
			return errors.New("check must be a pinned bundle executable")
		}
	}
	return nil
}

func landingChecks(in io.Reader, work string, r runner) (result, error) {
	ctx := context.Background()
	snapshot, err := os.OpenFile(filepath.Join(work, "snapshot.tar"), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return result{}, err
	}
	defer snapshot.Close()
	if _, err := io.Copy(snapshot, in); err != nil {
		return result{}, err
	}
	if _, err := snapshot.Seek(0, io.SeekStart); err != nil {
		return result{}, err
	}
	archive := tar.NewReader(snapshot)
	req, err := readRequest(archive)
	if err != nil {
		return result{}, err
	}
	// The work and bundle directories and their entries belong to the supervisor.
	// The candidate account receives no write access through the seatbelt profile.
	bundle := filepath.Join(work, "accepted")
	if err := unpackBundle(archive, bundle, req); err != nil {
		return result{}, err
	}
	rust := filepath.Join(r.tools, "rustup/toolchains")
	if fi, err := os.Lstat(rust); errors.Is(err, os.ErrNotExist) {
		rust = ""
	} else if err != nil {
		return result{}, err
	} else if !fi.IsDir() {
		return result{}, fmt.Errorf("the image Rust toolchain path is not a directory: %s", rust)
	} else if err := r.imageOwned(rust); err != nil {
		return result{}, err
	}
	out := result{binding: req.binding, Frozen: req.Frozen, Repos: req.Repos}
	for i, argv := range req.Checks {
		step := filepath.Join(work, fmt.Sprintf("step-%d", i+1))
		root, env, err := r.checkout(ctx, snapshot, step, req)
		if err != nil {
			return result{}, err
		}
		if _, err := r.prepareFrozen(root, req.Frozen); err != nil {
			return result{}, err
		}
		if rust != "" {
			// Cargo checks require real toolchain paths inside the isolated HOME.
			dst := filepath.Join(step, "home/.rustup")
			if err := r.mkdir(dst); err != nil {
				return result{}, err
			}
			copy := r.process(exec.CommandContext(ctx, "/bin/cp", "-cR", rust, filepath.Join(dst, "toolchains")), root, env)
			if err := copy.Run(); err != nil {
				return result{}, fmt.Errorf("provision isolated Rust toolchains: %w", err)
			}
		}
		cmd := exec.Command(filepath.Join(bundle, argv[0]), argv[1:]...)
		r.process(cmd, bundle, env)
		err = r.run(cmd, step)
		if cleanup := os.RemoveAll(step); cleanup != nil {
			return result{}, cleanup
		}
		if err != nil {
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() < 0 {
				return result{}, err
			}
			out.Exits = append(out.Exits, exit.ExitCode())
			return out, nil
		}
		out.Exits = append(out.Exits, 0)
	}
	return out, nil
}

func main() {
	program, err := os.Executable()
	var cred *syscall.Credential
	if err == nil {
		cred, err = stepUser(program)
	}
	if err == nil {
		switch {
		case len(os.Args) == 2 && os.Args[1] == "ready":
			fmt.Println("jstack-landing-v6")
			return
		case len(os.Args) == 2 && os.Args[1] == "check":
			var report result
			report, err = check(cred, filepath.Dir(filepath.Dir(program)))
			if err == nil {
				err = json.NewEncoder(os.Stdout).Encode(report)
			}
		default:
			err = errors.New("usage: jstack-landing-check ready|check")
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func check(cred *syscall.Credential, tools string) (result, error) {
	if err := reap(cred); err != nil {
		return result{}, err
	}
	// The supervisor owns this directory, outside the check account's step paths.
	const scratch = "/private/var"
	if err := imageOwned(scratch); err != nil {
		return result{}, err
	}
	work, err := os.MkdirTemp(scratch, "jstack-landing-")
	if err != nil {
		return result{}, err
	}
	defer os.RemoveAll(work)
	if err := os.Chmod(work, 0711); err != nil {
		return result{}, err
	}
	return landingChecks(os.Stdin, work, runner{tools: tools, cred: cred, run: func(cmd *exec.Cmd, step string) error {
		err := sandboxCheck(cmd, step)
		if cleanup := reap(cred); cleanup != nil {
			return cleanup
		}
		return err
	}, imageOwned: imageOwned})
}
