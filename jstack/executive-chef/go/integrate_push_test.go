package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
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

// A push the chef signed for this checkout as operation op-1.
func signedPush(t *testing.T, root string, key ed25519.PrivateKey, request map[string]any) string {
	t.Helper()
	return signedPushFor(t, key, "op-1", ownDestination(t, root), request)
}

func ownDestination(t *testing.T, root string) string {
	t.Helper()
	destination, err := integrationDestination(root)
	if err != nil {
		t.Fatal(err)
	}
	return destination
}

func signedPushFor(t *testing.T, key ed25519.PrivateKey, operation, destination string, request map[string]any) string {
	t.Helper()
	raw, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := chefSign(chefEnvelopeSigned{Operation: operation, Destination: destination, Verb: "integrate push", Request: raw, Time: time.Now().Unix()},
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

// The one push URL of the kitchen's origin, as jstack sign push resolves it.
func pushURL(t *testing.T, root string) string {
	t.Helper()
	return strings.TrimSpace(git(root, "remote", "get-url", "--push", "origin").stdout)
}

// The destination another code checkout's pushes are signed for.
func otherCheckoutDestination(t *testing.T) string {
	t.Helper()
	other, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if r := git(other, "init", "-q"); r.code != 0 {
		t.Fatal(r.stderr)
	}
	return ownDestination(t, other)
}

// Counts the pushes that reach a bare remote, as a pre-receive hook sees them.
func countPushes(t *testing.T, bare string) func() int {
	t.Helper()
	count := filepath.Join(t.TempDir(), "pushes")
	hook := "#!/bin/sh\ncat >/dev/null\necho push >> '" + count + "'\n"
	if err := os.WriteFile(filepath.Join(bare, "hooks", "pre-receive"), []byte(hook), 0o755); err != nil {
		t.Fatal(err)
	}
	return func() int {
		data, _ := os.ReadFile(count)
		return strings.Count(string(data), "push\n")
	}
}

// Runs land with stdout captured, as integrate --json writes it.
func landOutput(t *testing.T, land func(...string) int, extra ...string) (int, string) {
	t.Helper()
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout := os.Stdout
	os.Stdout = write
	done := make(chan []byte)
	go func() {
		out, _ := io.ReadAll(read)
		done <- out
	}()
	code := land(extra...)
	os.Stdout = stdout
	write.Close()
	return code, string(<-done)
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
	valid := map[string]any{"remote": "origin", "url": pushURL(t, root), "ref": "refs/heads/main", "commit": head, "submodules": []any{}}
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
		{"another url", signedPush(t, root, key, with("url", t.TempDir()))},
		{"another checkout", signedPushFor(t, key, "op-1", otherCheckoutDestination(t), valid)},
		{"every unbound kitchen", signedPushFor(t, key, "op-1", "unbound", valid)},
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

// integrate writes the in-repo board's trail and records, so it is an old source writer: a switching kitchen refuses
// it, and the cutover's fence, the old source lock held alone, holds it back until the fence lets go.
func TestIntegrateWaitsForTheCutoverFence(t *testing.T) {
	root, main, _, _, remoteRefs, land := pushKitchen(t)
	before := remoteRefs()
	binding := filepath.Join(root, ".git", "jstack", "binding.json")
	lock, err := os.OpenFile(filepath.Join(root, ".git", "jstack", "old-source.lock"), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout := os.Stdout
	os.Stdout = write
	done := make(chan int, 1)
	go func() { done <- land() }()
	select {
	case code := <-done:
		os.Stdout = stdout
		t.Fatalf("integrate ran past the fence: exit %d", code)
	case <-time.After(500 * time.Millisecond):
	}
	if err := os.WriteFile(binding, []byte(`{"state":"switching"}`), 0600); err != nil {
		t.Fatal(err)
	}
	syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	code := <-done
	os.Stdout = stdout
	write.Close()
	out, _ := io.ReadAll(read)
	if code != 3 || !strings.Contains(string(out), `"cutover"`) {
		t.Fatalf("integrate after the fence: exit %d, %s", code, out)
	}
	if mainAt(root) != main || remoteRefs() != before || exists(filepath.Join(root, "work", "trail.tsv")) {
		t.Fatal("a fenced integrate changed something")
	}
}

// A switching kitchen refuses integrate with no fence held too, since the cutover may take its fence at any moment.
func TestIntegrateRefusesWhileSwitching(t *testing.T) {
	root, main, _, _, _, land := pushKitchen(t)
	if err := os.WriteFile(filepath.Join(root, ".git", "jstack", "binding.json"), []byte(`{"state":"switching"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if code := land(); code != 3 || mainAt(root) != main || exists(filepath.Join(root, "work", "trail.tsv")) {
		t.Fatalf("a switching kitchen's integrate exit %d, main %s", code, mainAt(root))
	}
}

// A remote that resolves to more than the one URL the chef signed would publish more widely than signed.
func TestIntegratePushRefusesASecondPushURL(t *testing.T) {
	root, main, head, key, remoteRefs, land := pushKitchen(t)
	bare := pushURL(t, root)
	file := signedPush(t, root, key, map[string]any{"remote": "origin", "url": bare, "ref": "refs/heads/main", "commit": head, "submodules": []any{}})
	second := t.TempDir()
	git(second, "init", "-q", "--bare")
	for _, url := range []string{bare, second} {
		if r := git(root, "remote", "set-url", "--add", "--push", "origin", url); r.code != 0 {
			t.Fatal(r.stderr)
		}
	}
	before := remoteRefs()
	code, out := landOutput(t, land, "--push", file)
	if code != 3 || !strings.Contains(out, `"push-remote"`) {
		t.Fatalf("integrate exit %d, %s", code, out)
	}
	if mainAt(root) != main || remoteRefs() != before || git(second, "for-each-ref").stdout != "" {
		t.Fatal("a refused push landed or pushed")
	}
}

// Git configuration cannot widen the signed push: no tags follow it, no submodule is pushed with it.
func TestIntegratePushesOnlyTheSignedRef(t *testing.T) {
	root, main, head, key, remoteRefs, land := pushKitchen(t)
	for _, args := range [][]string{
		{"config", "push.followTags", "true"},
		{"config", "push.recurseSubmodules", "on-demand"},
		{"config", "remote.origin.push", "refs/tags/*:refs/tags/*"},
		{"tag", "-a", "-m", "release", "v1", head},
	} {
		if r := git(root, args...); r.code != 0 {
			t.Fatalf("git %v: %s", args, r.stderr)
		}
	}
	want := strings.ReplaceAll(remoteRefs(), main, head)
	file := signedPush(t, root, key, map[string]any{"remote": "origin", "url": pushURL(t, root), "ref": "refs/heads/main", "commit": head, "submodules": []any{}})
	if code := land("--push", file); code != 0 {
		t.Fatalf("integrate exit %d", code)
	}
	if after := remoteRefs(); after != want {
		t.Fatalf("remote refs after the signed push:\n%s\nwant only main moved:\n%s", after, want)
	}
}

// The push is its own durable record: a repeat of the same operation answers from it and never pushes again, here
// with the remote gone so any network call would fail.
func TestIntegratePushRepeatAnswersFromItsRecord(t *testing.T) {
	root, _, head, key, remoteRefs, land := pushKitchen(t)
	bare := pushURL(t, root)
	pushes := countPushes(t, bare)
	file := signedPush(t, root, key, map[string]any{"remote": "origin", "url": bare, "ref": "refs/heads/main", "commit": head, "submodules": []any{}})
	if code := land("--push", file); code != 0 || pushes() != 1 {
		t.Fatalf("first push exit %d, %d pushes", code, pushes())
	}
	refs := remoteRefs()
	moved := bare + ".away"
	if err := os.Rename(bare, moved); err != nil {
		t.Fatal(err)
	}
	code, out := landOutput(t, land, "--push", file)
	if err := os.Rename(moved, bare); err != nil {
		t.Fatal(err)
	}
	if code != 0 || !strings.Contains(out, `"state": "pushed"`) {
		t.Fatalf("repeat exit %d, %s", code, out)
	}
	if pushes() != 1 || remoteRefs() != refs {
		t.Fatalf("the repeat pushed again: %d pushes", pushes())
	}
}

// A push recorded as started whose commit the remote does not hold may have been cut short: it is interrupted, and
// recovery never pushes it again.
func TestIntegratePushStartedButNotHeldIsInterrupted(t *testing.T) {
	root, main, head, key, remoteRefs, land := pushKitchen(t)
	bare := pushURL(t, root)
	pushes := countPushes(t, bare)
	file := signedPush(t, root, key, map[string]any{"remote": "origin", "url": bare, "ref": "refs/heads/main", "commit": head, "submodules": []any{}})
	wire, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	id := ownDestination(t, root) + "/chef/op-1"
	dir := filepath.Join(root, ".git", "jstack", "operations")
	if err := durableWrite(dir, integrationPushRecordFile(id), integrationPushRecord{ID: id, Envelope: json.RawMessage(strings.TrimSpace(string(wire))), State: "started"}, true); err != nil {
		t.Fatal(err)
	}
	before := remoteRefs()
	code, out := landOutput(t, land, "--push", file)
	if code == 0 || !strings.Contains(out, `"push-interrupted"`) || !strings.Contains(out, `"state": "interrupted"`) {
		t.Fatalf("exit %d, %s", code, out)
	}
	if pushes() != 0 || remoteRefs() != before || mainAt(root) != main {
		t.Fatal("recovery pushed or landed")
	}
}
