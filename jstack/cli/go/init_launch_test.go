package main

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestInitLaunchRefusesCheckoutBinary(t *testing.T) {
	for _, args := range [][]string{{"launch", "chef", "brief.md"}, {"launch", "cook"}} {
		if code := dispatch(args); code != 3 {
			t.Fatalf("checkout binary %v exited %d; wanted refusal", args, code)
		}
	}
}

func TestInitLaunchArchivesCommittedFilesAndSeparateBrief(t *testing.T) {
	root := t.TempDir()
	c := initCheckout{Root: root, Worktree: root}
	git := func(args ...string) string {
		t.Helper()
		cmd := initLaunchGit(t.Context(), c, args...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q", "--template=")
	file := filepath.Join(root, "brief.md")
	if err := os.WriteFile(file, []byte("tracked file"), 0600); err != nil {
		t.Fatal(err)
	}
	git("add", "brief.md")
	git("-c", "user.name=Fixture", "-c", "user.email=test@example.test", "commit", "-qm", "baseline")
	sha := git("rev-parse", "HEAD")
	if err := os.WriteFile(file, []byte("dirty checkout"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "untracked.txt"), []byte("untracked"), 0600); err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	if err := initArchive(context.Background(), &archive, c, sha, []byte("approved brief")); err != nil {
		t.Fatal(err)
	}
	r := tar.NewReader(&archive)
	files := map[string]string{}
	for {
		h, err := r.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if h.Typeflag != tar.TypeReg {
			continue
		}
		b, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		files[h.Name] = string(b)
	}
	if len(files) != 2 || files["checkout/brief.md"] != "tracked file" || files["brief.md"] != "approved brief" {
		t.Fatalf("wrong files in snapshot: %v", files)
	}
}

func TestChipolataCookApprovedLaunch(t *testing.T) {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		t.Skip("Chipolata requires Apple Silicon macOS")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	main := initCheckout{Root: root, Worktree: root}
	git := func(args ...string) {
		t.Helper()
		if out, err := initLaunchGit(t.Context(), main, args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	write := func(name, text string) {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	git("init", "-q", "--template=", "--initial-branch=main")
	source, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"jstack/hooks/_native", "jstack/git-hooks/_chain", "jstack/git-hooks/_gate",
		"jstack/git-hooks/pre-commit", "jstack/git-hooks/prepare-commit-msg", "jstack/git-hooks/commit-msg", "jstack/git-hooks/post-commit"} {
		b, err := os.ReadFile(filepath.Join(source, name))
		if err != nil {
			t.Fatal(err)
		}
		write(name, string(b))
		if err := os.Chmod(filepath.Join(root, name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	write(".gitignore", "/.stations/\n/.scratch/\n")
	write("file.txt", "before\n")
	write("kitchen.config", "[commit]\nform = \"{type}({scope}): {subject}\"\ntypes = [\"feat\", \"fix\"]\n[[commit.scope]]\nscope = \"app\"\npaths = [\"file.txt\"]\n")
	git("config", "user.name", "Fixture")
	git("config", "user.email", "fixture@example.invalid")
	git("add", ".gitignore", "file.txt", "kitchen.config", "jstack")
	git("-c", "user.name=Fixture", "-c", "user.email=test@example.test", "commit", "-qm", "baseline", "--allow-empty")
	git("config", "core.hooksPath", "jstack/git-hooks")
	worktree := filepath.Join(root, ".stations", "Alpha")
	git("worktree", "add", "-qb", "slice/Alpha", worktree)
	git("config", "extensions.worktreeConfig", "true")
	initIdentityTestGit(t, worktree, "config", "--worktree", "submodule.recurse", "false")
	c, err := initIdentity(worktree)
	if err != nil {
		t.Fatal(err)
	}
	host := initHost{
		Home: initIdentityTestDir(t, t.TempDir()), Grants: initIdentityTestDir(t, t.TempDir()), Owner: uint32(os.Getuid()),
	}
	host.Executable = filepath.Join(host.Home, initLocalHome, "bin", "jstack")
	key := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	write(".git/jstack/owner.pub", hex.EncodeToString(key.Public().(ed25519.PublicKey)))
	const program, model = "installed fixture", "openai-codex/gpt-6.2-sol"
	main = initIdentityTestGet(t, root)
	if err := initApprove(main, host.Grants, "sha256:"+strings.Repeat("a", 64), "fixture", model, "chipolata", host.Owner, program,
		func(_ ed25519.PublicKey, payload []byte) ([]byte, error) { return ed25519.Sign(key, payload), nil }); err != nil {
		t.Fatal(err)
	}
	grant, err := initReadGrant(c, host.Grants, host.Owner, program)
	if err != nil {
		t.Fatal(err)
	}
	launch := func() error { return initSession(c, grant, host, []string{"cook"}) }
	write(".git/worktrees/Alpha/jstack-lease.json", `{"slice":"Alpha","holder":"cook","since":"today"}`)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "card-bound station lease") {
		t.Fatalf("invalid station lease was not refused: %v", err)
	}
	write(".git/worktrees/Alpha/jstack-lease.json", `{"slice":"Alpha","holder":"cook","since":"today","card":"WORK-1"}`)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "lease with an allocation ID") {
		t.Fatalf("station lease without exact allocation was not refused: %v", err)
	}
	write(".git/worktrees/Alpha/jstack-lease.json", `{"slice":"Alpha","holder":"cook","since":"today","card":"WORK-1","allocationId":"invalid"}`)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "lease with an allocation ID") {
		t.Fatalf("malformed allocation was not refused: %v", err)
	}
	write(".git/worktrees/Alpha/jstack-lease.json", `{"slice":"Alpha","holder":"cook","since":"today","card":"WORK-1","allocationId":"00000000-0000-4000-8000-000000000001"}`)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "read launch brief") {
		t.Fatalf("missing assignment was not refused: %v", err)
	}
	const brief = "Owns: file.txt\n"
	write(".scratch/orchestration/sent/Alpha.md", brief)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "TypeScript check approved with this station allocation") {
		t.Fatalf("missing allocation check was not refused: %v", err)
	}
	const allocation = "00000000-0000-4000-8000-000000000001"
	checkPath := ".scratch/orchestration/sent/Alpha." + allocation + ".check.json"
	check, _ := json.Marshal(initChipolataCheck{AllocationID: allocation, BriefHash: fmt.Sprintf("%x", sha256.Sum256([]byte(brief))), Source: "approved fixture check"})
	write(checkPath, string(check))
	if err := launch(); err == nil || !strings.Contains(err.Error(), "install Chipolata") {
		t.Fatalf("missing installed runner was not refused: %v", err)
	}
	install := filepath.Join(host.Home, ".chipolata")
	file := func(name, contents string, mode os.FileMode) {
		t.Helper()
		target := filepath.Join(install, name)
		initIdentityTestDir(t, filepath.Dir(target))
		if err := os.WriteFile(target, []byte(contents), mode); err != nil {
			t.Fatal(err)
		}
	}
	file("libexec/bun", `#!/bin/sh
set -eu
/bin/cat > .scratch/launch-request.json
test -s .scratch/jstack-session.pid
if [ -f .scratch/revoke-fixture ]; then
    : > ../../`+checkPath+`
fi
printf '\001' >&3
test "$(/bin/cat <&4)" = "$(printf '\001')"
: > .scratch/commit-authorised
`, 0700)
	file("libexec/codex", "", 0700)
	file("libexec/codex-code-mode-host", "", 0700)
	file("share/chipolata/cook.ts", "", 0600)
	for _, name := range []string{"git-gate", "invariants"} {
		dir := initIdentityTestDir(t, filepath.Dir(host.Executable))
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := launch(); err != nil {
		t.Fatalf("approved managed launcher did not complete: %v", err)
	}
	b, err := os.ReadFile(filepath.Join(worktree, ".scratch/launch-request.json"))
	var request initChipolataRequest
	if err != nil || json.Unmarshal(b, &request) != nil || request.Version != 1 ||
		request.Root != root || request.Slice != "Alpha" || request.Holder != "cook" || request.Card != "WORK-1" ||
		request.AllocationID != allocation || request.Brief != brief || request.Check != "approved fixture check" ||
		request.Model != model || !initCommitID.MatchString(request.Head) {
		t.Fatalf("the installed runner got the wrong lease or check: %+v, %v", request, err)
	}
	if _, err := os.Stat(filepath.Join(worktree, ".scratch/jstack-session.pid")); !os.IsNotExist(err) {
		t.Fatalf("finished launch left a managed PID: %v", err)
	}
	if err := os.Remove(filepath.Join(worktree, ".scratch/commit-authorised")); err != nil {
		t.Fatal(err)
	}
	write(".stations/Alpha/.scratch/revoke-fixture", "")
	if err := launch(); err == nil || !strings.Contains(err.Error(), "approval or assignment changed") {
		t.Fatalf("changed check was not rejected before finalisation: %v", err)
	}
	if _, err := os.Stat(filepath.Join(worktree, ".scratch/commit-authorised")); !os.IsNotExist(err) {
		t.Fatalf("superseded cook received finalisation authority: %v", err)
	}
	if err := initSession(c, initGrant{CookRuntime: "omp"}, host, []string{"cook"}); err == nil || !strings.Contains(err.Error(), "Docker Desktop socket") {
		t.Fatalf("omp cook did not retain the VM route: %v", err)
	}
	t.Run("reported budget and exact hand-in", func(t *testing.T) {
		bun, err := exec.LookPath("bun")
		if err != nil {
			t.Fatal(err)
		}
		assets := []string{"chipolata", "jstack/cli", "jstack/git-hooks", "jstack/hooks", "jstack/dashboard/core", "jstack/executive-chef"}
		if err := os.Remove(filepath.Join(install, "share/chipolata/cook.ts")); err != nil {
			t.Fatal(err)
		}
		for _, dir := range assets {
			if err := os.CopyFS(filepath.Join(install, "share", dir), os.DirFS(filepath.Join(source, dir))); err != nil {
				t.Fatal(err)
			}
		}
		native := os.Getenv("JSTACK_NATIVE_DIR")
		if native == "" {
			native = filepath.Join(source, ".scratch/jstack-bin")
		}
		bin := initIdentityTestDir(t, filepath.Dir(host.Executable))
		for _, tool := range []string{"jstack", "git-gate", "invariants"} {
			if out, err := exec.Command("/bin/cp", "-c", filepath.Join(native, tool), filepath.Join(bin, tool)).CombinedOutput(); err != nil {
				t.Fatalf("provision fixture %s: %v: %s", tool, err, out)
			}
		}
		file("libexec/bun", "#!/bin/sh\nexec "+shellQuote(bun)+" \"$@\"\n", 0700)
		file("fixture.js", initChipolataServerFixture, 0600)
		file("libexec/codex-code-mode-host", "", 0700)
		profile := initIdentityTestDir(t, filepath.Join(host.Home, ".chipolata-codex"))
		if err := os.WriteFile(filepath.Join(profile, "auth.json"), []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
		run := func(mode string) error {
			file("libexec/codex", "#!/bin/sh\nexec "+shellQuote(bun)+" --no-env-file --no-install "+shellQuote(filepath.Join(install, "fixture.js"))+" "+mode+" \"$@\"\n", 0700)
			return launch()
		}
		chipCheck := initChipolataCheck{AllocationID: allocation, BriefHash: fmt.Sprintf("%x", sha256.Sum256([]byte(brief))),
			Source: `import { readFileSync } from "node:fs"; if (readFileSync("file.txt", "utf8") !== "ready\n") process.exit(1); console.log("exact check passed");`}
		b, _ := json.Marshal(chipCheck)
		write(checkPath, string(b))
		pass := filepath.Join(root, ".scratch/orchestration/events/Alpha.json")
		if err := run("cutoff"); err == nil {
			t.Fatal("the cook continued after the US$5 reported usage stop")
		}
		logs, err := filepath.Glob(filepath.Join(host.Home, ".chipolata-sessions", "*.jsonl"))
		if err != nil || len(logs) != 1 {
			t.Fatalf("expected one cutoff journal, got %v (%v)", logs, err)
		}
		journal, err := os.ReadFile(logs[0])
		if err != nil || !bytes.Contains(journal, []byte(`"code":"codex-cook-cutoff"`)) ||
			bytes.Contains(journal, []byte(`"type":"plate_ready"`)) {
			t.Fatalf("wrong cutoff outcome: %s (%v)", journal, err)
		}
		if _, err := os.Stat(pass); !os.IsNotExist(err) {
			t.Fatalf("a capped cook left a plate: %v", err)
		}
		if err := run("green"); err != nil {
			t.Fatalf("managed Chipolata could not hand in: %v", err)
		}
		plate, err := os.ReadFile(pass)
		head, gitErr := initLaunchGit(t.Context(), c, "rev-parse", "HEAD").Output()
		mainHead, mainErr := initLaunchGit(t.Context(), main, "rev-parse", "main").Output()
		if err != nil || gitErr != nil || mainErr != nil || !bytes.Contains(plate, bytes.TrimSpace(head)) ||
			!bytes.Contains(plate, []byte(allocation)) || strings.TrimSpace(string(mainHead)) != request.Head {
			t.Fatalf("wrong protected hand-in: %s, station %q, main %q (%v, %v, %v)", plate, head, mainHead, err, gitErr, mainErr)
		}
	})
}

const initChipolataServerFixture = `
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.172.0");
  process.exit(0);
}
const cutoff = process.argv[2] === "cutoff";
const threadId = "thread", turnId = "turn";
const send = value => console.log(JSON.stringify(value));
const notify = (method, data) => send({ method, params: { threadId, turnId, ...data } });
const tool = (id, tool, args) => send({ id, method: "item/tool/call", params: {
  threadId, turnId, callId: id, namespace: null, tool, arguments: args,
} });
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params, result } = JSON.parse(line);
  const reply = result => send({ id, result });
  switch (method) {
    case "initialize": return reply({});
    case "initialized": return;
    case "account/read": return reply({ requiresOpenaiAuth: true, account: { type: "chatgpt" } });
    case "account/rateLimits/read": return reply({ ordinaryUsageAllowed: true, rateLimits: { rateLimitReachedType: null } });
    case "model/list": return reply({ data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol" }] });
    case "config/read": return reply({ config: { mcp_servers: {} } });
    case "thread/start":
      assert.equal(params.model, "gpt-6.2-sol");
      return reply({ thread: { id: threadId, ephemeral: true, environments: [] }, cwd: process.cwd(),
        approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false }, runtimeWorkspaceRoots: [],
        instructionSources: [], modelProvider: "openai", model: params.model, serviceTier: "default" });
    case "turn/start": {
      reply({ turn: { id: turnId } });
      const tokens = { inputTokens: 20, outputTokens: 10, totalTokens: 30 };
      notify("thread/tokenUsage/updated", { tokenUsage: { last: tokens,
        total: cutoff ? { inputTokens: 1_250_000, outputTokens: 0, totalTokens: 1_250_000 } : tokens, modelContextWindow: 1024 } });
      return tool("read", "read_file", { path: "file.txt", first: 1, last: 1 });
    }
    case "turn/interrupt": return reply({});
  }
  assert.equal(cutoff, false, "cutoff must not return tool results");
  assert.equal(result.success, true, result.contentItems[0].text);
  const text = result.contentItems[0].text;
  if (id === "read") {
    const page = JSON.parse(text);
    return tool("edit", "edit_file", { path: "file.txt", tag: page.tag, first: 1, last: 1, insert: false, replacement: "ready" });
  }
  if (id === "edit") return tool("check", "run_check", {});
  assert.equal(id, "check");
  assert.equal(JSON.parse(text).status, 0);
  notify("item/agentMessage/delta", { itemId: "result", delta: "Verification: passed" });
  notify("turn/completed", { turn: { id: turnId, status: "completed" } });
});
`

func TestInitLaunchRefusesAnEditedNodetermProfile(t *testing.T) {
	h := initHost{Home: t.TempDir()}
	h.Executable = filepath.Join(h.Home, initLocalHome, "bin", "jstack")
	dir := filepath.Join(h.Home, "Library", "Application Support", "node-terminal")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	const id = "custom:fixture"
	writeProfile := func(launch string) {
		t.Helper()
		b, err := json.Marshal(map[string]any{"customAgents": []map[string]string{{"id": id, "launchCmd": launch}}})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "settings.json"), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeProfile("'" + h.Executable + "' launch cook")
	if err := h.cookProfile(id); err != nil {
		t.Fatalf("approved launch command refused: %v", err)
	}
	writeProfile("bun jstack/executive-chef/open-cook.ts --start")
	if err := h.cookProfile(id); err == nil {
		t.Fatal("edited profile can run a repo-relative host program")
	}
}
