package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestVerifyCardRefusesChangedCheckBundleWithoutWriting(t *testing.T) {
	f := newChefFixture(t)
	code, ctx := f.place.code, f.place.ctx
	wrapper := filepath.Join(code.Root, "jstack-checks/gate.sh")
	writeSkillFixture(t, wrapper, "# approved wrapper\n")
	writeSkillFixture(t, filepath.Join(code.Root, "jstack-card-checks.json"),
		`{"checks":[{"id":"fixture","run":["/bin/sh","jstack-checks/gate.sh"]}]}`)
	chefTestGit(t, "-C", code.Root, "add", "jstack-checks", "jstack-card-checks.json")
	chefTestGit(t, "-C", code.Root, "commit", "-qm", "approve check bundle")
	revision := strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD"))
	b := f.bind("fixture")
	if r := f.run(f.place.bindingScope(b), "binding scope", "scope-1",
		bindingScopeRequest{b.Digest, []string{"src"}, []string{"verify"}, revision}); r.Status != "done" {
		t.Fatalf("binding scope: %+v", r)
	}
	b = f.live()
	f.config("trail = \".plans/trail\"\n")
	card, err := os.ReadFile("../../dashboard/fixtures/kitchen/.plans/studio/cards/PS-3.md")
	if err != nil {
		t.Fatal(err)
	}
	review := strings.Replace(string(card), "status: ready", "status: review", 1)
	review = strings.Replace(review, "command: npm test -- export", "check: fixture\n    command: sh jstack-checks/gate.sh", 1)
	writeSkillFixture(t, filepath.Join(f.plans.Root, ".plans/demo/studio/cards/PS-3.md"), review)
	chefTestGit(t, "-C", f.plans.Root, "add", ".plans")
	chefTestGit(t, "-C", f.plans.Root, "commit", "-qm", "card in review")
	tip := f.plansTip()

	writeSkillFixture(t, wrapper, "# changed wrapper\n")
	chefTestGit(t, "-C", code.Root, "commit", "-qm", "change wrapper", "--", "jstack-checks/gate.sh")
	commit := strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD"))
	if err := recordCommit(code, "landing", 0, filepath.Join(cookRecords(code), "landings", "fixture.json"),
		map[string]string{"slice": "PS-3", "card": "PS-3", "after": commit, "at": nowText()}); err != nil {
		t.Fatal(err)
	}

	home, err := filepath.EvalSymlinks(f.place.account)
	if err != nil {
		t.Fatal(err)
	}
	host := initHost{Home: home, Grants: filepath.Join(home, "grants"), Executable: filepath.Join(home, "bin", "jstack"), Owner: uint32(os.Getuid())}
	bun, err := exec.LookPath("bun")
	if err != nil {
		t.Fatal(err)
	}
	writeSkillFixture(t, host.Executable, "fixture launcher")
	wrappedBun := filepath.Join(home, "bin", "bun")
	writeSkillFixture(t, wrappedBun, "#!/bin/sh\nexec "+shellQuote(bun)+" \"$@\"\n")
	if err := os.Chmod(wrappedBun, 0700); err != nil {
		t.Fatal(err)
	}
	build := exec.Command(bun, "build", "../project-read.ts", "--target=bun", "--outfile", filepath.Join(home, "bin", "jstack-project-read.js"))
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build board reader: %v: %s", err, out)
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		t.Fatal(err)
	}
	installed := chefInitImageExec(f.place, host.Grants, host.Owner, program, chefTestImageArgs("img-1"), f.now, chefTestSigner(f.key), io.Discard)
	if installed.Exit != 0 {
		t.Fatalf("install fixture: %+v", installed)
	}
	public := hex.EncodeToString(f.key.Public().(ed25519.PublicKey))
	grant, err := chefSetActor(ctx, host, code.Root, public, func(_ ed25519.PublicKey, data []byte) ([]byte, error) {
		return ed25519.Sign(f.key, data), nil
	})
	if err != nil {
		t.Fatal(err)
	}

	req := json.RawMessage(`{"operation":"check-1","card":"PS-3"}`)
	wire := chefSignedWire{Envelope: chefEnvelopeSigned{Operation: "check-1", Destination: b.Binding.Kitchen, Verb: "verify_card", Time: f.now.Unix(), Request: req}}
	payload, err := chefActorPayload(wire.Envelope)
	if err != nil {
		t.Fatal(err)
	}
	wire.Signature = hex.EncodeToString(ed25519.Sign(f.key, payload))
	input, _ := json.Marshal(wire)
	reply, err := execProjectChef(ctx, host, "verify_card", code.Root, input, f.now)
	var result struct{ Status, Code string }
	if ok := json.Unmarshal(reply, &result); err != nil || ok != nil || result.Status != "refused" || result.Code != "check-bundle-changed" {
		t.Errorf("verify %s at check revision %s: %s, %v, want refused check-bundle-changed", commit, revision, reply, err)
	}
	if rec, err := opRead(opKitchenDir(code), operationKey(b.Binding.Kitchen, grant.Role, "check-1")); err != nil || rec != nil {
		t.Error("refusal wrote an operation record", err)
	}
	if len(recordsOf(code, "verifications")) != 0 || f.plansTip() != tip {
		t.Error("refusal wrote verification evidence or changed plans")
	}
}

func TestRepoPathAllowsGitNamedFilesButRefusesGitMetadata(t *testing.T) {
	for _, tc := range []struct {
		path string
		want bool
	}{
		{".gitignore", true},
		{".github/x", true},
		{".git", false},
		{".git/config", false},
	} {
		if got := repoPath(tc.path); got != tc.want {
			t.Errorf("repoPath(%q) = %t, want %t", tc.path, got, tc.want)
		}
	}
}

// A check finds the installed Bun and the pinned Go and Rust by name, and /usr/bin/git finds the Command Line Tools,
// so no check names an account path.
func TestRunStepPutsTheInstalledBunAndPinnedToolchainsOnPath(t *testing.T) {
	root := t.TempDir()
	home, work, scratch := filepath.Join(root, "home"), filepath.Join(root, "work"), filepath.Join(root, "scratch")
	tools := map[string]string{
		"bun":   ".chipolata/libexec",
		"go":    "sdk/go1.27.4/bin",
		"cargo": ".rustup/toolchains/1.99.1-aarch64-apple-darwin/bin",
	}
	for name, dir := range tools {
		if err := os.MkdirAll(filepath.Join(home, dir), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(home, dir, name), []byte("#!/bin/sh\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, dir := range []string{work, scratch} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	h := &runHandle{code: initCheckout{Common: root}, idx: runIndex{Run: strings.Repeat("0", 36)}}
	step := filepath.Join(root, "step-1")
	cmd := exec.Command("/bin/sh", "-c", `command -v bun go cargo && echo "$DEVELOPER_DIR $HOME"`)
	if r := runStep(h, cmd, work, scratch, home, step, func() bool { return false }); r.Outcome != "passed" {
		t.Fatalf("%+v", r)
	}
	got, err := os.ReadFile(step + ".stdout")
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Join([]string{
		filepath.Join(home, tools["bun"], "bun"),
		filepath.Join(home, tools["go"], "go"),
		filepath.Join(home, tools["cargo"], "cargo"),
		"/Library/Developer/CommandLineTools " + scratch,
	}, "\n") + "\n"
	if string(got) != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// A run's folder and every folder above it are writable by the account alone, so a check's home passes the ownership
// checks the installation tests make.
func TestRunFolderHasNoFolderOthersMayWrite(t *testing.T) {
	dir, err := runFolder()
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	for at := dir; ; at = filepath.Dir(at) {
		fi, err := os.Lstat(at)
		if err != nil {
			t.Fatal(err)
		}
		if fi.Mode()&0o022 != 0 || fi.Mode()&os.ModeSymlink != 0 {
			t.Fatalf("%s is %v", at, fi.Mode())
		}
		if at == "/" {
			break
		}
	}
}
