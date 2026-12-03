package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

const initOMPVersion = "19.4.1"
const initProviderMaxFrame = 16 << 20

type initProvider struct{ Executable, Home, Model string }

type initProviderPipe struct {
	in io.WriteCloser
	out *bufio.Scanner
	cmd *exec.Cmd
}

func initProviderProcess(cmd *exec.Cmd) (*initProviderPipe, error) {
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return nil, err
	}
	scan := bufio.NewScanner(out)
	scan.Buffer(make([]byte, 64<<10), initProviderMaxFrame)
	return &initProviderPipe{in, scan, cmd}, nil
}

func (p *initProviderPipe) receive(to any) error {
	if !p.out.Scan() {
		if err := p.out.Err(); err != nil {
			return err
		}
		return io.EOF
	}
	if err := json.Unmarshal(p.out.Bytes(), to); err != nil {
		return errors.New("invalid provider relay frame")
	}
	return nil
}

func (p *initProviderPipe) ready(requireVersion string) error {
	var frame struct {
		Ready bool `json:"ready"`
		Version string `json:"version"`
	}
	// The timer only guards startup: close the child and its pipe if it never
	// announces readiness, without imposing a deadline on the whole session.
	guard := time.AfterFunc(15*time.Second, func() { _ = p.cmd.Process.Kill() })
	err := p.receive(&frame)
	inTime := guard.Stop()
	if err != nil || !inTime || !frame.Ready || (requireVersion != "" && frame.Version != requireVersion) {
		return errors.New("provider relay did not start with the expected protocol and version")
	}
	return nil
}

func (p *initProviderPipe) close() {
	_ = p.cmd.Process.Kill()
	p.in.Close()
	_ = p.cmd.Wait()
}

func initHostProvider(ctx context.Context, profile initProvider, runtimeDir string) (*initProviderPipe, error) {
	// Exact selectors can still take configured fallbacks in omp. This overlay
	// is not read from the checkout and applies only to the host gateway child.
	override := filepath.Join(runtimeDir, "provider-settings.yml")
	if err := os.WriteFile(override, []byte("retry:\n  modelFallback: false\n"), 0600); err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, profile.Executable, "--config", override, "auth-gateway", "stdio")
	cmd.Dir = runtimeDir
	cmd.Env = []string{"HOME="+profile.Home, "PATH=/usr/bin:/bin", "LC_ALL=C"}
	cmd.WaitDelay = 3*time.Second
	// Keep raw provider diagnostics off the guest's wire, including error bodies.
	cmd.Stderr = io.Discard
	p, err := initProviderProcess(cmd)
	if err != nil {
		return nil, err
	}
	if err := p.ready(initOMPVersion); err != nil {
		p.close()
		return nil, err
	}
	request := initProviderFrame{ID: 1, Method: "GET", Path: "/v1/pi/models"}
	guard := time.AfterFunc(15*time.Second, func() { _ = p.cmd.Process.Kill() })
	reply, err := initProviderExchange(p, request, profile.Model)
	inTime := guard.Stop()
	if err != nil || !inTime || reply.Status != 200 {
		p.close()
		return nil, fmt.Errorf("model %s is not available through the Mac's existing omp provider", profile.Model)
	}
	return p, nil
}

func initProviderExchange(host *initProviderPipe, request initProviderFrame, model string) (initProviderReply, error) {
	var reply initProviderReply
	if err := json.NewEncoder(host.in).Encode(request); err != nil {
		return reply, err
	}
	if err := host.receive(&reply); err != nil {
		return reply, err
	}
	return initProviderReplyFor(reply, request, model)
}

func initRelayProvider(guest, host *initProviderPipe, model string) error {
	out := json.NewEncoder(guest.in)
	for guest.out.Scan() {
		request, err := initProviderRequest(guest.out.Bytes(), model)
		if err != nil {
			return errors.New("guest attempted an unapproved provider request")
		}
		reply, err := initProviderExchange(host, request, model)
		if err != nil {
			return errors.New("host provider relay ended before returning a valid response")
		}
		if err := out.Encode(reply); err != nil {
			return err
		}
	}
	if err := guest.out.Err(); err != nil {
		return err
	}
	return io.EOF
}
