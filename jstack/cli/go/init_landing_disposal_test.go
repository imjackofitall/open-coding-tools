package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

type initLandingVMFixture struct {
	Code       initCheckout
	Host       initHost
	Store, App string
	Project    string
}

// The fixture's local Tart manager. It exercises real processes and storage and replaces only the unavailable Tart
// and guest boundary; installed jstack never selects it. A VM's name is always the last argument. A step the test
// must see reports on fd 5, and a blocked clone waits on fd 6: pipes the test hands the broker, which every Tart
// child inherits (initStartLandingVMBroker). The guest answers ready but never names the approved runner, so a check
// that runs on past the boot fails at once.
const initLandingVMFixtureTart = `#!/bin/sh
set -eu
eval "vm=\${$#}"
d="$TART_HOME/vms/$vm"
case "$1" in
  clone)
    [ "$TART_CLONE_PRUNE_LIMIT" = 0 ] && [ "$TART_NO_AUTO_PRUNE" = 1 ]
    if [ -e "$TART_HOME/block-clone" ]; then
      echo landing-vm-clone >&5
      read -r _ <&6 || :
    fi
    /bin/mkdir "$d"
    if [ -e "$TART_HOME/fail-clone" ]; then exit 23; fi ;;
  run)
    /usr/bin/mkfifo "$d/control"
    : > "$d/running"
    echo landing-vm-run >&5
    read -r _ < "$d/control" || :
    /bin/rm "$d/running" "$d/control" ;;
  exec)
    if [ "$4" = ready ]; then printf '%s' '` + initLandingReady + `'; fi ;;
  get)
    [ "$2" = --format ] && [ "$3" = json ]
    [ -f "$d/running" ]
    printf '{"State":"running"}\n' ;;
  stop)
    [ "$2" = --timeout ] && [ "$3" = 2 ]
    [ -f "$d/running" ]
    echo stop > "$d/control" ;;
  delete)
    [ ! -e "$d/running" ]
    if [ ! -e "$TART_HOME/keep-clone" ]; then /bin/rmdir "$d"; fi
    printf '%s\n' "$vm" >> "$TART_HOME/deleted" ;;
  *) exit 64 ;;
esac
`

// The approved toolchain names the fixture's Tart by its digest, as a landing check requires of the installed one.
func initLandingVMFixtureTools() initLandingToolchain {
	tart := sha256.Sum256([]byte(initLandingVMFixtureTart))
	return initLandingToolchain{"registry.invalid/factory/landing@sha256:" + strings.Repeat("1", 64), hex.EncodeToString(tart[:]), strings.Repeat("3", 64)}
}

func (f initLandingVMFixture) open(t *testing.T) *initLandingVMJournal {
	t.Helper()
	command := func(ctx context.Context, args ...string) *exec.Cmd {
		return initLandingTartCommand(ctx, f.App, f.Host.Home, f.Store, args...)
	}
	j, err := initOpenLandingVMJournal(f.Code, f.Host, f.Store, f.Project, initLandingVMFixtureTools(), command, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	return j
}

// A host laid out as a landing check finds it: Tart in the launcher's folder, the VM store beside that folder.
func initMakeLandingVMFixture(t *testing.T) initLandingVMFixture {
	t.Helper()
	root := initIdentityTestDir(t, t.TempDir())
	bin := initIdentityTestDir(t, filepath.Join(root, "bin"))
	f := initLandingVMFixture{
		Code: initIdentityTestGet(t, initIdentityTestRepo(t, filepath.Join(root, "code"))),
		Host: initHost{Grants: initIdentityTestDir(t, filepath.Join(root, "grants")), Home: root, Executable: filepath.Join(bin, "jstack"),
			Owner: uint32(os.Getuid())},
		Store: initIdentityTestDir(t, filepath.Join(root, "landing-vms")), Project: "fixture",
	}
	f.App = initLandingTart(f.Host)
	initIdentityTestDir(t, filepath.Dir(f.App))
	initIdentityTestDir(t, filepath.Join(f.Store, "vms", "unrelated"))
	for path, data := range map[string]string{filepath.Join(f.Store, "vms", "unrelated", "asset"): "leave this alone\n", f.App: initLandingVMFixtureTart} {
		if err := os.WriteFile(path, []byte(data), 0700); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func initLandingVMFixtureBinding(f initLandingVMFixture, char string) initLandingBinding {
	return initLandingBinding{Project: f.Project, Nonce: strings.Repeat(char, 32)}
}

func initLandingVMAssertRetained(t *testing.T, j *initLandingVMJournal, nonce string, retired bool) {
	t.Helper()
	pending, err := j.root.Lstat(initLandingVMPending)
	if retired && !errors.Is(err, os.ErrNotExist) || !retired && (err != nil || pending == nil) {
		t.Fatalf("pending intent after retired=%v: %v", retired, err)
	}
	name := "disposed-" + nonce + ".json"
	data, err := initReadSmall(j.root, name)
	if !retired {
		if !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("unconfirmed disposal written: %s %v", data, err)
		}
		return
	}
	var intent initLandingVMIntent
	if err != nil || initChipolataJSON(data, &intent) != nil || intent.Binding.Nonce != nonce || intent.Binding.Project != j.project {
		t.Fatalf("missing exact retained disposal: %s %v", data, err)
	}
}

func TestLandingVMDisposalReplaysFailedCloneAndKeepsNeighbour(t *testing.T) {
	f := initMakeLandingVMFixture(t)
	ctx := t.Context()
	if err := os.WriteFile(filepath.Join(f.Store, "fail-clone"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	neighbour := f
	neighbour.Project = "neighbour"
	other := neighbour.open(t)
	defer other.close()
	binding := initLandingVMFixtureBinding(f, "a")
	otherIntent, err := other.claim(initLandingVMFixtureBinding(neighbour, "a"))
	if err != nil {
		t.Fatal(err)
	}
	otherVM := other.name(otherIntent)
	if err := os.Mkdir(filepath.Join(f.Store, "vms", otherVM), 0700); err != nil {
		t.Fatal(err)
	}
	j := f.open(t)
	intent, err := j.claim(binding)
	if err != nil {
		t.Fatal(err)
	}
	name := j.name(intent)
	clone := j.command(ctx, "clone", intent.Toolchain.Image, name)
	if err := j.start(clone); err != nil {
		t.Fatal(err)
	}
	var exit *exec.ExitError
	if err := clone.Wait(); !errors.As(err, &exit) || exit.ExitCode() != 23 {
		t.Fatalf("fixture did not fail after clone placement: %v", err)
	}
	j.close()
	j = f.open(t)
	defer j.close()
	if err := os.WriteFile(filepath.Join(f.Store, "keep-clone"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := j.recover(ctx); !errors.Is(err, errInitLandingDisposal) {
		t.Fatalf("manager success with VM still present was accepted: %v", err)
	}
	initLandingVMAssertRetained(t, j, binding.Nonce, false)
	if err := os.Remove(filepath.Join(f.Store, "keep-clone")); err != nil {
		t.Fatal(err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if err := j.recover(cancelled); err != nil {
		t.Fatalf("cancelled check abandoned its owned VM: %v", err)
	}
	if err := j.recover(ctx); err != nil {
		t.Fatal(err)
	}
	initLandingVMAssertRetained(t, j, binding.Nonce, true)
	if present, err := other.present(otherVM); !present || err != nil {
		t.Fatalf("another project's VM was affected: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(f.Store, "vms", "unrelated", "asset")); err != nil || string(got) != "leave this alone\n" {
		t.Fatalf("unregistered neighbour was affected: %q %v", got, err)
	}
	if data, err := os.ReadFile(filepath.Join(f.Store, "deleted")); err != nil || string(data) != name+"\n"+name+"\n" {
		t.Fatalf("unexpected exact-delete history: %q %v", data, err)
	}
}

// What a broker process is handed: the fixture and a scratch folder. Restart runs only the recovery that every
// landing check runs first, and reports its error.
type initLandingVMProcessInput struct {
	Fixture initLandingVMFixture
	Scratch string
	Restart bool
}

// The broker in a process of its own. Killed, it runs one landing check, which the test kills by SIGKILL once its
// clone has reported, or which JSTACK_CRASH_AT kills once its boot has started. Started again, it recovers the journal
// the killed check left.
func TestLandingVMDisposalProcess(t *testing.T) {
	var in initLandingVMProcessInput
	if !crashInput(t, &in) {
		t.Skip("run by TestLandingVMDisposalKilledBroker")
	}
	f := in.Fixture
	if in.Restart {
		j := f.open(t)
		defer j.close()
		var result string
		if err := j.recover(context.Background()); err != nil {
			result = err.Error()
		}
		crashOutput(t, result)
		return
	}
	request := initLandingRequest{initLandingBinding: initLandingBinding{Project: f.Project}}
	_, err := initRunLandingChecks(context.Background(), f.Code, f.Host, initLandingVMFixtureTools(), in.Scratch, request, io.Discard)
	t.Fatalf("the landing check was not killed: %v", err)
}

// A broker the test started, with the test's ends of the pipes the fake Tart uses.
type initLandingVMBroker struct {
	cmd    *exec.Cmd
	out    bytes.Buffer
	report *bufio.Reader
	resume *os.File
}

// Starts a broker running one landing check, killed at point if one is named. The broker gets the report pipe's
// write end as fd 5 and the resume pipe's read end as fd 6; the Tart children it starts set their own fds 0 to 4, so
// they inherit 5 and 6. The test closes its copy of the write end, so the report pipe reaches EOF only once the broker
// and every Tart child it started have exited.
func initStartLandingVMBroker(t *testing.T, f initLandingVMFixture, point string) *initLandingVMBroker {
	t.Helper()
	reportR, reportW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	resumeR, resumeW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	input, _ := json.Marshal(initLandingVMProcessInput{Fixture: f, Scratch: t.TempDir()})
	b := &initLandingVMBroker{report: bufio.NewReader(reportR), resume: resumeW}
	b.cmd = exec.Command(os.Args[0], "-test.run=^TestLandingVMDisposalProcess$", "-test.count=1")
	b.cmd.Env = append(os.Environ(), crashInputEnv+"="+string(input), "JSTACK_CRASH_AT="+point)
	b.cmd.ExtraFiles = []*os.File{nil, nil, reportW, resumeR}
	b.cmd.Stdout, b.cmd.Stderr = &b.out, &b.out
	err = b.cmd.Start()
	reportW.Close()
	resumeR.Close()
	if err != nil {
		t.Fatal(err)
	}
	// Lets a clone still blocked finish, so a failed test leaves no Tart child waiting.
	t.Cleanup(func() { resumeW.Close(); reportR.Close() })
	return b
}

// A broker killed while its Tart clone or boot runs closes its own lock, but not the worker lock that Tart child
// inherited. The broker started again must not take the VM as absent while the child runs, then disposes of exactly
// that VM.
func TestLandingVMDisposalKilledBroker(t *testing.T) {
	for _, phase := range []string{"clone", "boot"} {
		t.Run(phase, func(t *testing.T) {
			f := initMakeLandingVMFixture(t)
			f.Project = phase
			// Lets a blocked clone finish. EOF on the report pipe then means it and the dead broker are both gone, so
			// the worker lock is free.
			release := func() {}
			if phase == "clone" {
				if err := os.WriteFile(filepath.Join(f.Store, "block-clone"), nil, 0600); err != nil {
					t.Fatal(err)
				}
				b := initStartLandingVMBroker(t, f, "")
				if line, err := b.report.ReadString('\n'); line != "landing-vm-clone\n" {
					b.resume.Close()
					t.Fatalf("the clone never reported landing-vm-clone (read %q, %v); the broker ended with %v\n%s", line, err, b.cmd.Wait(), b.out.String())
				}
				// The clone is blocked at its checkpoint, so the broker is at a fixed point: blocked in clone.Wait.
				if err := b.cmd.Process.Signal(syscall.SIGKILL); err != nil {
					t.Fatal(err)
				}
				if err := b.cmd.Wait(); !crashKilled(err) {
					t.Fatalf("the broker did not die by SIGKILL at landing-vm-clone: %v\n%s", err, b.out.String())
				}
				release = func() {
					b.resume.Close()
					if rest, err := io.ReadAll(b.report); err != nil || len(rest) != 0 {
						t.Fatalf("the clone ended with %q, %v", rest, err)
					}
				}
			} else {
				b := initStartLandingVMBroker(t, f, "landing-vm-boot")
				if err := b.cmd.Wait(); !crashKilled(err) {
					t.Fatalf("the broker did not die at landing-vm-boot by SIGKILL: %v\n%s", err, b.out.String())
				}
				if line, err := b.report.ReadString('\n'); line != "landing-vm-run\n" {
					t.Fatalf("the VM never reported it runs: %q, %v", line, err)
				}
			}
			restart := func() string {
				t.Helper()
				var result string
				crashProcess(t, "TestLandingVMDisposalProcess", "", initLandingVMProcessInput{Fixture: f, Restart: true}, &result)
				return result
			}
			// The journal is read between restarts only: a broker holds it while it runs.
			inspect := func(check func(j *initLandingVMJournal)) {
				t.Helper()
				j := f.open(t)
				defer j.close()
				check(j)
			}
			var intent initLandingVMIntent
			var name string
			inspect(func(j *initLandingVMJournal) {
				var err error
				if intent, err = j.load(); err != nil {
					t.Fatal(err)
				}
				name = j.name(intent)
			})
			if phase == "clone" {
				inspect(func(j *initLandingVMJournal) {
					if present, err := j.present(name); err != nil || present {
						t.Fatalf("the clone made its VM before it was let go: %v", err)
					}
				})
				if err := restart(); !strings.Contains(err, "still active") {
					t.Fatalf("the restart took the VM as absent while the clone held the worker lock: %q", err)
				}
				inspect(func(j *initLandingVMJournal) { initLandingVMAssertRetained(t, j, intent.Binding.Nonce, false) })
			}
			release()
			if err := restart(); err != "" {
				t.Fatal(err)
			}
			inspect(func(j *initLandingVMJournal) { initLandingVMAssertRetained(t, j, intent.Binding.Nonce, true) })
			if data, err := os.ReadFile(filepath.Join(f.Store, "deleted")); err != nil || string(data) != name+"\n" {
				t.Fatalf("the restart did not delete just the owned VM: %q %v", data, err)
			}
		})
	}
}

func TestLandingVMCloneCannotFetchMissingImage(t *testing.T) {
	attempts := make(chan struct{}, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts <- struct{}{}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	root := initIdentityTestDir(t, t.TempDir())
	app := filepath.Join(root, "local-manager")
	script := fmt.Sprintf("#!/bin/sh\nexec /usr/bin/curl --fail --silent --max-time 2 '%s'\n", server.URL)
	if err := os.WriteFile(app, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if err := exec.CommandContext(t.Context(), app).Run(); err != nil {
		t.Fatalf("fixture's local registry could not be reached outside the sandbox: %v", err)
	}
	<-attempts
	if err := initLandingTartCommand(t.Context(), app, root, root, "clone", "missing-image", "fixture").Run(); err == nil {
		t.Fatal("offline clone connected to the fixture registry")
	}
	select {
	case <-attempts:
		t.Fatal("offline clone contacted the fixture registry despite refusal")
	default:
	}
}
