package main

// jstack sign push: the chef signs one push for integrate to make after it lands. integrate pushes nothing it is not
// given a push signed this way for, so an agent landing a slice cannot publish on its own.

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const signPushUsage = "usage: jstack sign push --remote R --ref REF --commit SHA [--submodule PATH=REMOTE:REF:SHA ...] --operation ID --owner ACCOUNT [--out FILE]"

// The request integrate checks: exactly what it may push, and where.
type signPushSubmodule struct {
	Path   string `json:"path"`
	Remote string `json:"remote"`
	Ref    string `json:"ref"`
	Commit string `json:"commit"`
}

type signPushRequest struct {
	Remote     string              `json:"remote"`
	Ref        string              `json:"ref"`
	Commit     string              `json:"commit"`
	Submodules []signPushSubmodule `json:"submodules"`
}

type signPushArgs struct {
	request               signPushRequest
	operation, owner, out string
}

func runSignCLI(args []string) int {
	if len(args) == 0 || args[0] != "push" {
		fmt.Fprintln(os.Stderr, signPushUsage)
		return 2
	}
	a, err := signPushParse(args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, signPushUsage+"\njstack: error: "+err.Error())
		return 2
	}
	public, err := signPushOwnerKey()
	if err != nil {
		fmt.Fprintln(os.Stderr, "jstack: error: "+err.Error())
		return 1
	}
	host, err := initHostPaths()
	if err != nil {
		fmt.Fprintln(os.Stderr, "jstack: error: "+err.Error())
		return 1
	}
	wire, err := signPush(a, time.Now(), func(payload []byte) ([]byte, error) {
		return host.ownerSign(a.owner, public, payload)
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "jstack: error: "+err.Error())
		return 1
	}
	wire = append(wire, '\n')
	if a.out == "" {
		_, err = os.Stdout.Write(wire)
	} else {
		err = os.WriteFile(a.out, wire, 0600)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "jstack: error: "+err.Error())
		return 1
	}
	return 0
}

// The envelope integrate verifies: verb "integrate push", destination "unbound", since only an unbound kitchen pushes
// this way.
func signPush(a signPushArgs, now time.Time, sign func([]byte) ([]byte, error)) ([]byte, error) {
	request, err := json.Marshal(a.request)
	if err != nil {
		return nil, err
	}
	return chefSign(chefEnvelopeSigned{Operation: a.operation, Destination: "unbound", Verb: "integrate push", Request: request, Time: now.Unix()}, sign)
}

// The chef's public key from the main checkout's .git/jstack/owner.pub, which the Keychain key must match.
func signPushOwnerKey() (ed25519.PublicKey, error) {
	out, err := exec.Command("git", "rev-parse", "--path-format=absolute", "--git-common-dir").Output()
	if err != nil {
		return nil, errors.New("run jstack sign push inside the kitchen's checkout")
	}
	b, err := os.ReadFile(filepath.Join(strings.TrimSpace(string(out)), "jstack", "owner.pub"))
	if err != nil {
		return nil, errors.New("no owner key in this checkout; provision the dashboard owner key first")
	}
	key, err := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(key) != ed25519.PublicKeySize {
		return nil, errors.New("invalid checkout owner public key")
	}
	return ed25519.PublicKey(key), nil
}

func signPushParse(args []string) (signPushArgs, error) {
	a := signPushArgs{request: signPushRequest{Submodules: []signPushSubmodule{}}}
	values := map[string]*string{"--remote": &a.request.Remote, "--ref": &a.request.Ref, "--commit": &a.request.Commit, "--operation": &a.operation, "--owner": &a.owner, "--out": &a.out}
	for i := 0; i < len(args); i++ {
		key, value, inline := strings.Cut(args[i], "=")
		if !inline {
			if i+1 >= len(args) {
				return a, fmt.Errorf("%s needs a value", key)
			}
			i++
			value = args[i]
		}
		if key == "--submodule" {
			path, rest, ok := strings.Cut(value, "=")
			parts := strings.Split(rest, ":")
			if !ok || path == "" || len(parts) != 3 || parts[0] == "" || parts[1] == "" || parts[2] == "" {
				return a, fmt.Errorf("--submodule takes PATH=REMOTE:REF:SHA, not %q", value)
			}
			a.request.Submodules = append(a.request.Submodules, signPushSubmodule{path, parts[0], parts[1], parts[2]})
			continue
		}
		target, ok := values[key]
		if !ok {
			return a, fmt.Errorf("unknown option %q", key)
		}
		*target = value
	}
	for _, need := range []string{"--remote", "--ref", "--commit", "--operation", "--owner"} {
		if *values[need] == "" {
			return a, errors.New(need + " is required")
		}
	}
	return a, nil
}
