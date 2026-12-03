package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const initVMDocker = "/Applications/Docker.app/Contents/Resources/bin/docker"

type initVMRun struct {
	Context       context.Context
	Socket, Image string
	Archive       io.Reader
	Args          []string
	Input         io.Reader
	Output, Errors io.Writer
	Result        io.Writer
	Provider      *initProvider
	TTY           bool
	Ready         func() error
}

func initRunVM(s initVMRun) (err error) {
	if !initImageID.MatchString(s.Image) {
		return errors.New("local VM requires an immutable sha256 image ID")
	}
	if len(s.Args) == 0 {
		return errors.New("local VM requires an executable argv")
	}
	program := s.Args[0]
	if !path.IsAbs(program) || path.Clean(program) != program || program == "/" ||
		program == "/work" || strings.HasPrefix(program, "/work/") ||
		program == "/tmp" || strings.HasPrefix(program, "/tmp/") {
		return errors.New("local VM executable must be an absolute path inside the image")
	}
	if s.Archive == nil {
		return errors.New("local VM requires a Git archive")
	}
	if !filepath.IsAbs(s.Socket) {
		return errors.New("local VM requires an absolute Unix socket path")
	}
	info, err := os.Stat(s.Socket)
	if err != nil {
		return fmt.Errorf("local VM socket: %w", err)
	}
	if info.Mode()&os.ModeSocket == 0 {
		return errors.New("local VM endpoint is not a Unix socket")
	}
	if runtime.GOOS != "darwin" {
		return errors.New("local VM requires Docker Desktop on macOS")
	}

	ctx := s.Context
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	config, err := os.MkdirTemp("", "jstack-init-docker-")
	if err != nil {
		return fmt.Errorf("local VM Docker config: %w", err)
	}
	defer func() {
		if cleanup := os.RemoveAll(config); cleanup != nil {
			err = errors.Join(err, fmt.Errorf("remove local VM Docker config: %w", cleanup))
		}
	}()

	dockerCommand := func(ctx context.Context, args ...string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, initVMDocker, append([]string{"--config", config, "--host", "unix://" + s.Socket}, args...)...)
		// Do not load host contexts, proxy settings or registry credentials.
		cmd.Env = []string{}
		return cmd
	}
	docker := func(ctx context.Context, step string, input io.Reader, output io.Writer, args ...string) error {
		cmd := dockerCommand(ctx, args...)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = input, output, s.Errors
		if err := cmd.Run(); err != nil {
			if cause := ctx.Err(); cause != nil {
				err = errors.Join(err, cause)
			}
			return fmt.Errorf("local VM %s: %w", step, err)
		}
		return nil
	}

	var volumes strings.Builder
	if err := docker(ctx, "inspect image", nil, &volumes, "image", "inspect", "--format={{len .Config.Volumes}}", s.Image); err != nil {
		return err
	}
	if strings.TrimSpace(volumes.String()) != "0" {
		return errors.New("local VM image must not declare volumes")
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	ctx, cancelSession := context.WithCancel(ctx)
	defer cancelSession()
	var provider *initProviderPipe
	if s.Provider != nil {
		if !initModelID.MatchString(s.Provider.Model) {
			return errors.New("local VM requires one approved provider/model")
		}
		provider, err = initHostProvider(ctx, *s.Provider, config)
		if err != nil {
			return err
		}
		defer func() { cancelSession(); provider.close() }()
	}

	// Name the container before creation so a lost response cannot hide it from cleanup.
	name := "jstack-init-" + rand.Text()
	defer func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if cleanup := docker(cleanupCtx, "remove "+name, nil, nil, "container", "rm", "--force", "--volumes", name); cleanup != nil {
			err = errors.Join(err, cleanup)
		}
	}()

	// Finish the bounded create before removing it, even if the caller cancels mid-request.
	createCtx, cancelCreate := context.WithTimeout(context.Background(), 15*time.Second)
	createErr := docker(createCtx, "create "+name, nil, nil, "container", "create", "--name", name,
		"--pull=never", "--network=none", "--ipc=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
		"--no-healthcheck", "--user=65534:65534", "--workdir=/work", "--env=HOME=/tmp",
		"--tmpfs=/work:rw,nosuid,nodev,noexec,mode=0700,uid=65534,gid=65534",
		"--tmpfs=/tmp:rw,nosuid,nodev,noexec,mode=0700,uid=65534,gid=65534",
		"--entrypoint=/bin/sleep", s.Image, "infinity")
	cancelCreate()
	if createErr != nil {
		return createErr
	}
	if err := docker(ctx, "start", nil, nil, "container", "start", name); err != nil {
		return err
	}
	if err := docker(ctx, "extract archive", s.Archive, nil, "container", "exec", "--interactive", name,
		"/bin/tar", "--extract", "--file=-", "--directory=/work", "--no-same-owner", "--no-same-permissions"); err != nil {
		return err
	}
	var providerFailure <-chan error
	if provider != nil {
		guest, err := initProviderProcess(dockerCommand(ctx, "container", "exec", "--interactive", name,
			"/usr/local/bin/bun", "--no-env-file", "/opt/jstack/provider.ts"))
		if err != nil {
			return err
		}
		defer func() { cancelSession(); guest.close() }()
		if err := guest.ready(""); err != nil {
			return err
		}
		failure := make(chan error, 1)
		providerFailure = failure
		go func() {
			failure <- initRelayProvider(guest, provider, s.Provider.Model)
			cancelSession()
		}()
	}
	if s.Ready != nil {
		if err := s.Ready(); err != nil {
			return err
		}
	}
	args := []string{"container", "exec", "--interactive"}
	if s.TTY {
		args = append(args, "--tty")
	}
	args = append(args, name)
	providerErr := func(err error) error {
		select {
		case failure := <-providerFailure:
			return fmt.Errorf("local VM provider relay: %w", failure)
		default:
			return err
		}
	}
	if err := docker(ctx, "run harness", s.Input, s.Output, append(args, s.Args...)...); err != nil {
		return providerErr(err)
	}
	if s.Result != nil {
		if err := docker(ctx, "receive guest patch", nil, s.Result, "container", "exec", name, "/bin/cat", "/tmp/jstack-result.patch"); err != nil {
			return providerErr(err)
		}
	}
	return providerErr(ctx.Err())
}
