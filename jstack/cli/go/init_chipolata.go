package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

type initChipolataCheck struct {
	BriefHash    string `json:"briefHash"`
	AllocationID string `json:"allocationId"`
	Source       string `json:"source"`
}

type initChipolataRequest struct {
	Version                                   int
	Root, Slice, Holder, Card, AllocationID   string
	Brief, Check, Model, Head, Git, NativeDir string
}

// Read only the launcher ACL metadata. The Apple Silicon gate in
// initChipolataInstall is required before using Darwin's getattrlist syscall.
func initChipolataCheckACL(path string) error {
	const (
		getattrlist      = 220
		returnedAttrs    = 0x80000000
		extendedSecurity = 0x00400000
		noFollowAny      = 0x800
		reportFullSize   = 0x4

		resultHeader = 32 // length, attribute_set_t, attrreference_t
		fileSecMagic = 0x012cc16d
		fileSecSize  = 44
		aceSize      = 24
		aceDeny      = 2
		maxEntries   = 128
	)
	name, err := syscall.BytePtrFromString(path)
	if err != nil {
		return err
	}
	attrs := [6]uint32{5, returnedAttrs | extendedSecurity}
	var result [resultHeader + fileSecSize + maxEntries*aceSize]byte
	_, _, errno := syscall.Syscall6(getattrlist, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&attrs)),
		uintptr(unsafe.Pointer(&result)), uintptr(len(result)), noFollowAny|reportFullSize, 0)
	if errno != 0 {
		return fmt.Errorf("cannot inspect macOS ACL: %w", errno)
	}

	// Layouts from <sys/attr.h> and <sys/kauth.h>. Refuse unrecognised data.
	u32 := binary.LittleEndian.Uint32
	size := int(u32(result[:]))
	offset, length := int(u32(result[24:])), int(u32(result[28:]))
	if u32(result[4:])&extendedSecurity == 0 && size == resultHeader && offset == 0 && length == 0 {
		return nil // No ACL.
	}
	if u32(result[4:])&extendedSecurity == 0 || size > len(result) || size != resultHeader+length ||
		offset != 8 || length < fileSecSize || u32(result[resultHeader:]) != fileSecMagic {
		return errors.New("unrecognised macOS ACL metadata")
	}
	acl := result[resultHeader:size]
	count := int(u32(acl[36:]))
	if len(acl) != fileSecSize+count*aceSize {
		return errors.New("unrecognised macOS ACL metadata")
	}
	for at := fileSecSize; at < len(acl); at += aceSize {
		// A plain deny (including the stock HOME ACL) cannot grant access.
		if u32(acl[at+16:]) != aceDeny {
			return errors.New("untrusted or inherited macOS ACL")
		}
	}
	return nil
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
	for _, asset := range []string{"bin/chipolata", "libexec/bun", "libexec/codex", "libexec/codex-code-mode-host"} {
		if err := host.local(filepath.Join(base, asset), false); err != nil {
			return "", "", fmt.Errorf("install Chipolata at %s: %w", base, err)
		}
	}
	for path := filepath.Join(base, "bin", "chipolata"); ; path = filepath.Dir(path) {
		if err := initChipolataCheckACL(path); err != nil {
			return "", "", fmt.Errorf("untrusted Chipolata launcher path %s: %w", path, err)
		}
		if path == "/" {
			break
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
func initRunChipolata(ctx context.Context, c initCheckout, host initHost, base string, input initChipolataRequest, current func() bool, ready func() error, retire func(initChipolataCompletion, error) error) (json.RawMessage, error) {
	data, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	native := filepath.Join(base, "libexec")
	cmd := exec.CommandContext(ctx, filepath.Join(base, "bin/chipolata"), "--managed-cook")
	cmd.Dir = c.Worktree
	cmd.Env = initChipolataEnv(host, native)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(data), os.Stdout, os.Stderr
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 5 * time.Second
	request, send, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer request.Close()
	defer send.Close()
	receive, ack, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer receive.Close()
	defer ack.Close()
	cmd.ExtraFiles = []*os.File{send, receive}
	if err := ready(); err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	send.Close()
	receive.Close()
	type handoff struct {
		lock         *os.File
		data         []byte
		err          error
		acknowledged bool
	}
	completed := make(chan handoff, 1)
	go func() {
		var result handoff
		defer func() { completed <- result }()
		defer ack.Close()
		var signal [1]byte
		if _, err := io.ReadFull(request, signal[:]); err != nil || signal[0] != 1 || ctx.Err() != nil {
			return
		}
		lock, err := initCheckoutLock(c, syscall.LOCK_SH|syscall.LOCK_NB)
		if err != nil {
			result.err = err
			return
		}
		result.lock = lock
		if !current() || ctx.Err() != nil {
			return
		}
		if _, err := ack.Write(signal[:]); err != nil {
			result.err = err
			return
		}
		result.acknowledged = true
		ack.Close()
		result.data, result.err = io.ReadAll(io.LimitReader(request, (256<<10)+1))
		// Stop an oversized sender rather than wait for it to finish writing.
		request.Close()
	}()
	childErr := cmd.Wait()
	_ = request.SetReadDeadline(time.Now().Add(time.Second))
	result := <-completed
	if result.lock != nil {
		defer result.lock.Close()
	}
	if !result.acknowledged {
		if result.err != nil {
			return nil, fmt.Errorf("managed Chipolata finalisation was not admitted: %w", result.err)
		}
		if childErr != nil {
			return nil, fmt.Errorf("%w: %v", errChipolataNoCompletion, childErr)
		}
		return nil, errChipolataNoCompletion
	}
	if result.err != nil {
		return nil, initChipolataUnresolved(host, input, "", result.err)
	}
	var record initChipolataCompletion
	if len(result.data) > 256<<10 || initChipolataJSON(result.data, &record) != nil ||
		!initAllocationID.MatchString(record.SessionID) || !initCommitID.MatchString(record.Commit) ||
		record.Commit == input.Head {
		reason := errors.New("worker did not provide a valid completion")
		return nil, initChipolataUnresolved(host, input, "", errors.Join(reason, childErr))
	}
	if err := retire(record, childErr); err != nil {
		return nil, err
	}
	if len(record.View) == 0 || record.View[0] != '{' {
		return nil, nil
	}
	return record.View, nil
}

// The cook's terminal: Chipolata refuses to run without a colour terminal, and in Play Pen's tmux panes it knows its
// terminal by TMUX and TMUX_PANE.
func initChipolataEnv(host initHost, path string) []string {
	env := []string{"HOME=" + host.Home, "PATH=" + path + ":/usr/bin:/bin", "LC_ALL=C"}
	for _, key := range []string{"TERM", "COLORTERM", "TERM_PROGRAM", "REDUCE_MOTION", "NODETERM_NODE_ID", "TMUX", "TMUX_PANE"} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}

func initChipolataIdle(host initHost, base string, view json.RawMessage) {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	cmd := exec.CommandContext(ctx, filepath.Join(base, "bin/chipolata"), "--managed-idle")
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 5 * time.Second
	cmd.Dir = host.Home
	cmd.Env = initChipolataEnv(host, "/usr/bin")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(view), os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil && ctx.Err() == nil {
		fmt.Fprintf(os.Stderr, "jstack launch: cook retired; final screen closed (%v)\n", err)
	}
}
