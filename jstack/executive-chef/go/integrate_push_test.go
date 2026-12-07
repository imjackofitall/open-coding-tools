package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A kitchen from receiptKitchen whose main tracks a local bare remote, with the chef's key in .git/jstack/owner.pub.
func pushKitchen(t *testing.T) (root, main, head string, private ed25519.PrivateKey, remoteRefs func() string, land func(...string) int) {
	t.Helper()
	root, main, head, write, host := receiptKitchen(t)
	t.Chdir(root)
	write(nil, nil)
	bare := t.TempDir()
	for _, args := range [][]string{{"init", "-q", "--bare", bare}, {"remote", "add", "origin", bare}, {"push", "-q", "origin", "main"}, {"config", "branch.main.remote", "origin"}} {
		if r := git(root, args...); r.code != 0 {
			t.Fatalf("git %v: %s", args, r.stderr)
		}
	}
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, ".git", "jstack"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".git", "jstack", "owner.pub"), []byte(hex.EncodeToString(public)+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	remoteRefs = func() string { return git(root, "ls-remote", bare).stdout }
	land = func(extra ...string) int {
		return integrateWithFence(append([]string{"A", "--keep-open", "--trail", "work/trail.tsv", "--json"}, extra...), host.legacyLanding)
	}
	return root, main, head, private, remoteRefs, land
}

func signedPush(t *testing.T, root string, key ed25519.PrivateKey, request map[string]any) string {
	t.Helper()
	raw, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := chefSign(chefEnvelopeSigned{Operation: "op-1", Destination: "unbound", Verb: "integrate push", Request: raw, Time: time.Now().Unix()},
		func(payload []byte) ([]byte, error) { return ed25519.Sign(key, payload), nil })
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "push.json")
	if err := os.WriteFile(file, wire, 0600); err != nil {
		t.Fatal(err)
	}
	return file
}

func mainAt(root string) string { return strings.TrimSpace(git(root, "rev-parse", "main").stdout) }

func TestIntegrateWithoutPushLandsLocally(t *testing.T) {
	root, _, head, _, remoteRefs, land := pushKitchen(t)
	before := remoteRefs()
	if code := land(); code != 0 {
		t.Fatalf("integrate exit %d, want 0", code)
	}
	if mainAt(root) != head {
		t.Fatalf("main = %s, want %s", mainAt(root), head)
	}
	if after := remoteRefs(); after != before {
		t.Fatalf("integrate pushed without a signed push:\n%s\nwas\n%s", after, before)
	}
}

func TestIntegrateRefusesAnyPushTheChefDidNotSign(t *testing.T) {
	root, main, head, key, remoteRefs, land := pushKitchen(t)
	before := remoteRefs()
	_, other, _ := ed25519.GenerateKey(nil)
	valid := map[string]any{"remote": "origin", "ref": "refs/heads/main", "commit": head, "submodules": []any{}}
	with := func(field string, value any) map[string]any {
		r := map[string]any{}
		for k, v := range valid {
			r[k] = v
		}
		r[field] = value
		return r
	}
	for _, tc := range []struct{ name, file string }{
		{"no file", filepath.Join(t.TempDir(), "missing.json")},
		{"another key", signedPush(t, root, other, valid)},
		{"another commit", signedPush(t, root, key, with("commit", main))},
		{"another remote", signedPush(t, root, key, with("remote", "upstream"))},
		{"another ref", signedPush(t, root, key, with("ref", "refs/heads/release"))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if code := land("--push", tc.file); code != 3 {
				t.Fatalf("integrate exit %d, want 3", code)
			}
			if mainAt(root) != main {
				t.Fatalf("main moved to %s on a refused push", mainAt(root))
			}
			if after := remoteRefs(); after != before {
				t.Fatalf("remote changed on a refused push:\n%s", after)
			}
			if exists(filepath.Join(root, "work", "trail.tsv")) {
				t.Fatal("a refused push wrote the trail")
			}
		})
	}
	file := signedPush(t, root, key, valid)
	if code := land("--push", file); code != 0 {
		t.Fatalf("integrate with the chef's push exit %d, want 0", code)
	}
	if mainAt(root) != head {
		t.Fatalf("main = %s, want the signed %s", mainAt(root), head)
	}
	want := strings.ReplaceAll(before, main, head)
	if after := remoteRefs(); after != want {
		t.Fatalf("remote refs after the signed push:\n%s\nwant\n%s", after, want)
	}
}

func TestIntegrateRefusesInABoundKitchen(t *testing.T) {
	root, main, _, _, remoteRefs, land := pushKitchen(t)
	before := remoteRefs()
	if err := os.WriteFile(filepath.Join(root, ".git", "jstack", "binding.json"), []byte(`{"state":"live"}`), 0600); err != nil {
		t.Fatal(err)
	}
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout := os.Stdout
	os.Stdout = write
	code := land()
	os.Stdout = stdout
	write.Close()
	out, _ := io.ReadAll(read)
	if code != 3 {
		t.Fatalf("integrate exit %d in a bound kitchen, want 3", code)
	}
	if !strings.Contains(string(out), `"bound"`) || !strings.Contains(string(out), "use land") || !strings.Contains(string(out), "level 3") {
		t.Fatalf("refusal does not name land and level 3: %s", out)
	}
	if mainAt(root) != main || remoteRefs() != before || exists(filepath.Join(root, "work", "trail.tsv")) {
		t.Fatal("a bound kitchen's integrate changed something")
	}
}
