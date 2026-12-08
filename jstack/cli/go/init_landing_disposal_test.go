package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type initLandingVMFixture struct {
	Code       initCheckout
	Host       initHost
	Store, App string
	Project    string
}

// The fixture's local Tart manager. It exercises real processes and storage and replaces only the unavailable Tart
// and guest boundary; installed jstack never selects it. A VM's name is always the last argument.
const initLandingVMFixtureTart = `#!/bin/sh
set -eu
eval "vm=\${$#}"
case "$1" in
  clone)
    [ "$TART_CLONE_PRUNE_LIMIT" = 0 ] && [ "$TART_NO_AUTO_PRUNE" = 1 ]
    if [ -e "$TART_HOME/block-clone" ]; then
      : > "$TART_HOME/clone-started"
      while [ -d "$TART_HOME" ] && [ ! -e "$TART_HOME/resume-clone" ]; do /bin/sleep .02; done
    fi
    /bin/mkdir "$TART_HOME/vms/$vm"
    if [ -e "$TART_HOME/fail-clone" ]; then exit 23; fi ;;
  run)
    : > "$TART_HOME/vms/$vm/running"
    while [ -d "$TART_HOME/vms/$vm" ] && [ ! -e "$TART_HOME/vms/$vm/stopped" ]; do /bin/sleep .02; done
    /bin/rm "$TART_HOME/vms/$vm/running" "$TART_HOME/vms/$vm/stopped" ;;
  get)
    [ "$2" = --format ] && [ "$3" = json ]
    [ -f "$TART_HOME/vms/$vm/running" ]
    printf '{"State":"running"}\n' ;;
  stop)
    [ "$2" = --timeout ] && [ "$3" = 2 ]
    [ -f "$TART_HOME/vms/$vm/running" ]
    : > "$TART_HOME/vms/$vm/stopped" ;;
  delete)
    [ ! -e "$TART_HOME/vms/$vm/running" ]
    if [ ! -e "$TART_HOME/keep-clone" ]; then /bin/rmdir "$TART_HOME/vms/$vm"; fi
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

// The broker in a process of its own. Killed, it runs one landing check, which JSTACK_CRASH_AT kills by SIGKILL once
// its clone or boot has started. Started again, it recovers the journal the killed check left.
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
	t.Fatalf("the landing check outlived its crash point: %v", err)
}

// A broker killed while its Tart clone or boot runs closes its own lock, but not the worker lock that Tart child
// inherited. The broker started again must not take the VM as absent while the child runs, then disposes of exactly
// that VM.
func TestLandingVMDisposalKilledBroker(t *testing.T) {
	for _, phase := range []string{"clone", "boot"} {
		t.Run(phase, func(t *testing.T) {
			f := initMakeLandingVMFixture(t)
			f.Project = phase
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			if phase == "clone" {
				if err := os.WriteFile(filepath.Join(f.Store, "block-clone"), nil, 0600); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = os.WriteFile(filepath.Join(f.Store, "resume-clone"), nil, 0600) })
			}
			crashProcess(t, "TestLandingVMDisposalProcess", "landing-vm-"+phase, initLandingVMProcessInput{Fixture: f, Scratch: t.TempDir()}, nil)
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
			vm := filepath.Join(f.Store, "vms", name)
			if phase == "clone" {
				initWaitLandingVMPath(t, ctx, filepath.Join(f.Store, "clone-started"))
				inspect(func(j *initLandingVMJournal) {
					if present, err := j.present(name); err != nil || present {
						t.Fatalf("the clone made its VM before it was let go: %v", err)
					}
				})
				if err := restart(); !strings.Contains(err, "still active") {
					t.Fatalf("the restart took the VM as absent while the clone held the worker lock: %q", err)
				}
				inspect(func(j *initLandingVMJournal) { initLandingVMAssertRetained(t, j, intent.Binding.Nonce, false) })
				if err := os.WriteFile(filepath.Join(f.Store, "resume-clone"), nil, 0600); err != nil {
					t.Fatal(err)
				}
				initWaitLandingVMPath(t, ctx, vm)
				inspect(func(j *initLandingVMJournal) {
					for {
						guard, err := initLandingVMLock(j.root, "worker.lock")
						if err == nil {
							guard.Close()
							return
						}
						select {
						case <-ctx.Done():
							t.Fatal(err)
						case <-time.After(10 * time.Millisecond):
						}
					}
				})
			} else {
				initWaitLandingVMPath(t, ctx, filepath.Join(vm, "running"))
			}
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

func initWaitLandingVMPath(t *testing.T, ctx context.Context, path string) {
	t.Helper()
	for {
		if _, err := os.Lstat(path); err == nil {
			return
		} else if !errors.Is(err, os.ErrNotExist) {
			t.Fatal(err)
		}
		select {
		case <-ctx.Done():
			t.Fatalf("fixture did not materialise %s: %v", path, ctx.Err())
		case <-time.After(10 * time.Millisecond):
		}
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
