package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// A kitchen checkout with the chef's public key in .git/jstack/owner.pub, and the matching private key.
func chefTestKitchen(t *testing.T) (initCheckout, ed25519.PrivateKey) {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "code")
	chefTestGit(t, "init", "-q", "--template=", "-b", "main", root)
	chefTestGit(t, "-C", root, "commit", "-qm", "first", "--allow-empty")
	c, err := initIdentity(root)
	if err != nil {
		t.Fatal(err)
	}
	key := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	if err := os.MkdirAll(filepath.Join(c.Common, "jstack"), 0700); err != nil {
		t.Fatal(err)
	}
	pub := hex.EncodeToString(key.Public().(ed25519.PublicKey)) + "\n"
	if err := os.WriteFile(filepath.Join(c.Common, "jstack", "owner.pub"), []byte(pub), 0600); err != nil {
		t.Fatal(err)
	}
	return c, key
}

func chefTestGit(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("/usr/bin/git", args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.test", "GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.test"}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func chefTestSign(t *testing.T, key ed25519.PrivateKey, e chefEnvelopeSigned) []byte {
	t.Helper()
	signed, err := chefSign(e, func(payload []byte) ([]byte, error) { return ed25519.Sign(key, payload), nil })
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

func TestChefCanonicalJSON(t *testing.T) {
	cases := map[string]string{
		`{"b":1,"a":[true,null,"x"]}`:                 `{"a":[true,null,"x"],"b":1}`,
		`{ "s": "\u2028<&>é\u001f\n\"\\/" }`:          `{"s":"` + "\u2028<&>é" + `\u001f\n\"\\/"}`,
		`{"n":-9007199254740991,"z":{"y":{},"x":[]}}`: `{"n":-9007199254740991,"z":{"x":[],"y":{}}}`,
		// Two supplementary keys sharing a high surrogate order by their low one, in either input order, and both sort
		// before U+FFFD, since UTF-16 orders them by their surrogates, 0xD83D < 0xFFFD.
		`{"😁":1,"\ufffd":3,"😀":2}`: `{"😀":2,"😁":1,"` + "\ufffd" + `":3}`,
		`{"😀":2,"😁":1}`:            `{"😀":2,"😁":1}`,
	}
	for in, want := range cases {
		got, err := canonicalJSON([]byte(in))
		if err != nil || string(got) != want {
			t.Errorf("canonicalJSON(%s) = %s, %v; want %s", in, got, err, want)
		}
	}
	for _, bad := range []string{`{"n":1.5}`, `{"n":1e3}`, `{"n":9007199254740992}`, `{"a":1,"a":2}`, `{"a":1} {}`} {
		if _, err := canonicalJSON([]byte(bad)); err == nil {
			t.Errorf("canonicalJSON(%s) accepted a value with no single canonical form", bad)
		}
	}
}

func TestChefSigned(t *testing.T) {
	c, key := chefTestKitchen(t)
	now := time.Unix(1_800_000_000, 0)
	envelope := chefEnvelopeSigned{Operation: "op-1", Destination: "kitchen.0123456789abcdef", Verb: "binding sign",
		Request: json.RawMessage(`{"scope":"fixture","namespace":"demo"}`), Time: now.Unix()}
	good := chefTestSign(t, key, envelope)

	got, err := chefSigned(c, good, "binding sign", now.Add(59*time.Second))
	if err != nil {
		t.Fatalf("a signed envelope within a minute was refused: %v", err)
	}
	if got.Operation != "op-1" || got.Destination != envelope.Destination || string(got.Request) != `{"namespace":"demo","scope":"fixture"}` {
		t.Fatalf("verified envelope = %+v, want its fields with the request canonical", got)
	}

	// The same request with its keys in another order is the same signed request.
	reordered := envelope
	reordered.Request = json.RawMessage(`{"namespace":"demo","scope":"fixture"}`)
	var wire chefSignedWire
	if err := json.Unmarshal(good, &wire); err != nil {
		t.Fatal(err)
	}
	wire.Envelope = reordered
	again, _ := json.Marshal(wire)
	if _, err := chefSigned(c, again, "binding sign", now); err != nil {
		t.Fatalf("reordered request keys broke the signature: %v", err)
	}

	tampered := envelope
	tampered.Request = json.RawMessage(`{"namespace":"other","scope":"fixture"}`)
	wire.Envelope = tampered
	forged, _ := json.Marshal(wire)

	other := ed25519.NewKeyFromSeed(append(make([]byte, ed25519.SeedSize-1), 1))
	cases := map[string]struct {
		input []byte
		verb  string
		now   time.Time
		code  string
	}{
		"tampered request": {forged, "binding sign", now, "bad-signature"},
		"another key":      {chefTestSign(t, other, envelope), "binding sign", now, "bad-signature"},
		"another verb":     {good, "binding revoke", now, "wrong-verb"},
		"stale":            {good, "binding sign", now.Add(61 * time.Second), "stale-request"},
		"from the future":  {good, "binding sign", now.Add(-61 * time.Second), "stale-request"},
		"unsigned":         {[]byte(`{"envelope":{"operation":"op-1"}}`), "binding sign", now, "unsigned"},
		"unknown field":    {[]byte(`{"envelope":{},"signature":"00","extra":1}`), "binding sign", now, "unsigned"},
	}
	for name, tc := range cases {
		_, err := chefSigned(c, tc.input, tc.verb, tc.now)
		var r refusal
		if !errors.As(err, &r) || r.Code != tc.code {
			t.Errorf("%s: got %v, want refusal %s", name, err, tc.code)
		}
	}
}
