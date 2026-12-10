package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"syscall"
	"time"
)

const initLocalHome = "Library/Application Support/jstack"

var initKeychainAccount = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_. -]{0,127}$`)

type initHost struct {
	Home, Executable, OMP, Grants string
	Owner                         uint32
}

// The login account's home folder, from its account record. A variable so the fixture broker
// (project_checkout_test.go) can point it at its throwaway account, as eventAccount is.
var initAccountHome = func() (string, error) {
	account, err := user.Current()
	if err != nil {
		return "", err
	}
	return account.HomeDir, nil
}

// Reads the owner key's seed through its helper (jstack/keychain), which keeps it sealed to the Secure Enclave and
// asks the chef for his fingerprint, naming this program, before it opens it. A variable so the fixture broker can
// refuse it outright: no fixture run may reach the chef's key, whatever route it takes.
var initKeychainSecret = ownerKeyRead

// Runs the installed helper beside the launcher: `read` prints the seed and a newline, or exits non-zero saying why.
func ownerKeyRead(ctx context.Context, h initHost, account string) ([]byte, error) {
	helper := filepath.Join(filepath.Dir(h.Executable), "owner-key")
	if err := h.local(helper, false); err != nil {
		return nil, fmt.Errorf("install the owner key helper with jstack/harness/go/install-account.sh: %w", err)
	}
	cmd := exec.CommandContext(ctx, helper, "read", "--account", account)
	cmd.Dir = h.Home
	cmd.Env = []string{"HOME=" + h.Home, "PATH=/usr/bin:/bin", "LC_ALL=C"}
	out, err := cmd.Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) && len(bytes.TrimSpace(exit.Stderr)) > 0 {
		return nil, errors.New(string(bytes.TrimSpace(exit.Stderr)))
	}
	return out, err
}

func initHostPaths() (initHost, error) {
	var h initHost
	if runtime.GOOS != "darwin" || os.Getuid() == 0 || os.Geteuid() != os.Getuid() {
		return h, errors.New("use jstack as your normal login user on the Mac, never with sudo")
	}
	home, err := initAccountHome()
	if err != nil {
		return h, err
	}
	base := filepath.Join(home, initLocalHome)
	return initHost{home, filepath.Join(base, "bin", "jstack"), filepath.Join(base, "bin", "omp"), filepath.Join(base, "grants"), uint32(os.Getuid())}, nil
}

// This rejects checkout-relative paths, symlinks and files writable by another
// user. It does not pretend to isolate other host processes with the same UID.
func (h initHost) local(path string, directory bool) error {
	for p := path; ; p = filepath.Dir(p) {
		st, err := os.Lstat(p)
		if err != nil {
			return err
		}
		uid := st.Sys().(*syscall.Stat_t).Uid
		if (p == path && uid != h.Owner) || (uid != 0 && uid != h.Owner) || st.Mode().Perm()&0022 != 0 ||
			((p != path || directory) && !st.IsDir()) || (p == path && !directory && !st.Mode().IsRegular()) {
			return fmt.Errorf("%s must be owned by you and not writable by other users", path)
		}
		if p == "/" {
			return nil
		}
	}
}

func initInstalled() (initHost, error) {
	h, err := initHostPaths()
	if err != nil {
		return h, err
	}
	exe, err := os.Executable()
	if err != nil || exe != h.Executable || h.local(h.Executable, false) != nil {
		return h, fmt.Errorf("use your installed launcher at %s, not a copy in a checkout or guest", h.Executable)
	}
	return h, nil
}

func (h initHost) cookProfile(id string) error {
	// Nodeterm invokes profiles by ID. A profile edited since init is not
	// authority to run a different command on the host.
	settings := filepath.Join(h.Home, "Library", "Application Support", "node-terminal", "settings.json")
	b, err := os.ReadFile(settings)
	if err != nil {
		return fmt.Errorf("read Nodeterm cook profile: %w", err)
	}
	var file struct {
		CustomAgents []struct {
			ID        string `json:"id"`
			LaunchCmd string `json:"launchCmd"`
		} `json:"customAgents"`
	}
	if err := json.Unmarshal(b, &file); err != nil {
		return fmt.Errorf("read Nodeterm cook profiles: %w", err)
	}
	command := shellQuote(h.Executable) + " launch cook"
	found := false
	for _, profile := range file.CustomAgents {
		if profile.ID != id {
			continue
		}
		if found || profile.LaunchCmd != command {
			return fmt.Errorf("set the single Nodeterm profile %q to launch exactly: %s", id, command)
		}
		found = true
	}
	if !found {
		return fmt.Errorf("set Nodeterm profile %q to launch exactly: %s", id, command)
	}
	return nil
}

func (h initHost) ownerSign(account string, public ed25519.PublicKey, grant []byte) ([]byte, error) {
	signatures, err := h.ownerSignAll(account, public, grant)
	if err != nil {
		return nil, err
	}
	return signatures[0], nil
}

// Signs every payload with one read of the owner key, so a verb that signs two things asks the chef once.
func (h initHost) ownerSignAll(account string, public ed25519.PublicKey, payloads ...[]byte) ([][]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	secret, err := initKeychainSecret(ctx, h, account)
	defer clear(secret)
	if err != nil {
		return nil, fmt.Errorf("nothing was signed, as the chef's key was not given: %w", err)
	}
	if len(secret) != 2*ed25519.SeedSize+1 || secret[len(secret)-1] != '\n' {
		return nil, errors.New("the owner-key helper gave no jstack owner key")
	}
	var seed [ed25519.SeedSize]byte
	defer clear(seed[:])
	if _, err := hex.Decode(seed[:], secret[:len(secret)-1]); err != nil {
		return nil, errors.New("the owner-key helper gave no jstack owner key")
	}
	key := ed25519.NewKeyFromSeed(seed[:])
	defer clear(key)
	if !key.Public().(ed25519.PublicKey).Equal(public) {
		return nil, errors.New("the chef's key does not match this checkout's owner key")
	}
	signatures := make([][]byte, len(payloads))
	for i, payload := range payloads {
		signatures[i] = ed25519.Sign(key, payload)
	}
	return signatures, nil
}
