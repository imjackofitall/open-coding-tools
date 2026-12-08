package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	if len(os.Args) > 1 && !strings.HasPrefix(os.Args[1], "-") {
		main()
		return
	}
	os.Exit(m.Run())
}

type fixture struct {
	t               *testing.T
	root, cwd, self string
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cwd := filepath.Join(root, "work")
	if err := os.Mkdir(cwd, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return fixture{t, root, cwd, self}
}

func (f fixture) cmd(command string, args ...string) *exec.Cmd {
	return exec.Command(f.self, append([]string{command, f.root}, args...)...)
}

func (f fixture) do(command string, args ...string) []byte {
	f.t.Helper()
	out, err := f.cmd(command, args...).CombinedOutput()
	if err != nil {
		f.t.Fatalf("%s %v: %v\n%s", command, args, err, out)
	}
	return out
}

func (f fixture) refuses(reason, command string, args ...string) {
	f.t.Helper()
	out, err := f.cmd(command, args...).CombinedOutput()
	if err == nil || !strings.Contains(string(out), reason) {
		f.t.Fatalf("expected %s to refuse %q: %v\n%s", command, reason, err, out)
	}
}

func (f fixture) run(command string, args ...string) observed {
	f.t.Helper()
	return decodeRun(f.t, f.do(command, args...))
}

func decodeRun(t *testing.T, data []byte) observed {
	t.Helper()
	var r observed
	if err := json.Unmarshal(data, &r); err != nil {
		t.Fatalf("decode run: %v\n%s", err, data)
	}
	return r
}

func (f fixture) mark(name string) {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.cwd, name), nil, 0600); err != nil {
		f.t.Fatal(err)
	}
}

func (f fixture) text(name string) string {
	f.t.Helper()
	b, err := os.ReadFile(filepath.Join(f.cwd, name))
	if err != nil && !os.IsNotExist(err) {
		f.t.Fatal(err)
	}
	return string(b)
}

func (f fixture) plan(project, script string) {
	f.t.Helper()
	f.do("register", project, "chiperus", f.cwd, "/bin/sh", "-c", script)
}

func (f fixture) state(id, state string) observed {
	f.t.Helper()
	var r observed
	f.until(func() bool {
		r = f.run("status", id)
		return r.State == state
	}, "run %s did not reach %s", id, state)
	return r
}

func (f fixture) until(test func() bool, message string, args ...any) {
	f.t.Helper()
	end := time.Now().Add(3 * time.Second)
	for !test() {
		if time.Now().After(end) {
			f.t.Fatalf(message, args...)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func (f fixture) concurrent(n int, command string, args ...string) [][]byte {
	f.t.Helper()
	type result struct {
		out []byte
		err error
	}
	done := make(chan result, n)
	for range n {
		go func() {
			out, err := f.cmd(command, args...).CombinedOutput()
			done <- result{out, err}
		}()
	}
	out := make([][]byte, n)
	for i := range n {
		res := <-done
		if res.err != nil {
			f.t.Fatalf("concurrent %s: %v\n%s", command, res.err, res.out)
		}
		out[i] = res.out
	}
	return out
}

func TestPEN_5ExclusiveClaimAndQueuedDispatchAfterExit(t *testing.T) {
	f := newFixture(t)
	f.plan("one", `echo "$PLAY_PEN_INPUT" >> starts; while [ ! -f release ]; do /bin/sleep 0.02; done`)
	t.Cleanup(func() { f.mark("release") })
	results := f.concurrent(6, "submit", "one", "chiperus", "refs/heads/main:one", "first")
	id := decodeRun(t, results[0]).ID
	for _, data := range results {
		if r := decodeRun(t, data); r.ID != id || r.State != "admitted" {
			t.Fatalf("different admission: %+v", r)
		}
	}
	// Every reconcile is a fresh OS process and no launcher remains to own the workload.
	f.concurrent(4, "reconcile")
	live := f.state(id, "running")
	f.until(func() bool { return f.text("starts") == "first\n" }, "expected one first launch")
	if live.Anchor == nil || live.Anchor.Boot == "" || live.Anchor.Started == 0 || live.Anchor.PID <= 1 {
		t.Fatalf("missing kernel identity: %+v", live)
	}
	next := f.run("submit", "one", "chiperus", "refs/heads/main:two", "second")
	f.do("reconcile")
	if r := f.run("status", next.ID); r.State != "queued" {
		t.Fatalf("second operation did not wait: %+v", r)
	}
	f.mark("release")
	exit := f.state(id, "exited")
	if exit.Code == nil || *exit.Code != 0 {
		t.Fatalf("missing workload exit status: %+v", exit)
	}
	if replay := f.run("submit", "one", "chiperus", "refs/heads/main:one", "first"); replay.ID != id || replay.State != "exited" {
		t.Fatalf("did not replay saved exit: %+v", replay)
	}
	f.refuses("different immutable request", "submit", "one", "chiperus", "refs/heads/main:one", "replacement")
	f.state(next.ID, "exited")
	if starts := f.text("starts"); starts != "first\nsecond\n" {
		t.Fatalf("wrong number or order of workload starts: %q", starts)
	}
}

func TestCurrentRegistrationAtSpawn(t *testing.T) {
	f := newFixture(t)
	f.refuses("no current launch registration", "submit", "unknown", "chiperus", "wake", "")
	f.refuses("needs current jstack admission and allocation", "register", "one", "chipolata", f.cwd, "/bin/sh")
	f.plan("one", `echo unsafe >> starts`)
	old := f.run("submit", "one", "chiperus", "old", "")
	f.do("revoke", "one", "chiperus")
	f.do("reconcile")
	if r := f.run("status", old.ID); r.State != "not-started" || !strings.Contains(r.Evidence, "no current launch registration") {
		t.Fatalf("recovered admission ignored revocation: %+v", r)
	}
	exe := filepath.Join(f.cwd, "exec")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\necho unsafe >> starts\n"), 0700); err != nil {
		t.Fatal(err)
	}
	f.do("register", "one", "chiperus", f.cwd, exe)
	changed := f.run("submit", "one", "chiperus", "changed", "")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\necho replacement >> starts\n"), 0700); err != nil {
		t.Fatal(err)
	}
	f.do("reconcile")
	if r := f.run("status", changed.ID); r.State != "not-started" || r.Evidence != "registered executable changed" {
		t.Fatalf("changed executable was not refused: %+v", r)
	}
	if starts := f.text("starts"); starts != "" {
		t.Fatalf("a refused workload ran: %q", starts)
	}
}

func TestRestartResumesStopAndWaitsForOrphan(t *testing.T) {
	f := newFixture(t)
	f.plan("one", `trap 'echo gone > leader; exit 18' TERM
		/bin/sh -c 'trap "" TERM; echo ready > child; while [ ! -f release ]; do /bin/sleep 0.03; done' &
		while [ ! -f child ]; do /bin/sleep 0.02; done
		echo ready > ready
		wait`)
	t.Cleanup(func() { f.mark("release") })
	r := f.run("submit", "one", "chiperus", "wake", "")
	f.do("reconcile")
	live := f.state(r.ID, "running")
	f.until(func() bool { return f.text("ready") == "ready\n" }, "child and leader did not start")
	pid := live.Anchor.PID
	if err := syscall.Kill(pid, syscall.SIGSTOP); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGCONT) })
	if r := f.run("stop", r.ID); r.State != "stopping" || !r.Stop {
		t.Fatalf("stop intent not saved: %+v", r)
	}
	f.do("reconcile")
	if f.text("leader") != "" {
		t.Fatal("stop was delivered even though its guardian was suspended")
	}
	if err := syscall.Kill(pid, syscall.SIGCONT); err != nil {
		t.Fatal(err)
	}
	f.until(func() bool { return f.text("leader") == "gone\n" }, "recovered guardian did not deliver stop")
	next := f.run("submit", "one", "chiperus", "next", "")
	f.do("reconcile")
	if v := f.run("status", r.ID); v.State != "stopping" || !v.Stop || v.Code != nil {
		t.Fatalf("leader exit was mistaken for group exit: %+v", v)
	}
	if v := f.run("status", next.ID); v.State != "queued" {
		t.Fatalf("stopping run lost its slot: %+v", v)
	}
	f.mark("release")
	if v := f.state(r.ID, "exited"); v.Code == nil || *v.Code != 18 || !v.Stop {
		t.Fatalf("workload exit or stop intent not retained: %+v", v)
	}
	f.state(next.ID, "exited")
}

func TestUnknownIdentityHoldsOnlyItsOwnSlot(t *testing.T) {
	f := newFixture(t)
	// The workload reports its PID on fd 4, then closes its copy so the pipe tracks only the guardian.
	f.plan("one", `echo one >> starts; echo $$ >&4; exec 4>&-; while [ ! -f release ]; do /bin/sleep 0.03; done`)
	f.plan("other", `echo other >> starts`)
	t.Cleanup(func() { f.mark("release") })
	first := f.run("submit", "one", "chiperus", "first", "")
	held, report, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	// Fd 3 carries the guardian's launch claim, so the test's pipe rides on fd 4.
	// Play Pen's children inherit it like any open descriptor, so EOF means every holder has died.
	crash := f.cmd("reconcile")
	crash.Env = append(os.Environ(), crashAt+"=workload-started")
	crash.ExtraFiles = []*os.File{nil, report}
	out, err := crash.CombinedOutput()
	report.Close()
	if err != nil {
		t.Fatalf("reconcile: %v\n%s", err, out)
	}
	reported, gone := make(chan int, 1), make(chan error, 1)
	go func() {
		in := bufio.NewReader(held)
		var pid int
		line, err := in.ReadString('\n')
		if _, scan := fmt.Sscan(line, &pid); err == nil && scan == nil {
			reported <- pid
		}
		_, err = io.Copy(io.Discard, in)
		gone <- err
	}()
	// The watchdog only fails the test. The guardian must die by its own crash point.
	deadline := time.After(3 * time.Second)
	var workload int
	select {
	case workload = <-reported:
	case <-deadline:
		t.Fatal("first workload did not report its PID")
	}
	// The workload stays in the guardian's group, so its group ID names the guardian.
	guardian, err := syscall.Getpgid(workload)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = syscall.Kill(-guardian, syscall.SIGKILL) })
	select {
	case err := <-gone:
		if err != nil {
			t.Fatal(err)
		}
	case <-deadline:
		t.Fatalf("guardian %d survived its crash point", guardian)
	}
	s, err := openStore(f.root)
	if err != nil {
		t.Fatal(err)
	}
	if cut, err := s.readRun(first.ID); err != nil || cut.Phase != "spawn-intent" || cut.Anchor != nil || cut.ClaimBoot != s.boot || cut.Stop {
		t.Fatalf("crash did not leave an unanchored spawn claim: %+v %v", cut, err)
	}
	if v := f.run("stop", first.ID); v.State != "unknown" || !v.Stop {
		t.Fatalf("unanchored spawn was not kept unknown: %+v", v)
	}
	if v := f.run("submit", "one", "chiperus", "first", ""); v.ID != first.ID || v.State != "unknown" || !v.Stop {
		t.Fatalf("ambiguous spawn was not replayed as unknown: %+v", v)
	}
	next := f.run("submit", "one", "chiperus", "next", "")
	other := f.run("submit", "other", "chiperus", "next", "")
	f.concurrent(2, "reconcile")
	f.state(other.ID, "exited")
	if v := f.run("status", next.ID); v.State != "queued" {
		t.Fatalf("ambiguous spawn released its slot: %+v", v)
	}
	if starts := f.text("starts"); starts != "one\nother\n" {
		t.Fatalf("unknown run was relaunched or unrelated project stalled: %q", starts)
	}
	// Without a saved identity Play Pen has nothing it may signal, so the orphan must still run.
	if err := syscall.Kill(workload, 0); err != nil {
		t.Fatal(fmt.Errorf("orphaned workload did not survive: %w", err))
	}
}

func TestRecycledPIDIsNotSignalled(t *testing.T) {
	f := newFixture(t)
	f.plan("one", `echo one >> starts`)
	first := f.run("submit", "one", "chiperus", "first", "")
	stranger := exec.Command("/bin/sleep", "30")
	stranger.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := stranger.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = stranger.Process.Kill(); _ = stranger.Wait() })
	s, err := openStore(f.root)
	if err != nil {
		t.Fatal(err)
	}
	now, ok := observeAnchor(s.boot, stranger.Process.Pid)
	if !ok {
		t.Fatal("unrelated process is not a session leader")
	}
	// Hand-written record of a recycled PID, not a crash: the saved guardian started a second
	// before the unrelated session leader that now holds its PID.
	saved := now
	saved.Started--
	r, err := s.readRun(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	r.Phase, r.ClaimBoot, r.Anchor, r.Evidence = "running", s.boot, &saved, "Darwin session leader corroborated"
	if err := s.saveRun(r); err != nil {
		t.Fatal(err)
	}
	if v := f.run("stop", first.ID); v.State != "unknown" || !v.Stop {
		t.Fatalf("unverified anchor accepted: %+v", v)
	}
	next := f.run("submit", "one", "chiperus", "next", "")
	f.do("reconcile")
	if v := f.run("status", next.ID); v.State != "queued" {
		t.Fatalf("unverified run released its slot: %+v", v)
	}
	if starts := f.text("starts"); starts != "" {
		t.Fatalf("a run started while the unverified run held the slot: %q", starts)
	}
	if after, ok := observeAnchor(s.boot, stranger.Process.Pid); !ok || after != now {
		t.Fatal("stop signalled the unrelated process that now holds the saved PID")
	}
}

func TestPEN_1PreparedLaunchUsesPinnedExecutableAndDirectory(t *testing.T) {
	f := newFixture(t)
	old, err := os.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	defer old.Chdir()
	exe := filepath.Join(f.cwd, "exec")
	write := func(path, body string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0700); err != nil {
			t.Fatal(err)
		}
	}
	write(exe, "#!/bin/sh\ncat marker\n")
	write(filepath.Join(f.cwd, "marker"), "pinned\n")
	f.do("register", "one", "chiperus", f.cwd, exe)
	s, err := openStore(f.root)
	if err != nil {
		t.Fatal(err)
	}
	g, err := s.grant(request{Project: "one", Role: "chiperus"})
	if err != nil {
		t.Fatal(err)
	}
	dir, program, err := s.pinWork(g)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	defer os.Remove(program)

	// Change both original names after the actual preparation boundary.
	if err := os.Rename(f.cwd, f.cwd+"-original"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(f.cwd, 0700); err != nil {
		t.Fatal(err)
	}
	write(exe, "#!/bin/sh\nprintf 'replacement executable\\n'\n")
	write(filepath.Join(f.cwd, "marker"), "replacement directory\n")
	if err := dir.Chdir(); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(program).CombinedOutput(); err != nil || string(out) != "pinned\n" {
		t.Fatalf("launch reopened a replaced path: %v %q", err, out)
	}
}

func TestPEN_1ExecutesOnlyTheReadOnlySystemBinInPlace(t *testing.T) {
	f := newFixture(t)
	const shell = "/bin/sh"
	if !systemProgram(shell) || systemProgram("/usr/libexec/PlistBuddy") {
		t.Fatal("in-place execution did not restrict paths to the read-only system bin directories")
	}
	fi, err := os.Stat("/usr/libexec/PlistBuddy")
	if err != nil || fi.Sys().(*syscall.Stat_t).Uid != 0 {
		t.Fatal("negative control is not a root-owned platform executable")
	}
	f.plan("one", `echo system > starts`)
	r := f.run("submit", "one", "chiperus", "wake", "")
	f.do("reconcile")
	exit := f.state(r.ID, "exited")
	if exit.Code == nil || *exit.Code != 0 || f.text("starts") != "system\n" {
		t.Fatalf("trusted platform binary did not execute: %+v", exit)
	}
}

func TestPEN_2PriorBootClaimReleasesSlotWithoutInventingExit(t *testing.T) {
	f := newFixture(t)
	f.plan("one", `echo "$PLAY_PEN_INPUT" >> starts`)
	r := f.run("submit", "one", "chiperus", "first", "first")
	s, err := openStore(f.root)
	if err != nil {
		t.Fatal(err)
	}
	cut := r.run
	cut.Phase, cut.ClaimBoot, cut.Stop = "spawn-intent", "11111111-1111-1111-1111-111111111111", true
	if err := s.saveRun(cut); err != nil {
		t.Fatal(err)
	}
	next := f.run("submit", "one", "chiperus", "next", "next")
	f.do("reconcile")
	f.state(next.ID, "exited")
	replay := f.run("submit", "one", "chiperus", "first", "first")
	if replay.ID != r.ID || replay.State != "unknown" || replay.Phase != "retired" ||
		replay.Code != nil || replay.Signal != 0 || !replay.Stop || !strings.Contains(replay.Evidence, "no former process remains") {
		t.Fatalf("old boot was treated as a retry or observed exit: %+v", replay)
	}
	if launches := f.text("starts"); launches != "next\n" {
		t.Fatalf("old boot claim relaunched or retained the slot: %q", launches)
	}
}
