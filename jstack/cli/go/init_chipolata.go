package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
)

type initChipolataCheck struct {
	BriefHash    string `json:"briefHash"`
	AllocationID string `json:"allocationId"`
	Source       string `json:"source"`
}

type initChipolataRequest struct {
	Version                                  int
	Root, Slice, Holder, Card, AllocationID  string
	Brief, Check, Model, Head, Git, NativeDir string
}

func initChipolataInstall(host initHost, root string) (base, git string, err error) {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		return "", "", errors.New("managed Chipolata requires Apple Silicon macOS")
	}
	base = filepath.Join(host.Home, ".chipolata")
	nativeDir := filepath.Dir(host.Executable)
	for _, install := range []string{base, nativeDir} {
		if at, err := filepath.Rel(root, install); err != nil || filepath.IsLocal(at) {
			return "", "", errors.New("install jstack and Chipolata outside the approved checkout")
		}
	}
	for _, asset := range []string{"libexec/bun", "libexec/codex", "libexec/codex-code-mode-host", "share/chipolata/cook.ts"} {
		if err := host.local(filepath.Join(base, asset), false); err != nil {
			return "", "", fmt.Errorf("install Chipolata at %s: %w", base, err)
		}
	}
	for _, name := range []string{"git-gate", "invariants"} {
		if err := host.local(filepath.Join(nativeDir, name), false); err != nil {
			return "", "", fmt.Errorf("install jstack's native %s alongside the owner launcher: %w", name, err)
		}
	}
	cmd := exec.Command("/usr/bin/xcrun", "--find", "git")
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	path, err := cmd.Output()
	if err == nil {
		selected, err := filepath.EvalSymlinks(strings.TrimSpace(string(path)))
		if at, relErr := filepath.Rel(root, selected); err == nil && relErr == nil && !filepath.IsLocal(at) &&
			filepath.IsAbs(selected) && selected != "/usr/bin/git" {
			return base, selected, nil
		}
	}
	return "", "", errors.New("install Xcode or the Command Line Tools to run confined Git hooks")
}

// The child requests the checkout lock only when it has verified a change.
// Revocation and publication can't cross this acknowledgement.
func initRunChipolata(ctx context.Context, c initCheckout, host initHost, base string, input initChipolataRequest, current func() bool, ready func() error) error {
	data, err := json.Marshal(input)
	if err != nil {
		return err
	}
	native := filepath.Join(base, "libexec")
	cmd := exec.CommandContext(ctx, filepath.Join(native, "bun"), "--config=/dev/null", "--no-install", "--no-env-file", filepath.Join(base, "share/chipolata/cook.ts"))
	cmd.Dir = c.Worktree
	cmd.Env = []string{"HOME=" + host.Home, "PATH=" + native + ":/usr/bin:/bin", "LC_ALL=C"}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(data), os.Stdout, os.Stderr
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 5 * time.Second
	request, send, err := os.Pipe()
	if err != nil {
		return err
	}
	defer request.Close()
	defer send.Close()
	receive, ack, err := os.Pipe()
	if err != nil {
		return err
	}
	defer receive.Close()
	defer ack.Close()
	cmd.ExtraFiles = []*os.File{send, receive}
	if err := ready(); err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	send.Close()
	receive.Close()
	approval := make(chan *os.File, 1)
	go func() {
		defer ack.Close()
		var held *os.File
		defer func() { approval <- held }()
		var signal [1]byte
		if _, err := io.ReadFull(request, signal[:]); err != nil || signal[0] != 1 || ctx.Err() != nil {
			return
		}
		lock, err := initCheckoutLock(c, syscall.LOCK_SH|syscall.LOCK_NB)
		if err != nil {
			return
		}
		if !current() || ctx.Err() != nil {
			lock.Close()
			return
		}
		held = lock
		_, _ = ack.Write(signal[:])
	}()
	err = cmd.Wait()
	request.Close()
	if lock := <-approval; lock != nil {
		lock.Close()
	}
	return err
}
