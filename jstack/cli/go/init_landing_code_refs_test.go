package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func initTestCodePins(t *testing.T) (initCheckout, initCodeRefPins) {
	t.Helper()
	c, _, r, _ := initRefTestFixture(t)
	return c, initCodeRefPins{
		Planning:    initCodeRefPin{"refs/heads/slice/ud4", r.Candidate},
		Integration: initCodeRefPin{r.IntegrationRef, r.Base},
	}
}

func initTestCodePinBlocked(t *testing.T, c initCheckout, pin initCodeRefPin, to string) {
	t.Helper()
	out, err := initLandingRefGit(t.Context(), c, "update-ref", "--no-deref", pin.Ref, to, pin.SHA).CombinedOutput()
	if err == nil || !strings.Contains(string(out), "cannot lock ref") {
		t.Fatalf("competing Git writer was not blocked by the prepared pin: %v\n%s", err, out)
	}
}

func TestCodeRefsKeepBothPinsThroughCallback(t *testing.T) {
	c, pins := initTestCodePins(t)
	before := initRefTestGit(t, c, "show-ref", "--heads")
	reflog := initRefTestGit(t, c, "reflog", "show", "--all", "--format=%H %gs")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	writerErr := errors.New("plans writer refused")
	err := initWithCodeRefsLocked(ctx, c, pins, func(initCodeRefHold) error {
		cancel()
		initTestCodePinBlocked(t, c, pins.Planning, pins.Integration.SHA)
		initTestCodePinBlocked(t, c, pins.Integration, pins.Planning.SHA)
		return writerErr
	})
	if !errors.Is(err, writerErr) || initRefTestGit(t, c, "show-ref", "--heads") != before ||
		initRefTestGit(t, c, "reflog", "show", "--all", "--format=%H %gs") != reflog {
		t.Fatalf("verify-only callback changed refs or lost the writer result: %v", err)
	}
	initRefTestGit(t, c, "update-ref", pins.Planning.Ref, pins.Integration.SHA, pins.Planning.SHA)
	initRefTestGit(t, c, "update-ref", pins.Integration.Ref, pins.Planning.SHA, pins.Integration.SHA)
}

func TestCodeRefsRejectStaleSymbolicAndConflictingPins(t *testing.T) {
	c, pins := initTestCodePins(t)
	refuse := func(p initCodeRefPins) {
		t.Helper()
		if err := initWithCodeRefsLocked(t.Context(), c, p, func(initCodeRefHold) error {
			t.Fatal("callback ran without verified pins")
			return nil
		}); err == nil {
			t.Fatal("unverified code pins succeeded")
		}
	}
	stale := pins
	stale.Integration.SHA = pins.Planning.SHA
	refuse(stale)
	conflict := pins
	conflict.Planning.Ref = pins.Integration.Ref
	refuse(conflict)
	malformed := pins
	malformed.Planning.Ref = "refs/heads/invalid ref"
	refuse(malformed)
	initRefTestGit(t, c, "symbolic-ref", "refs/heads/alias", pins.Integration.Ref)
	alias := pins
	alias.Planning = initCodeRefPin{"refs/heads/alias", pins.Integration.SHA}
	refuse(alias)
	if err := initWithCodeRefsLocked(t.Context(), c, initCodeRefPins{pins.Integration, pins.Integration}, func(initCodeRefHold) error {
		initTestCodePinBlocked(t, c, pins.Integration, pins.Planning.SHA)
		return nil
	}); err != nil {
		t.Fatalf("equal pins for one ref should be verified once: %v", err)
	}
}

func TestCodeRefsBrokerExitProcess(t *testing.T) {
	root := os.Getenv("JSTACK_CODE_PIN_TEST_ROOT")
	if root == "" {
		return
	}
	var pins initCodeRefPins
	if err := json.Unmarshal([]byte(os.Getenv("JSTACK_CODE_PIN_TEST_REFS")), &pins); err != nil {
		t.Fatal(err)
	}
	c := initIdentityTestGet(t, root)
	plans := initIdentityTestGet(t, os.Getenv("JSTACK_CODE_PIN_TEST_PLANS"))
	input, reply := os.NewFile(3, "Plans stdin"), os.NewFile(4, "Plans stdout")
	err := initWithCodeRefsLocked(t.Context(), c, pins, func(hold initCodeRefHold) error {
		// The fixture controls the real Plans Git writer after the broker exits.
		cmd := initLandingRefGit(t.Context(), plans, "update-ref", "--no-deref", "--stdin")
		cmd.Stdin, cmd.Stdout = input, reply
		hold.inherit(cmd)
		if err := cmd.Start(); err != nil {
			return err
		}
		os.Exit(81)
		return nil
	})
	t.Fatalf("broker did not reach the exit cut: %v", err)
}

func TestCodeRefsStayLockedAfterBrokerExitUntilPlansGitFinishes(t *testing.T) {
	c, pins := initTestCodePins(t)
	plans := initIdentityTestGet(t, initIdentityTestRepo(t, filepath.Join(t.TempDir(), "plans")))
	planBase := strings.TrimSpace(initRefTestGit(t, plans, "rev-parse", "HEAD"))
	initRefTestGit(t, plans, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "plans update")
	planHead := strings.TrimSpace(initRefTestGit(t, plans, "rev-parse", "HEAD"))
	const planRef = "refs/heads/published"
	initRefTestGit(t, plans, "update-ref", planRef, planBase)

	input, send, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	defer send.Close()
	answer, reply, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer answer.Close()
	defer reply.Close()
	if err := answer.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(pins)
	if err != nil {
		t.Fatal(err)
	}
	broker := exec.CommandContext(t.Context(), self, "-test.run=^TestCodeRefsBrokerExitProcess$")
	broker.Env = []string{"JSTACK_CODE_PIN_TEST_ROOT=" + c.Root, "JSTACK_CODE_PIN_TEST_PLANS=" + plans.Root, "JSTACK_CODE_PIN_TEST_REFS=" + string(data)}
	broker.ExtraFiles = []*os.File{input, reply}
	var log bytes.Buffer
	broker.Stdout, broker.Stderr = &log, &log
	if err := broker.Start(); err != nil {
		t.Fatal(err)
	}
	input.Close()
	reply.Close()
	var cut *exec.ExitError
	if err := broker.Wait(); !errors.As(err, &cut) || cut.ExitCode() != 81 {
		t.Fatalf("broker did not abruptly exit with a live writer: %v\n%s", err, log.String())
	}

	if _, err := fmt.Fprintf(send, "start\nupdate %s %s %s\nprepare\n", planRef, planHead, planBase); err != nil {
		t.Fatal(err)
	}
	out := bufio.NewReader(answer)
	for _, want := range []string{"start: ok\n", "prepare: ok\n"} {
		if got, err := out.ReadString('\n'); err != nil || got != want {
			t.Fatalf("Plans writer did not survive its broker: %q %v", got, err)
		}
	}
	initTestCodePinBlocked(t, c, pins.Planning, pins.Integration.SHA)
	initTestCodePinBlocked(t, c, pins.Integration, pins.Planning.SHA)
	if _, err := io.WriteString(send, "commit\n"); err != nil {
		t.Fatal(err)
	}
	send.Close()
	if got, err := out.ReadString('\n'); err != nil || got != "commit: ok\n" {
		t.Fatalf("Plans writer did not commit: %q %v", got, err)
	}
	if _, err := out.ReadByte(); err != io.EOF {
		t.Fatalf("Plans writer did not exit: %v", err)
	}
	if initRefTestGit(t, plans, "rev-parse", planRef) != planHead+"\n" ||
		initRefTestGit(t, c, "rev-parse", pins.Planning.Ref, pins.Integration.Ref) != pins.Planning.SHA+"\n"+pins.Integration.SHA+"\n" {
		t.Fatal("Plans did not move to its exact commit or Code refs changed")
	}
	// The Code Git holder receives EOF when the Plans subprocess exits.
	deadline := time.Now().Add(time.Second)
	for {
		out, err := initLandingRefGit(t.Context(), c, "update-ref", pins.Planning.Ref, pins.Integration.SHA, pins.Planning.SHA).CombinedOutput()
		if err == nil {
			break
		}
		if !strings.Contains(string(out), "cannot lock ref") || time.Now().After(deadline) {
			t.Fatalf("code pin was not released when the Plans child exited: %v\n%s", err, out)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
