package main

import (
	"crypto/ed25519"
	"encoding/json"
	"reflect"
	"testing"
	"time"
)

func TestSignPushBuildsAnEnvelopeIntegrateVerifies(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	a, err := signPushParse([]string{"--remote", "origin", "--ref=refs/heads/main", "--commit", "abc123", "--submodule", "vendor/x=up:refs/heads/main:def456", "--operation", "op-1", "--owner", "chef"})
	if err != nil {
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
	want := signPushRequest{"origin", "refs/heads/main", "abc123", []signPushSubmodule{{"vendor/x", "up", "refs/heads/main", "def456"}}}
	if e.Destination != "unbound" || e.Operation != "op-1" || !reflect.DeepEqual(got, want) {
		t.Fatalf("signed %+v request %+v, want destination unbound, operation op-1, request %+v", e, got, want)
	}
	other, _, _ := ed25519.GenerateKey(nil)
	if _, err := chefVerify(other, wire, "integrate push", now); err == nil {
		t.Fatal("another key verified the chef's push")
	}
}
