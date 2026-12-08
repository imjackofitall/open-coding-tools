package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestPEN_6TerminalCarriesInputAndSizeToControllingTTY(t *testing.T) {
	stty := func(tty *os.File, args ...string) string {
		cmd := exec.Command("/bin/stty", args...)
		cmd.Stdin = tty
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("stty %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	const relayMode = "PEN_TEST_CONTROLLING_RELAY"
	if os.Getenv(relayMode) == "1" {
		outer, err := foregroundTTY()
		if err != nil {
			t.Fatal(err)
		}
		defer outer.Close()
		master := os.NewFile(3, "cook PTY master")
		defer master.Close()
		saved := stty(outer, "-g")
		if err := relayPTY(outer, master); err != nil {
			t.Fatal(err)
		}
		if got := stty(outer, "-g"); got != saved {
			t.Fatal("foreground terminal settings were not restored")
		}
		return
	}
	f := newFixture(t)
	f.plan("terminal", `set -eu
		test -t 1
		/bin/stty -echo </dev/tty
		/bin/stty size </dev/tty
		IFS= read -r line </dev/tty
		printf 'received:%s\n' "$line"`)
	r := f.run("submit", "terminal", "chiperus", "terminal-proof", "")
	outerMaster, outerSlave, err := openPTY()
	if err != nil {
		t.Fatal(err)
	}
	defer outerMaster.Close()
	defer outerSlave.Close()
	master, slave, err := openPTY()
	if err != nil {
		t.Fatal(err)
	}
	defer master.Close()
	defer slave.Close()
	stty(outerSlave, "rows", "31", "cols", "103")
	if err := sizePTY(outerSlave, master); err != nil {
		t.Fatal(err)
	}
	waiting := startPTYFixture(f, r.run, slave)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	relayer := exec.CommandContext(ctx, f.self, "-test.run=^TestPEN_6TerminalCarriesInputAndSizeToControllingTTY$")
	relayer.Env = append(os.Environ(), relayMode+"=1")
	relayer.ExtraFiles = []*os.File{master}
	attachPTY(relayer, outerSlave)
	if err := relayer.Start(); err != nil {
		t.Fatal(err)
	}
	relay := make(chan error, 1)
	go func() { relay <- relayer.Wait() }()
	if err := outerMaster.SetReadDeadline(time.Now().Add(4 * time.Second)); err != nil {
		t.Fatal(err)
	}
	reader := bufio.NewReader(outerMaster)
	line := func(want string) {
		got, err := reader.ReadString('\n')
		if err != nil || strings.TrimSpace(got) != want {
			t.Fatalf("wanted %q, got %q: %v", want, got, err)
		}
	}
	line("31 103")
	stty(outerSlave, "rows", "42", "cols", "119")
	if err := relayer.Process.Signal(syscall.SIGWINCH); err != nil {
		t.Fatal(err)
	}
	f.until(func() bool { return stty(master, "size") == "42 119" }, "guardian PTY did not resize")
	if _, err := outerMaster.WriteString("key input\n"); err != nil {
		t.Fatal(err)
	}
	line("received:key input")
	// A terminal keeps draining output while its foreground session exits.
	go io.Copy(io.Discard, reader)
	select {
	case err := <-waiting:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("guardian did not reap the workload after later input")
	}
	select {
	case err := <-relay:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("relay did not return after the controlling session exited")
	}
	if ended := f.state(r.ID, "exited"); ended.Code == nil || *ended.Code != 0 {
		t.Fatalf("guardian did not record clean exit: %+v", ended)
	}
}

func startPTYFixture(f fixture, r run, slave *os.File) chan error {
	f.t.Helper()
	s, err := openStore(f.root)
	if err != nil {
		f.t.Fatal(err)
	}
	lock, err := s.lock()
	if err != nil {
		f.t.Fatal(err)
	}
	cmd, err := s.startGuardian(&r, slave)
	lock.Close()
	if err != nil || cmd == nil {
		f.t.Fatalf("start guardian: %+v: %v", r, err)
	}
	slave.Close()
	waiting := make(chan error, 1)
	go func() { waiting <- cmd.Wait() }()
	f.t.Cleanup(func() { f.run("stop", r.ID) })
	return waiting
}

func TestPEN_7PTYHangupStopsAndReaps(t *testing.T) {
	f := newFixture(t)
	f.plan("terminal", `trap '' HUP
		trap 'echo stopped > stopped; exit 0' TERM
		echo ready > ready
		while :; do /bin/sleep 0.02; done`)
	r := f.run("submit", "terminal", "chiperus", "terminal-hangup", "")
	master, slave, err := openPTY()
	if err != nil {
		t.Fatal(err)
	}
	defer master.Close()
	defer slave.Close()
	waiting := startPTYFixture(f, r.run, slave)
	f.state(r.ID, "running")
	f.until(func() bool { return f.text("ready") == "ready\n" }, "worker did not start")
	master.Close()
	ended := f.state(r.ID, "exited")
	if !ended.Stop || f.text("stopped") != "stopped\n" {
		t.Fatalf("master disconnect did not persist stop and reap the HUP-ignoring workload: %+v", ended)
	}
	if err := <-waiting; err != nil {
		t.Fatal(err)
	}
}

func TestPEN_7FailedRunningWriteKeepsGuardianUntilReaped(t *testing.T) {
	const child = "PEN_TEST_PERSIST_FAILURE"
	if os.Getenv(child) == "1" {
		boot, err := bootIdentity()
		if err != nil {
			t.Fatal(err)
		}
		anchor, ok := observeAnchor(boot, os.Getpid())
		if !ok {
			t.Fatal("fixture must own an isolated process group")
		}
		term := make(chan os.Signal, 1)
		signal.Notify(term, syscall.SIGTERM)
		defer signal.Stop(term)
		s := store{root: filepath.Join(t.TempDir(), "not-a-directory"), boot: boot}
		if err := os.WriteFile(s.root, nil, 0600); err != nil {
			t.Fatal(err)
		}
		r := run{ID: strings.Repeat("b", 64), Phase: "running", ClaimBoot: boot, Anchor: &anchor}
		work := exec.Command("/bin/sleep", "20")
		if err := work.Start(); err != nil {
			t.Fatal(err)
		}
		writeErr := s.saveRun(r)
		if writeErr == nil {
			t.Fatal("invalid state directory accepted the running write")
		}
		if err := s.waitWorker(r, work, writeErr, term); !errors.Is(err, writeErr) || work.ProcessState == nil || !aloneInGroup() {
			t.Fatalf("post-spawn failure lost the original error or left a worker: %v", err)
		}
		return
	}
	master, slave, err := openPTY()
	if err != nil {
		t.Fatal(err)
	}
	defer master.Close()
	defer slave.Close()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, self, "-test.run=^TestPEN_7FailedRunningWriteKeepsGuardianUntilReaped$")
	cmd.Env = append(os.Environ(), child+"=1")
	attachPTY(cmd, slave)
	cmd.Stdout, cmd.Stderr = nil, nil
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("isolated post-spawn write failure: %v: %s", err, out)
	}
}

func TestPEN_6WithoutTTYDoesNotAdmitCook(t *testing.T) {
	f := newFixture(t)
	req := request{"project", "chipolata", "12345678-1234-1234-1234-123456789abc", strings.Repeat("a", 64)}
	cmd := f.cmd("cook", req.Input, req.Project, req.Operation)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if out, err := cmd.CombinedOutput(); err == nil || !strings.Contains(string(out), "foreground terminal") {
		t.Fatalf("no-terminal cook not refused: %v: %s", err, out)
	}
	f.refuses("no such file", "status", req.id())
}

func TestPEN_6ReplayDoesNotStartAnotherCook(t *testing.T) {
	f := newFixture(t)
	s, err := openStore(f.root)
	if err != nil {
		t.Fatal(err)
	}
	leader := exec.Command("/bin/sleep", "10")
	leader.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := leader.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = leader.Process.Kill()
		_ = leader.Wait()
	})
	anchor, ok := observeAnchor(s.boot, leader.Process.Pid)
	if !ok {
		t.Fatal("fixture needs a real Darwin session leader")
	}
	req := request{"project", "chipolata", "fa123678-1234-1234-1234-123456789abc", strings.Repeat("a", 64)}
	r := run{ID: req.id(), Request: req, Phase: "running", ClaimBoot: s.boot, Anchor: &anchor}
	if err := s.saveRun(r); err != nil {
		t.Fatal(err)
	}
	line, err := replayCook(f, req)
	if err != nil {
		t.Fatal(err)
	}
	saved := decodeRun(t, line)
	if saved.ID != r.ID || saved.State != "running" || saved.Anchor == nil || *saved.Anchor != anchor {
		t.Fatalf("replay did not return the original live process: %+v", saved)
	}
	code := 3
	r.Phase, r.Code = "exited", &code
	if err := s.saveRun(r); err != nil {
		t.Fatal(err)
	}
	line, err = replayCook(f, req)
	if err == nil || !strings.Contains(string(line), "cook "+r.ID+" is exited") {
		t.Fatalf("replay turned the non-zero worker exit into success: %v %s", err, line)
	}
}

func replayCook(f fixture, req request) ([]byte, error) {
	f.t.Helper()
	master, slave, err := openPTY()
	if err != nil {
		f.t.Fatal(err)
	}
	defer master.Close()
	defer slave.Close()
	cmd := f.cmd("cook", req.Input, req.Project, req.Operation)
	attachPTY(cmd, slave)
	if err := cmd.Start(); err != nil {
		f.t.Fatal(err)
	}
	slave.Close()
	if err := master.SetReadDeadline(time.Now().Add(4 * time.Second)); err != nil {
		f.t.Fatal(err)
	}
	line, err := bufio.NewReader(master).ReadBytes('\n')
	master.Close()
	return line, errors.Join(err, cmd.Wait())
}
