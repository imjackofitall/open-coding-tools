package main

import (
	"crypto/ed25519"
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// A checkout whose origin pushes to one bare remote, with a submodule checkout at vendor/x whose up does too.
func signPushCheckout(t *testing.T) (dir, origin, up string) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	origin, up = t.TempDir(), t.TempDir()
	chefTestGit(t, "-C", dir, "init", "-q")
	chefTestGit(t, "-C", dir, "remote", "add", "origin", origin)
	sub := filepath.Join(dir, "vendor", "x")
	chefTestGit(t, "init", "-q", sub)
	chefTestGit(t, "-C", sub, "remote", "add", "up", up)
	return dir, origin, up
}

func TestSignPushBuildsAnEnvelopeIntegrateVerifies(t *testing.T) {
	dir, origin, up := signPushCheckout(t)
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	a, err := signPushParse([]string{"--remote", "origin", "--ref=refs/heads/main", "--commit", "abc123", "--submodule", "vendor/x=up:refs/heads/main:def456", "--operation", "op-1", "--owner", "chef"})
	if err != nil {
		t.Fatal(err)
	}
	if err := signPushResolve(dir, &a); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	wire, err := signPush(a, now, func(payload []byte) ([]byte, error) { return ed25519.Sign(private, payload), nil })
	if err != nil {
		t.Fatal(err)
	}
	e, err := chefVerify(public, wire, "integrate push", now)
	if err != nil {
		t.Fatalf("integrate would refuse the signed push: %v", err)
	}
	var got signPushRequest
	if err := json.Unmarshal(e.Request, &got); err != nil {
		t.Fatal(err)
	}
	code, err := initIdentity(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := signPushRequest{"origin", origin, "refs/heads/main", "abc123", []signPushSubmodule{{"vendor/x", "up", up, "refs/heads/main", "def456"}}}
	if e.Destination != kitchenID(code, "unbound") || e.Operation != "op-1" || !reflect.DeepEqual(got, want) {
		t.Fatalf("signed %+v request %+v, want destination %s, operation op-1, request %+v", e, got, kitchenID(code, "unbound"), want)
	}
	other, _, _ := ed25519.GenerateKey(nil)
	if _, err := chefVerify(other, wire, "integrate push", now); err == nil {
		t.Fatal("another key verified the chef's push")
	}
}

// A remote that pushes to more than one URL, or none, cannot be signed: the chef signs exactly one URL.
func TestSignPushRefusesARemoteWithoutOnePushURL(t *testing.T) {
	dir, origin, _ := signPushCheckout(t)
	chefTestGit(t, "-C", dir, "remote", "set-url", "--add", "--push", "origin", origin)
	chefTestGit(t, "-C", dir, "remote", "set-url", "--add", "--push", "origin", t.TempDir())
	for _, args := range [][]string{
		{"--remote", "origin", "--ref", "refs/heads/main", "--commit", "abc123", "--operation", "op-1", "--owner", "chef"},
		{"--remote", "missing", "--ref", "refs/heads/main", "--commit", "abc123", "--operation", "op-1", "--owner", "chef"},
	} {
		a, err := signPushParse(args)
		if err != nil {
			t.Fatal(err)
		}
		if err := signPushResolve(dir, &a); err == nil || !strings.Contains(err.Error(), "exactly one push URL") {
			t.Fatalf("%s: %v", args[1], err)
		}
	}
}
