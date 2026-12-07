package main

import (
	"context"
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
	"testing"
	"time"
)

const initLandingVMFixtureEnv = "JSTACK_TEST_VM_DISPOSAL"

type initLandingVMFixture struct {
	Code       initCheckout
	Host       initHost
	Store, App string
	Project    string
}

func initLandingVMFixtureTools() initLandingToolchain {
	return initLandingToolchain{"registry.invalid/factory/landing@sha256:" + strings.Repeat("1", 64), strings.Repeat("2", 64), strings.Repeat("3", 64)}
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

func initMakeLandingVMFixture(t *testing.T) initLandingVMFixture {
	t.Helper()
	root := initIdentityTestDir(t, t.TempDir())
	write := func(path, data string, mode os.FileMode) {
		t.Helper()
		if err := os.WriteFile(path, []byte(data), mode); err != nil {
			t.Fatal(err)
		}
	}
	f := initLandingVMFixture{
		Code:  initIdentityTestGet(t, initIdentityTestRepo(t, filepath.Join(root, "code"))),
		Host:  initHost{Grants: initIdentityTestDir(t, filepath.Join(root, "grants")), Home: root, Owner: uint32(os.Getuid())},
		Store: initIdentityTestDir(t, filepath.Join(root, "store")), App: filepath.Join(root, "local-manager"), Project: "fixture",
	}
	initIdentityTestDir(t, filepath.Join(f.Store, "vms", "unrelated"))
	write(filepath.Join(f.Store, "vms", "unrelated", "asset"), "leave this alone\n", 0600)
	// Exercise real processes and storage. Only the unavailable Tart/guest
	// boundary is replaced: this script is never selected by installed jstack.
	write(f.App, `#!/bin/sh
set -eu
case "$1" in
  clone)
    [ "$TART_CLONE_PRUNE_LIMIT" = 0 ] && [ "$TART_NO_AUTO_PRUNE" = 1 ]
    if [ -e "$TART_HOME/block-clone" ]; then
      : > "$TART_HOME/clone-started"
      while [ -d "$TART_HOME" ] && [ ! -e "$TART_HOME/resume-clone" ]; do /bin/sleep .02; done
    fi
    /bin/mkdir "$TART_HOME/vms/$3"
    if [ -e "$TART_HOME/fail-clone" ]; then exit 23; fi ;;
  run)
    : > "$TART_HOME/vms/$2/running"
    while [ -d "$TART_HOME/vms/$2" ] && [ ! -e "$TART_HOME/vms/$2/stopped" ]; do /bin/sleep .02; done
    /bin/rm "$TART_HOME/vms/$2/running" "$TART_HOME/vms/$2/stopped" ;;
  get)
    [ "$2" = --format ] && [ "$3" = json ]
    [ -f "$TART_HOME/vms/$4/running" ]
    printf '{"State":"running"}\n' ;;
  stop)
    [ "$2" = --timeout ] && [ "$3" = 2 ]
    [ -f "$TART_HOME/vms/$4/running" ]
    : > "$TART_HOME/vms/$4/stopped" ;;
  delete)
    [ ! -e "$TART_HOME/vms/$2/running" ]
    if [ ! -e "$TART_HOME/keep-clone" ]; then /bin/rmdir "$TART_HOME/vms/$2"; fi
    printf '%s\n' "$2" >> "$TART_HOME/deleted" ;;
  *) exit 64 ;;
esac
`, 0700)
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

func TestLandingVMDisposalOrphanedChild(t *testing.T) {
	if raw := os.Getenv(initLandingVMFixtureEnv); raw != "" {
		var f initLandingVMFixture
		if err := json.Unmarshal([]byte(raw), &f); err != nil {
			t.Fatal(err)
		}
		j := f.open(t)
		intent, err := j.claim(initLandingVMFixtureBinding(f, "b"))
		if err != nil {
			t.Fatal(err)
		}
		var cmd *exec.Cmd
		if f.Project == "clone" {
			cmd = j.command(context.Background(), "clone", intent.Toolchain.Image, j.name(intent))
		} else {
			if err := os.Mkdir(filepath.Join(f.Store, "vms", j.name(intent)), 0700); err != nil {
				t.Fatal(err)
			}
			intent.Phase = "boot"
			if err := j.save(intent); err != nil {
				t.Fatal(err)
			}
			cmd = j.command(context.Background(), "run", j.name(intent))
		}
		if err := j.start(cmd); err != nil {
			t.Fatal(err)
		}
		// A dead broker closes its own lock but not the manager's inherited FD.
		os.Exit(70)
	}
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
			body, err := json.Marshal(f)
			if err != nil {
				t.Fatal(err)
			}
			broker := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestLandingVMDisposalOrphanedChild$")
			broker.Env = append(os.Environ(), initLandingVMFixtureEnv+"="+string(body))
			var exit *exec.ExitError
			if out, err := broker.CombinedOutput(); !errors.As(err, &exit) || exit.ExitCode() != 70 {
				t.Fatalf("broker did not reach the interrupted process boundary: %s %v", out, err)
			}
			j := f.open(t)
			defer j.close()
			intent, err := j.load()
			if err != nil {
				t.Fatal(err)
			}
			name := j.name(intent)
			vm := filepath.Join(f.Store, "vms", name)
			if phase == "clone" {
				initWaitLandingVMPath(t, ctx, filepath.Join(f.Store, "clone-started"))
				if present, err := j.present(name); err != nil || present {
					t.Fatalf("clone was not interrupted before materialisation: %v", err)
				}
				if err := j.recover(ctx); !errors.Is(err, errInitLandingDisposal) || !strings.Contains(err.Error(), "still active") {
					t.Fatalf("replay inferred absence while clone held the fence: %v", err)
				}
				initLandingVMAssertRetained(t, j, intent.Binding.Nonce, false)
				if err := os.WriteFile(filepath.Join(f.Store, "resume-clone"), nil, 0600); err != nil {
					t.Fatal(err)
				}
				initWaitLandingVMPath(t, ctx, vm)
				for {
					guard, err := initLandingVMLock(j.root, "worker.lock")
					if err == nil {
						guard.Close()
						break
					}
					select {
					case <-ctx.Done():
						t.Fatal(err)
					case <-time.After(10 * time.Millisecond):
					}
				}
			} else {
				initWaitLandingVMPath(t, ctx, filepath.Join(vm, "running"))
			}
			if err := j.recover(ctx); err != nil {
				t.Fatal(err)
			}
			initLandingVMAssertRetained(t, j, intent.Binding.Nonce, true)
			if data, err := os.ReadFile(filepath.Join(f.Store, "deleted")); err != nil || string(data) != name+"\n" {
				t.Fatalf("restart did not delete just the owned VM: %q %v", data, err)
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
