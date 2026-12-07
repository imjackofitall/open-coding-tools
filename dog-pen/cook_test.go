package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"testing"
	"time"
)

func TestPEN_8BrokerFenceSurvivesGuardianExit(t *testing.T) {
	const fixtureRoot = "PEN_BROKER_FENCE_FIXTURE_ROOT"
	if root := os.Getenv(fixtureRoot); root != "" {
		fence, err := brokerFence(root)
		if err != nil {
			t.Fatal(err)
		}
		defer fence.Close()
		control := os.NewFile(3, "broker lifetime input")
		defer control.Close()
		broker := exec.Command("/bin/cat")
		broker.Stdin = control
		broker.ExtraFiles = []*os.File{fence}
		if err := broker.Start(); err != nil {
			t.Fatal(err)
		}
		fmt.Println("broker started")
		if err := broker.Wait(); err != nil {
			t.Fatal(err)
		}
		return
	}
	f := newFixture(t)
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	defer writer.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	guardian := exec.CommandContext(ctx, f.self, "-test.run=^TestPEN_8BrokerFenceSurvivesGuardianExit$")
	guardian.Env = append(os.Environ(), fixtureRoot+"="+f.root)
	guardian.ExtraFiles = []*os.File{reader}
	out, err := guardian.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := guardian.Start(); err != nil {
		t.Fatal(err)
	}
	reader.Close()
	ready, err := bufio.NewReader(out).ReadString('\n')
	kill := guardian.Process.Kill()
	_ = guardian.Wait()
	if err != nil || ready != "broker started\n" || kill != nil {
		t.Fatalf("fixture did not start the broker and kill only its guardian: %q %v %v", ready, err, kill)
	}
	upgrade, _, err := openDirectory(f.root)
	if err != nil {
		t.Fatal(err)
	}
	defer upgrade.Close()
	exclusive := func() error { return syscall.Flock(int(upgrade.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) }
	if err := exclusive(); !errors.Is(err, syscall.EWOULDBLOCK) {
		t.Fatalf("replacement was not excluded by the still-live broker: %v", err)
	}
	writer.Close()
	f.until(func() bool { return exclusive() == nil }, "replacement remained blocked after broker exit")
}

func TestPEN_9BrokerWitnessRequiresDirectChildInGuardianGroup(t *testing.T) {
	const guardianMode = "PEN_BROKER_WITNESS_TEST_GUARDIAN"
	if os.Getenv(guardianMode) == "1" {
		boot, err := bootIdentity()
		if err != nil {
			t.Fatal(err)
		}
		anchor, ok := observeAnchor(boot, os.Getpid())
		if !ok {
			t.Fatal("not a verified session leader")
		}
		for _, separateGroup := range []bool{false, true} {
			child := exec.Command("/bin/cat")
			child.SysProcAttr = &syscall.SysProcAttr{Setpgid: separateGroup}
			input, err := child.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := child.Start(); err != nil {
				input.Close()
				t.Fatal(err)
			}
			id := observeBroker(anchor, child.Process.Pid)
			input.Close()
			if err := child.Wait(); err != nil {
				t.Fatal(err)
			}
			if separateGroup && id != nil {
				t.Fatalf("accepted a child outside the guardian group: %+v", id)
			}
			if !separateGroup && (id == nil || id.PID != child.Process.Pid || id.Boot != boot || id.Started < anchor.Started) {
				t.Fatalf("missing direct broker identity: %+v", id)
			}
			if after := observeBroker(anchor, child.Process.Pid); after != nil {
				t.Fatalf("accepted a reaped broker: %+v", after)
			}
		}
		return
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	guardian := exec.CommandContext(ctx, self, "-test.run=^TestPEN_9BrokerWitnessRequiresDirectChildInGuardianGroup$")
	guardian.Env = append(os.Environ(), guardianMode+"=1")
	guardian.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if out, err := guardian.CombinedOutput(); err != nil {
		t.Fatalf("isolated Darwin guardian: %v\n%s", err, out)
	}
}
