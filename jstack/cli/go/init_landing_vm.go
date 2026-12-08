package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"syscall"
	"time"
)

const initLandingGuest = "/opt/jstack/libexec/jstack-landing-check"
const initLandingReady = "jstack-landing-v6\n"

var errInitLandingIncomplete = errors.New("the isolated landing runner did not return a complete result")
var errInitLandingDisposal = errors.New("delete disposable landing VM")
var initLandingImageDigest = regexp.MustCompile(`^[A-Za-z0-9._:/-]+@sha256:[a-f0-9]{64}$`)

type initLandingToolchain struct {
	Image string `json:"image"`
	Tart  string `json:"tart"`
	Guest string `json:"guest"`
}

func (tools initLandingToolchain) approvedPins() bool {
	return initLandingImageDigest.MatchString(tools.Image) && initInstallationID.MatchString(tools.Tart) && initInstallationID.MatchString(tools.Guest)
}

type initLandingGuestResult struct {
	initLandingBinding
	Frozen string                   `json:"frozen"`
	Repos  []initLandingRepo        `json:"repos"`
	Exits  []initLandingGuestStatus `json:"exits"`
}

type initLandingGuestStatus int

func (status *initLandingGuestStatus) UnmarshalJSON(data []byte) error {
	code, err := strconv.Atoi(string(data))
	if err != nil || code < 0 || code > 255 {
		return errors.New("missing or invalid guest exit status")
	}
	*status = initLandingGuestStatus(code)
	return nil
}

type initLandingCheckFailure struct{ Index, Status int }

func (failure *initLandingCheckFailure) Error() string {
	return fmt.Sprintf("landing check %d exited %d", failure.Index+1, failure.Status)
}

func initLandingFrozen(key string) bool {
	return key == "none" || initInstallationID.MatchString(key)
}

func initCheckLandingResult(reply []byte, request initLandingRequest) (initLandingGuestResult, error) {
	var result initLandingGuestResult
	decoder := json.NewDecoder(bytes.NewReader(reply))
	decoder.DisallowUnknownFields()
	if !json.Valid(reply) || decoder.Decode(&result) != nil || result.initLandingBinding != request.initLandingBinding ||
		result.Frozen != request.Frozen || !slices.Equal(result.Repos, request.Repos) || len(result.Exits) > len(request.Checks) {
		return initLandingGuestResult{}, fmt.Errorf("%w for this project, commit, allocation and check policy", errInitLandingIncomplete)
	}
	for i, status := range result.Exits {
		if status != 0 {
			if i != len(result.Exits)-1 {
				return initLandingGuestResult{}, errInitLandingIncomplete
			}
			return result, &initLandingCheckFailure{i, int(status)}
		}
	}
	if len(result.Exits) != len(request.Checks) {
		return initLandingGuestResult{}, fmt.Errorf("%w: not all approved landing checks ran", errInitLandingIncomplete)
	}
	return result, nil
}

func initLandingTart(host initHost) string {
	return filepath.Join(filepath.Dir(host.Executable), "tart.app", "Contents", "MacOS", "tart")
}

func (request *initLandingRequest) beginRun() error {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return err
	}
	request.Nonce = fmt.Sprintf("%x", nonce)
	return nil
}

func initRunLandingChecks(ctx context.Context, c initCheckout, host initHost, tools initLandingToolchain, scratch string, request initLandingRequest, diagnostics io.Writer) (out initLandingGuestResult, runErr error) {
	var empty initLandingGuestResult
	if !tools.approvedPins() || request.Nonce != "" {
		return empty, errors.New("install the exact approved Tart image, host and guest programs before checking")
	}
	tart := initLandingTart(host)
	store := filepath.Join(filepath.Dir(filepath.Dir(host.Executable)), "landing-vms")
	if err := host.local(tart, false); err != nil {
		return empty, fmt.Errorf("install the pinned Tart application alongside the owner launcher: %w", err)
	}
	if actual, err := initProgramID(tart); err != nil || actual != tools.Tart {
		return empty, errors.New("the installed Tart program does not match the approved toolchain")
	}
	home := filepath.Join(scratch, "tart-home")
	if err := os.Mkdir(home, 0700); err != nil {
		return empty, err
	}
	command := func(ctx context.Context, args ...string) *exec.Cmd {
		return initLandingTartCommand(ctx, tart, home, store, args...)
	}
	journal, err := initOpenLandingVMJournal(c, host, store, request.Project, tools, command, diagnostics)
	if err != nil {
		return empty, err
	}
	defer journal.close()
	if err := journal.recover(ctx); err != nil {
		return empty, err
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	if err := request.beginRun(); err != nil {
		return empty, err
	}
	intent, err := journal.claim(request.initLandingBinding)
	if err != nil {
		return empty, err
	}
	defer func() {
		if err := journal.recover(ctx); err != nil {
			out = empty
			runErr = errors.Join(runErr, err)
		}
	}()
	vm := journal.name(intent)
	clone := command(ctx, "clone", tools.Image, vm)
	clone.Stderr = diagnostics
	if err := journal.start(clone); err != nil {
		return empty, fmt.Errorf("start offline clone of the approved landing image: %w", err)
	}
	crashPoint("landing-vm-clone")
	if err := clone.Wait(); err != nil {
		return empty, fmt.Errorf("clone the approved cached image offline: %w", err)
	}
	intent.Phase = "boot"
	if err := journal.save(intent); err != nil {
		return empty, err
	}
	pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_DGRAM, 0)
	if err != nil {
		return empty, err
	}
	for _, fd := range pair {
		syscall.CloseOnExec(fd)
	}
	guest := os.NewFile(uintptr(pair[0]), "landing ethernet")
	discard := os.NewFile(uintptr(pair[1]), "discard landing ethernet")
	defer discard.Close()
	bootCtx, stopBoot := context.WithCancel(ctx)
	defer stopBoot()
	boot := command(bootCtx, "run", "--no-graphics", "--no-audio", "--no-clipboard", "--no-usb-accessories", "--net-fd=3", vm)
	boot.ExtraFiles = []*os.File{guest}
	boot.Stderr = diagnostics
	err = journal.start(boot)
	guest.Close()
	if err != nil {
		return empty, fmt.Errorf("start the isolated landing VM: %w", err)
	}
	crashPoint("landing-vm-boot")
	defer func() { stopBoot(); _ = boot.Wait() }()
	go func() { _, _ = io.Copy(io.Discard, discard) }()

	ready, stopReady := context.WithTimeout(ctx, 120*time.Second)
	defer stopReady()
	for {
		probe, cancel := context.WithTimeout(ready, 3*time.Second)
		out, err := command(probe, "exec", vm, initLandingGuest, "ready").Output()
		cancel()
		if err == nil && string(out) == initLandingReady {
			break
		}
		select {
		case <-ready.Done():
			var exit *exec.ExitError
			if errors.As(err, &exit) && len(exit.Stderr) != 0 {
				return empty, fmt.Errorf("the approved image's landing runner did not become ready: %s", bytes.TrimSpace(exit.Stderr))
			}
			if err != nil {
				return empty, fmt.Errorf("the approved image's landing runner did not become ready: %w", err)
			}
			return empty, errors.New("the approved image's guest agent did not identify the required landing runner")
		case <-time.After(time.Second):
		}
	}
	fingerprint, err := command(ready, "exec", vm, "/usr/bin/shasum", "-a", "256", initLandingGuest).Output()
	if err != nil {
		return empty, fmt.Errorf("identify the image-owned landing runner: %w", err)
	}
	guestID, path, ok := bytes.Cut(bytes.TrimSpace(fingerprint), []byte("  "))
	if !ok || string(path) != initLandingGuest || string(guestID) != tools.Guest {
		return empty, errors.New("the image's landing runner does not match the approved toolchain")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	reader, writer := io.Pipe()
	packed := make(chan error, 1)
	packCtx, stopPack := context.WithCancel(ctx)
	defer stopPack()
	go func() {
		err := initLandingPayload(packCtx, c.Root, scratch, request, writer)
		_ = writer.CloseWithError(err)
		packed <- err
	}()
	check := command(ctx, "exec", "-i", vm, initLandingGuest, "check")
	var output bytes.Buffer
	check.Stdin = reader
	check.Stdout = &initPatchSink{w: &output, left: 64 << 10}
	check.Stderr = diagnostics
	err = check.Run()
	reader.Close()
	stopPack()
	packErr := <-packed
	if ctx.Err() != nil {
		return empty, fmt.Errorf("the isolated landing check was stopped: %w", ctx.Err())
	}
	if err != nil {
		var exit *exec.ExitError
		if packErr == nil && errors.As(err, &exit) {
			return empty, fmt.Errorf("%w: %v", errInitLandingIncomplete, err)
		}
		return empty, fmt.Errorf("the isolated landing runner failed: %w", err)
	}
	if packErr != nil {
		return empty, fmt.Errorf("send the exact landing snapshot: %w", packErr)
	}
	return initCheckLandingResult(output.Bytes(), request)
}

func initLandingTartCommand(ctx context.Context, tart, home, store string, args ...string) *exec.Cmd {
	var cmd *exec.Cmd
	switch args[0] {
	case "run", "exec":
		// The boot command receives only the disconnected Ethernet endpoint.
		cmd = exec.CommandContext(ctx, tart, args...)
	default:
		// Tart clone can implicitly pull on a cache miss. Provision separately;
		// the broker never contacts a registry or prunes neighbouring VMs.
		cmd = exec.CommandContext(ctx, "/usr/bin/sandbox-exec", append([]string{
			"-p", "(version 1) (allow default) (deny network*)", tart,
		}, args...)...)
	}
	cmd.Env = []string{"HOME=" + home, "TART_HOME=" + store, "PATH=/usr/bin:/bin", "LC_ALL=C",
		"TART_CLONE_PRUNE_LIMIT=0", "TART_NO_AUTO_PRUNE=1"}
	return cmd
}
