package main

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

var initCommitID = regexp.MustCompile(`^(?:[a-f0-9]{40}|[a-f0-9]{64})$`)
var initCardID = regexp.MustCompile(`^[A-Z][A-Z0-9]*-[1-9][0-9]*$`)
var initAllocationID = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)

type initPatchSink struct {
	w    io.Writer
	left int
}

func (p *initPatchSink) Write(b []byte) (int, error) {
	if len(b) > p.left {
		return 0, errors.New("guest patch exceeds the 16 MiB handoff limit")
	}
	n, err := p.w.Write(b)
	p.left -= n
	return n, err
}

type initLease struct{ Slice, Holder, Since, Card, AllocationID string }

func initLaunchGit(ctx context.Context, c initCheckout, args ...string) *exec.Cmd {
	argv := []string{"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"}
	cmd := exec.CommandContext(ctx, "/usr/bin/git", append(argv, args...)...)
	cmd.Dir = c.Worktree
	cmd.Env = []string{"LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_TERMINAL_PROMPT=0"}
	return cmd
}

func initReadSmall(root *os.Root, name string) ([]byte, error) {
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() > 128<<10 {
		return nil, fmt.Errorf("%s must be a regular file up to 128 KiB", name)
	}
	data, err := io.ReadAll(io.LimitReader(f, (128<<10)+1))
	if len(data) > 128<<10 {
		return nil, fmt.Errorf("%s grew while reading", name)
	}
	return data, err
}

func initCookLease(root *os.Root, name, slice string) (initLease, error) {
	var lease initLease
	data, err := initReadSmall(root, name)
	if err != nil {
		return lease, err
	}
	if err := json.Unmarshal(data, &lease); err != nil {
		return lease, err
	}
	if lease.Slice != slice || strings.TrimSpace(lease.Holder) == "" || lease.Since == "" || !initCardID.MatchString(lease.Card) {
		return lease, errors.New("a cook requires a current, card-bound station lease")
	}
	return lease, nil
}

// The brief sits beside, not inside, the snapshot. A project cannot shadow the
// brief path with a tracked file or symlink.
func initArchive(ctx context.Context, to io.Writer, c initCheckout, head string, brief []byte) error {
	cmd := initLaunchGit(ctx, c, "archive", "--format=tar", "--prefix=checkout/", head)
	cmd.Stderr = os.Stderr
	stream, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	out := tar.NewWriter(to)
	in := tar.NewReader(stream)
	var archiveErr error
	for {
		h, err := in.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			archiveErr = err
			break
		}
		if err := out.WriteHeader(h); err != nil {
			archiveErr = err
			break
		}
		if _, err := io.Copy(out, in); err != nil {
			archiveErr = err
			break
		}
	}
	if archiveErr != nil {
		cmd.Process.Kill()
	} else {
		_, archiveErr = io.Copy(io.Discard, stream)
	}
	if err := errors.Join(archiveErr, cmd.Wait()); err != nil {
		return err
	}
	if err := out.WriteHeader(&tar.Header{Name: "brief.md", Mode: 0444, Size: int64(len(brief))}); err != nil {
		return err
	}
	_, err = out.Write(brief)
	return errors.Join(err, out.Close())
}

func initLaunch(args []string) int {
	const usage = "usage: jstack launch chef BRIEF_PATH | jstack launch cook [--keep-open]"
	if len(args) == 1 && args[0] == "--help" {
		fmt.Println(usage)
		return 0
	}
	chef := len(args) == 2 && args[0] == "chef" && filepath.IsLocal(args[1])
	cook := len(args) > 0 && args[0] == "cook" && (len(args) == 1 || len(args) == 2 && args[1] == "--keep-open")
	if !chef && !cook {
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}
	// A bound kitchen launches through the managed launch, so this route stops before any effect.
	if cwd, err := os.Getwd(); err == nil {
		if common := gitCommonDirOf(cwd); common != "" {
			if err := legacyRouteRefusal(common, "jstack launch", "Use the managed launch, park, resume and reconcile, from jstack level 2."); err != nil {
				fmt.Fprintf(os.Stderr, "jstack launch: %s: %s\n", err.(refusal).Code, err)
				return 3
			}
		}
	}
	if err := initRunSession(args); err != nil {
		fmt.Fprintln(os.Stderr, "jstack launch:", err)
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() > 0 {
			return exit.ExitCode()
		}
		return 3
	}
	return 0
}

func initRunSession(args []string) error {
	host, err := initInstalled()
	if err != nil {
		return err
	}
	if err := host.local(host.Grants, true); err != nil {
		return err
	}
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	c, err := initIdentity(cwd)
	if err != nil {
		return err
	}
	owner, err := initOwner(c.Root)
	if err != nil || owner != host.Owner {
		return errors.New("launch as the owner of the approved checkout")
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		return err
	}
	grant, err := initReadGrant(c, host.Grants, owner, program)
	if err != nil {
		return fmt.Errorf("checkout approval required: %w", err)
	}
	if args[0] != "cook" || grant.CookRuntime != "chipolata" {
		if err := host.local(host.OMP, false); err != nil {
			return fmt.Errorf("install the local omp gateway: %w", err)
		}
	}
	return initSession(c, grant, host, args, nil)
}

func initSession(c initCheckout, grant initGrant, host initHost, args []string, managed *initManagedHandIn) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	role := args[0]
	chipolata := role == "cook" && grant.CookRuntime == "chipolata"
	if managed != nil && !chipolata {
		return errors.New("a managed hand-in requires the installed Chipolata cook")
	}
	keepOpen := role == "cook" && len(args) == 2 && args[1] == "--keep-open"
	if keepOpen && !chipolata {
		return errors.New("--keep-open requires a managed Chipolata cook")
	}
	// Registered before all authority defers: idle must not keep any lock,
	// session marker or approval watcher alive.
	var idleView json.RawMessage
	var idleBase string
	defer func() {
		if idleView != nil {
			initChipolataIdle(host, idleBase, idleView)
		}
	}()
	checkout, err := os.OpenRoot(c.Root)
	if err != nil {
		return err
	}
	defer checkout.Close()
	ref, err := initLaunchGit(ctx, c, "symbolic-ref", "--quiet", "HEAD").Output()
	if err != nil {
		return errors.New("launch requires a checked-out branch")
	}
	slice, prompt, leaseFile := "chef", "", ""
	var lease initLease
	if role == "chef" {
		if c.Root != c.Worktree || string(ref) != "refs/heads/main\n" {
			return errors.New("launch the chef from the approved main checkout")
		}
		prompt = args[1]
	} else {
		slice = filepath.Base(c.Worktree)
		if c.Root == c.Worktree || string(ref) != "refs/heads/slice/"+slice+"\n" {
			return errors.New("launch a cook from its registered station branch")
		}
		admin, err := initGitPointer(filepath.Join(c.Worktree, ".git"), "gitdir: ")
		if err != nil || filepath.Dir(admin) != filepath.Join(c.Common, "worktrees") {
			return errors.New("station Git registration changed")
		}
		if chipolata && (c.Worktree != filepath.Join(c.Root, ".stations", slice) || filepath.Base(admin) != slice) {
			return errors.New("Chipolata requires the registered kitchen station")
		}
		leaseFile = filepath.Join(".git", "worktrees", filepath.Base(admin), "jstack-lease.json")
		if chipolata {
			if err := initChipolataDirs(checkout, filepath.Dir(leaseFile)); err != nil {
				return err
			}
		}
		lease, err = initCookLease(checkout, leaseFile, slice)
		if err != nil {
			return err
		}
		if chipolata && !initAllocationID.MatchString(lease.AllocationID) {
			return errors.New("Chipolata requires a station lease with an allocation ID; allocate the station again with jstack")
		}
		prompt = filepath.Join(".scratch/orchestration/sent", slice+".md")
	}
	if chipolata {
		if err := initChipolataDirs(checkout, filepath.Dir(prompt)); err != nil {
			return fmt.Errorf("read launch brief: %w", err)
		}
	}
	brief, err := initReadSmall(checkout, prompt)
	if err != nil {
		return fmt.Errorf("read launch brief: %w", err)
	}
	rawHead, err := initLaunchGit(ctx, c, "rev-parse", "--verify", "HEAD^{commit}").Output()
	head := strings.TrimSpace(string(rawHead))
	if err != nil || !initCommitID.MatchString(head) {
		return errors.New("launch requires a committed snapshot")
	}
	var chipHome, chipGit, checkFile string
	var checkBytes []byte
	var chipCheck initChipolataCheck
	socket := filepath.Join(host.Home, ".docker", "run", "docker.sock")
	if chipolata {
		if err := initChipolataNoPass(checkout, slice); err != nil {
			return err
		}
		checkFile = filepath.Join(".scratch/orchestration/sent", slice+"."+lease.AllocationID+".check.json")
		checkBytes, err = initReadSmall(checkout, checkFile)
		if err != nil || json.Unmarshal(checkBytes, &chipCheck) != nil || chipCheck.AllocationID != lease.AllocationID ||
			chipCheck.BriefHash != fmt.Sprintf("%x", sha256.Sum256(brief)) ||
			strings.TrimSpace(chipCheck.Source) == "" || len(chipCheck.Source) > 16<<10 || strings.IndexByte(chipCheck.Source, 0) >= 0 {
			return errors.New("Chipolata requires the TypeScript check approved with this station allocation; use open-cook to launch it")
		}
		chipHome, chipGit, err = initChipolataInstall(host, c.Root)
		if err != nil {
			return err
		}
	} else {
		socketInfo, err := os.Lstat(socket)
		if err != nil || socketInfo.Mode()&os.ModeSocket == 0 || socketInfo.Sys().(*syscall.Stat_t).Uid != grant.Owner {
			return errors.New("the checkout owner's local Docker Desktop socket is unavailable")
		}
	}
	// Lock in the host, not a writable guest path. The output is staged until
	// the current grant and exact lease have been checked again.
	station, err := os.OpenRoot(c.Worktree)
	if err != nil {
		return err
	}
	defer station.Close()
	if err := station.Mkdir(".scratch", 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	st, err := station.Lstat(".scratch")
	if err != nil || !st.IsDir() {
		return errors.New("the station .scratch must be a real directory")
	}
	lock, err := station.OpenFile(".scratch/jstack-session.lock", os.O_CREATE|os.O_WRONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("a managed session already holds this checkout or station")
	}
	stillCurrent := func() bool {
		g, err := initReadGrant(c, host.Grants, grant.Owner, grant.Program)
		if err != nil || g != grant {
			return false
		}
		if chipolata {
			if initChipolataDirs(checkout, filepath.Dir(prompt)) != nil ||
				initChipolataDirs(checkout, filepath.Dir(leaseFile)) != nil {
				return false
			}
			wantBrief, err := initReadSmall(checkout, prompt)
			if err != nil || !bytes.Equal(wantBrief, brief) {
				return false
			}
			wantCheck, err := initReadSmall(checkout, checkFile)
			if err != nil || !bytes.Equal(wantCheck, checkBytes) {
				return false
			}
		}
		if leaseFile != "" {
			now, err := initCookLease(checkout, leaseFile, slice)
			return err == nil && now == lease
		}
		return true
	}
	if !stillCurrent() {
		return errors.New("approval or lease changed before launch")
	}
	watchDone := make(chan struct{})
	defer func() { stop(); <-watchDone }()
	go func() {
		defer close(watchDone)
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if !stillCurrent() {
					stop()
					return
				}
			}
		}
	}()
	const active = ".scratch/jstack-session.pid"
	ready := false
	defer func() {
		if ready {
			station.Remove(active)
		}
	}()
	markReady := func() error {
		if !stillCurrent() {
			return errors.New("approval or lease changed before the managed session started")
		}
		tmp := ".scratch/.jstack-session-" + rand.Text()
		f, err := station.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		defer station.Remove(tmp)
		_, err = fmt.Fprintln(f, os.Getpid())
		if err := errors.Join(err, f.Close()); err != nil {
			return err
		}
		if err := station.Rename(tmp, active); err != nil {
			return err
		}
		ready = true
		return nil
	}
	if chipolata {
		input := initChipolataRequest{
			Version: 1,
			Root:    c.Root, Slice: slice, Holder: lease.Holder, Card: lease.Card, AllocationID: lease.AllocationID,
			Brief: string(brief), Check: chipCheck.Source, Model: grant.Model, Head: head, Git: chipGit, NativeDir: filepath.Dir(host.Executable),
		}
		if managed != nil {
			if err := managed.validate(ctx, c, chipHome, lease, input); err != nil {
				return err
			}
		}
		ready := func() error {
			if err := initChipolataNoPass(checkout, slice); err != nil {
				return err
			}
			return markReady()
		}
		admit := func() bool {
			return stillCurrent() && initChipolataNoPass(checkout, slice) == nil &&
				(managed == nil || managed.validate(ctx, c, chipHome, lease, input) == nil)
		}
		view, err := initRunChipolata(ctx, c, host, chipHome, input, admit, ready,
			func(record initChipolataCompletion, childErr error) error {
				return initRetireChipolata(ctx, c, checkout, host, chipHome, lease, input, record, stillCurrent, childErr, managed)
			})
		if err != nil {
			if !stillCurrent() && errors.Is(err, errChipolataNoCompletion) {
				return errors.New("approval or assignment changed; review the station before resuming")
			}
			// Only the broker decides the public cook status (0 or 3).
			return fmt.Errorf("%v", err)
		}
		if keepOpen {
			if view == nil {
				fmt.Fprintln(os.Stderr, "Handed in and retired; final screen unavailable.")
			} else {
				idleBase, idleView = chipHome, view
			}
		}
		return nil
	}
	archive, err := os.CreateTemp("", "jstack-snapshot-")
	if err != nil {
		return err
	}
	defer os.Remove(archive.Name())
	defer archive.Close()
	if err := initArchive(ctx, archive, c, head, brief); err != nil {
		return err
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		return err
	}
	stage := filepath.Join(".scratch", ".jstack-result-"+rand.Text())
	result, err := station.OpenFile(stage, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer station.Remove(stage)
	defer result.Close()
	tty := exec.Command("/bin/test", "-t", "0")
	tty.Stdin = os.Stdin
	vm := initVMRun{Context: ctx, Socket: socket, Image: grant.Image, Archive: archive,
		Args:     []string{"/usr/local/bin/bun", "--no-env-file", "/opt/jstack/session.ts", role, grant.Model},
		Provider: &initProvider{Executable: host.OMP, Home: host.Home, Model: grant.Model},
		Input:    os.Stdin, Output: os.Stdout, Errors: os.Stderr,
		Result: &initPatchSink{w: result, left: 16 << 20}, TTY: tty.Run() == nil, Ready: markReady}
	if err := initRunVM(vm); err != nil {
		if !stillCurrent() {
			return errors.New("approval or lease was revoked; no handoff was kept")
		}
		return err
	}
	// Publish on the same side of revocation as the final approval check.
	lockApproval, err := initCheckoutLock(c, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer lockApproval.Close()
	if !stillCurrent() {
		return errors.New("approval or lease changed; no handoff was kept")
	}
	current, err := initLaunchGit(ctx, c, "rev-parse", "--verify", "HEAD^{commit}").Output()
	if err != nil || string(current) != string(rawHead) {
		return errors.New("the checkout moved; no handoff was kept")
	}
	info, err := result.Stat()
	if err != nil {
		return err
	}
	if info.Size() == 0 {
		fmt.Println("No changes to hand off.")
		return nil
	}
	name := filepath.Join(".scratch", "handoff-"+head+"-"+rand.Text()+".patch")
	if err := station.Link(stage, name); err != nil {
		return err
	}
	fmt.Println("Review the guest patch before applying:", filepath.Join(c.Worktree, name))
	return nil
}
