package main

// This read-only client is shared with git-gate by a relative source link.
// GOPATH-mode relative imports embed the checkout path in the native binary.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type destinationState string

const (
	destinationUnmanaged      destinationState = "unmanaged"
	destinationProtectedCode  destinationState = "code"
	destinationProtectedPlans destinationState = "plans"
)

// Production resolves the account from the OS, or Chipolata names its owner's home outside the cook's sandbox.
// Tests supply a disposable login installation the same way, never by an env override a cook could set.
type destinationAccount struct {
	Home string
	UID  uint32
}

func installedDestinationAccount() (destinationAccount, error) {
	uid := os.Getuid()
	if uid != os.Geteuid() {
		return destinationAccount{}, errors.New("destination lookup requires the login user's identity")
	}
	account, err := user.LookupId(strconv.Itoa(uid))
	if err != nil {
		return destinationAccount{}, err
	}
	return destinationAccount{Home: account.HomeDir, UID: uint32(uid)}, nil
}

func installedDestinationHook(root string) (destinationState, error) {
	a, err := installedDestinationAccount()
	if err != nil {
		return "", err
	}
	return a.hook(root)
}

func installedLegacyLanding(root, slice string) (string, error) {
	a, err := installedDestinationAccount()
	if err != nil {
		return "", err
	}
	return a.legacyLanding(root, slice)
}

func (a destinationAccount) hook(root string) (destinationState, error) {
	var result struct {
		State       string
		Destination *struct{ Kind destinationState }
	}
	installed, err := a.query(&result, "__project-destination", root)
	if err != nil {
		return "", err
	}
	if !installed || result.State == "unmanaged" && result.Destination == nil {
		return destinationUnmanaged, nil
	}
	if result.State == "protected" && result.Destination != nil {
		switch result.Destination.Kind {
		case destinationProtectedCode, destinationProtectedPlans:
			return result.Destination.Kind, nil
		}
	}
	return "", errors.New("installed destination classifier did not prove a destination")
}

func (a destinationAccount) legacyLanding(root, slice string) (string, error) {
	var result struct{ Refusal *string }
	installed, err := a.query(&result, "__legacy-landing-destination", root, slice)
	if err != nil || !installed {
		return "", err
	}
	if result.Refusal == nil {
		return "", errors.New("installed destination classifier returned no landing decision")
	}
	return *result.Refusal, nil
}

func (a destinationAccount) query(result any, verb, root string, args ...string) (bool, error) {
	if !destinationAbsolute(root) || !destinationAbsolute(a.Home) || a.Home == "/" {
		return false, errors.New("destination lookup requires absolute checkout and account paths")
	}
	launcher, err := a.launcher()
	if err != nil || launcher == "" {
		return launcher != "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, launcher, append([]string{verb, root}, args...)...)
	// Neither the target checkout nor the legacy bridge supplies the answer.
	cmd.Dir = a.Home
	cmd.Env = []string{"HOME=" + a.Home, "PATH=/usr/bin:/bin", "LC_ALL=C"}
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err != nil {
		return true, fmt.Errorf("installed destination classifier failed: %w", err)
	}
	if err := json.Unmarshal(out, result); err != nil {
		return true, errors.New("installed destination classifier returned an invalid decision")
	}
	return true, nil
}

func destinationAbsolute(name string) bool {
	return filepath.IsAbs(name) && filepath.Clean(name) == name && !strings.ContainsAny(name, "\x00\r\n")
}

// Only an absent component below already verified ancestors means no
// installation. A missing launcher below an installed host is an error.
func (a destinationAccount) launcher() (string, error) {
	host := filepath.Join(a.Home, "Library", "Application Support", "jstack")
	p := "/"
	for _, child := range strings.Split(strings.TrimPrefix(host, "/"), "/") {
		p = filepath.Join(p, child)
		info, err := os.Lstat(p)
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		uid := info.Sys().(*syscall.Stat_t).Uid
		if !info.IsDir() || info.Mode().Perm()&0022 != 0 || uid != 0 && uid != a.UID ||
			p == host && (uid != a.UID || info.Mode().Perm()&0077 != 0) {
			return "", fmt.Errorf("unverifiable owner installation directory: %s", p)
		}
	}
	bin := filepath.Join(host, "bin")
	info, err := os.Lstat(bin)
	if err != nil {
		return "", err
	}
	if !info.IsDir() || info.Sys().(*syscall.Stat_t).Uid != a.UID || info.Mode().Perm()&0022 != 0 {
		return "", errors.New("installed destination classifier bin is not owner-controlled")
	}
	launcher := filepath.Join(bin, "jstack")
	info, err = os.Lstat(launcher)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Sys().(*syscall.Stat_t).Uid != a.UID || info.Mode().Perm()&0122 != 0100 {
		return "", errors.New("installed destination classifier is not an owner-controlled executable")
	}
	return launcher, nil
}
