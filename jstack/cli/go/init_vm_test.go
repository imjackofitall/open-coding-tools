package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const initVMTestImage = "sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18"

func TestInitVMRejectsUnsafeInputs(t *testing.T) {
	notSocket := filepath.Join(t.TempDir(), "regular-file")
	if err := os.WriteFile(notSocket, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, want string
		change     func(*initVMRun)
	}{
		{"tag", "immutable sha256 image ID", func(s *initVMRun) { s.Image = "oven/bun:1.4.5" }},
		{"empty argv", "executable argv", func(s *initVMRun) { s.Args = nil }},
		{"PATH lookup", "absolute path inside the image", func(s *initVMRun) { s.Args[0] = "bun" }},
		{"checkout executable", "absolute path inside the image", func(s *initVMRun) { s.Args[0] = "/work/run" }},
		{"writable executable", "absolute path inside the image", func(s *initVMRun) { s.Args[0] = "/tmp/run" }},
		{"missing archive", "Git archive", func(s *initVMRun) { s.Archive = nil }},
		{"remote endpoint", "absolute Unix socket path", func(s *initVMRun) { s.Socket = "tcp://192.0.2.1:2375" }},
		{"regular file endpoint", "not a Unix socket", func(s *initVMRun) {}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := initVMRun{Socket: notSocket, Image: initVMTestImage, Archive: strings.NewReader(""), Args: []string{"/bin/true"}}
			tc.change(&s)
			if err := initRunVM(s); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("initRunVM error = %v, want %q", err, tc.want)
			}
		})
	}
}

func TestInitVMIntegration(t *testing.T) {
	socket := os.Getenv("JSTACK_INIT_VM_TEST_SOCKET")
	if socket == "" {
		t.Skip("set JSTACK_INIT_VM_TEST_SOCKET to the local Docker Desktop socket to run")
	}

	const tracked = "from Git\n"
	repo := t.TempDir()
	file := filepath.Join(repo, "tracked.txt")
	if err := os.WriteFile(file, []byte(tracked), 0600); err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) []byte {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		cmd.Env = []string{"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "PATH=" + os.Getenv("PATH")}
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("git %q: %v", args, err)
		}
		return out
	}
	git("init", "--quiet", "--template=")
	git("add", "tracked.txt")
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "fixture")
	archive := git("archive", "--format=tar", "HEAD")

	const proxy = "http://fixture.invalid:9191"
	config := t.TempDir()
	if err := os.WriteFile(filepath.Join(config, "config.json"), []byte(`{"proxies":{"default":{"httpProxy":"`+proxy+`"}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOCKER_CONFIG", config)
	t.Setenv("DOCKER_CONTEXT", "not-the-local-context")
	t.Setenv("DOCKER_HOST", "tcp://127.0.0.1:1")

	t.Run("isolated archive and streams", func(t *testing.T) {
		var stdout, stderr, patch bytes.Buffer
		err := initRunVM(initVMRun{
			Socket: socket, Image: initVMTestImage, Archive: bytes.NewReader(archive),
			Args: []string{"/bin/sh", "-ec", `
				test "$PWD" = /work
				test "$(id -u)" != 0
				grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status
				grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
				awk '$5 == "/" && $6 ~ /^ro(,|$)/ { ro = 1 } END { exit !ro }' /proc/self/mountinfo
				# The guest kernel can expose unused tunnel devices without giving the container a route.
				awk 'NR > 1 { print "unexpected external IPv4 route:", $0 > "/dev/stderr"; exit 1 }' /proc/net/route
				awk '$10 != "lo" { print "unexpected external IPv6 route:", $0 > "/dev/stderr"; exit 1 }' /proc/net/ipv6_route
				test ! -e /var/run/docker.sock
				test ! -e /run/docker.sock
				test ! -e "$1"
				test "${HTTP_PROXY:-}" != "$2"
				test ! -e .git
				cat tracked.txt
				IFS= read -r line
				printf '%s\n' "$line" > tracked.txt
				cp tracked.txt /tmp/fixture
				printf 'candidate patch\n' > /tmp/jstack-result.patch
				cat /tmp/fixture /etc/hostname
				printf 'fixture stderr\n' >&2`, "fixture", socket, proxy},
			Input: strings.NewReader("changed in guest\n"), Output: &stdout, Errors: &stderr, Result: &patch,
		})
		if err != nil {
			t.Fatalf("VM harness: %v; stderr: %s", err, &stderr)
		}
		id, ok := strings.CutPrefix(stdout.String(), tracked+"changed in guest\n")
		if !ok || stderr.String() != "fixture stderr\n" {
			t.Fatalf("stdout = %q, stderr = %q", &stdout, &stderr)
		}
		if patch.String() != "candidate patch\n" {
			t.Fatalf("guest patch did not travel separately from stdout: %q", &patch)
		}
		if contents, err := os.ReadFile(file); err != nil || string(contents) != tracked {
			t.Fatalf("host tracked file = %q, error %v", contents, err)
		}
		initVMTestRemoved(t, socket, strings.TrimSpace(id))
	})

	t.Run("harness exit status", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		err := initRunVM(initVMRun{
			Socket: socket, Image: initVMTestImage, Archive: bytes.NewReader(archive),
			Args: []string{"/bin/sh", "-ec", "cat /etc/hostname; exit 37"}, Output: &stdout, Errors: &stderr,
		})
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 37 {
			t.Fatalf("VM harness error = %v, want exit 37; stderr: %s", err, &stderr)
		}
		initVMTestRemoved(t, socket, strings.TrimSpace(stdout.String()))
	})

	t.Run("cancel running harness", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		output, writer := io.Pipe()
		defer output.Close()
		done := make(chan error, 1)
		var stderr bytes.Buffer
		go func() {
			err := initRunVM(initVMRun{
				Context: ctx, Socket: socket, Image: initVMTestImage, Archive: bytes.NewReader(archive),
				Args: []string{"/bin/sh", "-ec", "cat /etc/hostname; exec /bin/sleep infinity"}, Output: writer, Errors: &stderr,
			})
			writer.Close()
			done <- err
		}()
		line := bufio.NewScanner(output)
		if !line.Scan() {
			t.Fatalf("VM harness did not start: %v; stderr: %s", <-done, &stderr)
		}
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatalf("VM harness error = %v, want cancelled; stderr: %s", err, &stderr)
		}
		initVMTestRemoved(t, socket, line.Text())
	})
}

func initVMTestRemoved(t *testing.T, socket, id string) {
	t.Helper()
	if len(id) != 12 {
		t.Fatalf("invalid fixture container ID %q", id)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, initVMDocker, "--config", t.TempDir(), "--host", "unix://"+socket,
		"container", "ls", "--all", "--quiet", "--filter=id="+id)
	cmd.Env = []string{}
	if out, err := cmd.CombinedOutput(); err != nil || len(out) != 0 {
		t.Fatalf("container %s was not removed: %s (error %v)", id, out, err)
	}
}
