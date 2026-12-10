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
	"syscall"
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
	write("style/rules.rs", "// Pinned language scope fixture.\n")
	write("outside.css", "/* Outside the brief. */\n")
	write("kitchen.config", "[commit]\nform = \"{type}({scope}): {subject}\"\ntypes = [\"feat\", \"fix\"]\n[[commit.scope]]\nscope = \"app\"\npaths = [\"file.txt\"]\n")
	write(managedCandidateSpec, "# Fixture\n\n## Ready\nRequirement: "+managedCandidateRequirement+"\n\nThe assigned file says ready.\n")
	write(initLandingManifest, `{"bundle":"acceptance","checks":[["check.sh"]],"frozen":"none"}`)
	const acceptedCheck = "acceptance/check.sh"
	write(acceptedCheck, "#!/bin/sh\nexec /usr/bin/grep -qx ready \"$JSTACK_ROOT/file.txt\"\n")
	if err := os.Chmod(filepath.Join(root, acceptedCheck), 0700); err != nil {
		t.Fatal(err)
	}
	git("config", "user.name", "Fixture")
	git("config", "user.email", "fixture@example.invalid")
	git("add", ".gitignore", "file.txt", "style", "outside.css", "kitchen.config", "jstack", managedCandidateSpec, initLandingManifest, acceptedCheck)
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
	native := os.Getenv("JSTACK_NATIVE_DIR")
	if native == "" {
		native = filepath.Join(source, ".scratch/jstack-bin")
	}
	bin := initIdentityTestDir(t, filepath.Dir(host.Executable))
	// The disposable owner installation's launcher classifies only this kitchen's stations, run outside the cook's
	// sandbox from the owner's home (CHP-7). Any other call fails the hand-in.
	classifier := "#!/bin/sh\n" +
		`test "$#" = 2 && test "$1" = __project-destination && test "$HOME" = ` + shellQuote(host.Home) +
		` && test "$PWD" = ` + shellQuote(host.Home) + " || exit 2\n" +
		`case "$2" in ` + shellQuote(filepath.Join(root, ".stations")) + "/*) ;; *) exit 2 ;; esac\n" +
		`echo '{"State":"unmanaged","Destination":null}'` + "\n"
	if err := os.WriteFile(host.Executable, []byte(classifier), 0700); err != nil {
		t.Fatalf("provision fixture launcher: %v", err)
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		t.Fatal(err)
	}
	key := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize))
	write(".git/jstack/owner.pub", hex.EncodeToString(key.Public().(ed25519.PublicKey)))
	const model = "openai-codex/gpt-6.2-sol"
	main = initIdentityTestGet(t, root)
	// The toolchain proof forges "e" * 64 as another installation, so this fixture's own ID differs.
	if err := initApprove(main, host.Grants, strings.Repeat("7", 64), "sha256:"+strings.Repeat("a", 64), "fixture", model, "chipolata", host.Owner, program,
		func(_ ed25519.PublicKey, payload []byte) ([]byte, error) { return ed25519.Sign(key, payload), nil }); err != nil {
		t.Fatal(err)
	}
	grant, err := initReadGrant(c, host.Grants, host.Owner, program)
	if err != nil {
		t.Fatal(err)
	}
	launch := func() error { return initSession(c, grant, host, []string{"cook"}, nil) }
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
	const leasePath = ".git/worktrees/Alpha/jstack-lease.json"
	write(leasePath, `{"slice":"Alpha","holder":"cook","since":"today","card":"WORK-1","allocationId":"00000000-0000-4000-8000-000000000001","history":["earlier-cook","cook"]}`)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "read launch brief") {
		t.Fatalf("missing assignment was not refused: %v", err)
	}
	const brief = "Owns: file.txt, style/\n"
	write(".scratch/orchestration/sent/Alpha.md", brief)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "TypeScript check approved with this station allocation") {
		t.Fatalf("missing allocation check was not refused: %v", err)
	}
	const allocation = "00000000-0000-4000-8000-000000000001"
	checkPath := ".scratch/orchestration/sent/Alpha." + allocation + ".check.json"
	check, _ := json.Marshal(initChipolataCheck{AllocationID: allocation, BriefHash: fmt.Sprintf("%x", sha256.Sum256([]byte(brief))), Source: "approved fixture check"})
	write(checkPath, string(check))
	const passPath = ".scratch/orchestration/events/Alpha.json"
	const stale = `{"key":"Alpha","allocationId":"earlier-allocation"}`
	write(passPath, stale)
	if err := launch(); err == nil || !strings.Contains(err.Error(), "a pass already occupies") {
		t.Fatalf("existing pass did not block launch before install/provider work: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(root, passPath)); err != nil || string(b) != stale {
		t.Fatalf("refused launch touched the existing pass: %q, %v", b, err)
	}
	if err := os.Remove(filepath.Join(root, passPath)); err != nil {
		t.Fatal(err)
	}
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
	file("bin/chipolata", `#!/bin/sh
set -eu
test "$#" = 1 && test "$1" = --managed-cook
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
	file("libexec/bun", "", 0700)
	for _, name := range []string{"git-gate", "invariants"} {
		dir := initIdentityTestDir(t, filepath.Dir(host.Executable))
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := launch(); err == nil || !strings.Contains(err.Error(), "Chipolata hand-in unresolved for Alpha") ||
		!strings.Contains(err.Error(), filepath.Join(root, passPath)) ||
		!strings.Contains(err.Error(), filepath.Join(host.Home, ".chipolata-sessions", "<sessionId>.logs")) {
		t.Fatalf("missing completion after admission was not reported as unresolved: %v", err)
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
	if err := initSession(c, initGrant{CookRuntime: "omp"}, host, []string{"cook"}, nil); err == nil || !strings.Contains(err.Error(), "Docker Desktop socket") {
		t.Fatalf("omp cook did not retain the VM route: %v", err)
	}
	t.Run("reported budget and exact hand-in", func(t *testing.T) {
		nativeCook := os.Getenv("CHIPOLATA_NATIVE_BIN")
		if nativeCook == "" {
			nativeCook = filepath.Join(source, "chipolata", "native", "target", "release", "chipolata")
		}
		if _, err := os.Stat(nativeCook); err != nil {
			t.Fatalf("set CHIPOLATA_NATIVE_BIN to the built native Chipolata for the PTY hand-in fixture: %v", err)
		}
		if os.Getenv("JSTACK_TEST_CHIPOLATA_PTY") == "" {
			exe, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			in, hold, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			defer in.Close()
			defer hold.Close()
			cmd := exec.CommandContext(t.Context(), "/usr/bin/script", "-q", "/dev/null", "/bin/sh", "-c",
				`/bin/stty rows 9 cols 33 && exec "$@"`,
				"sh", exe, "-test.run=^TestChipolataCookApprovedLaunch$/^reported_budget_and_exact_hand-in$")
			cmd.Env = append(os.Environ(), "JSTACK_TEST_CHIPOLATA_PTY=1", "TERM=xterm-ghostty")
			cmd.Stdin = in
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("native Chipolata PTY hand-in: %v\n%s", err, out)
			}
			if !bytes.Contains(out, []byte("$5.00")) {
				t.Fatal("the reported cutoff price disappeared at the supported minimum terminal size")
			}
			return
		}
		if out, err := exec.Command("/bin/cp", "-c", nativeCook, filepath.Join(install, "bin", "chipolata")).CombinedOutput(); err != nil {
			t.Fatalf("provision native Chipolata: %v: %s", err, out)
		}
		bun, err := exec.LookPath("bun")
		if err != nil {
			t.Fatal(err)
		}
		assets := []string{"jstack/cli", "jstack/git-hooks", "jstack/hooks", "jstack/dashboard/core", "jstack/executive-chef"}
		for _, dir := range assets {
			if err := os.CopyFS(filepath.Join(install, "share", dir), os.DirFS(filepath.Join(source, dir))); err != nil {
				t.Fatal(err)
			}
		}
		for _, tool := range []string{"git-gate", "invariants"} {
			if out, err := exec.Command("/bin/cp", "-c", filepath.Join(native, tool), filepath.Join(bin, tool)).CombinedOutput(); err != nil {
				t.Fatalf("provision fixture %s: %v: %s", tool, err, out)
			}
		}
		// Run the real installed executable under Seatbelt, not a shim that
		// would need permission to execute another Bun outside this install.
		bunBinary, err := filepath.EvalSymlinks(bun)
		if err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("/bin/cp", "-c", bunBinary, filepath.Join(install, "libexec", "bun")).CombinedOutput(); err != nil {
			t.Fatalf("provision fixture Bun: %v: %s", err, out)
		}
		file("fixture.js", initChipolataServerFixture, 0600)
		file("libexec/codex-code-mode-host", "", 0700)
		profile := initIdentityTestDir(t, filepath.Join(host.Home, ".chipolata-codex"))
		if err := os.WriteFile(filepath.Join(profile, "auth.json"), []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
		provider := func(mode string) {
			file("libexec/codex", "#!/bin/sh\nexec "+shellQuote(bun)+" --no-env-file --no-install "+shellQuote(filepath.Join(install, "fixture.js"))+" "+mode+" \"$@\"\n", 0700)
		}
		run := func(mode string) error {
			provider(mode)
			return launch()
		}
		t.Run("a greeting does not announce verification", func(t *testing.T) {
			provider("greeting")
			cmd := exec.CommandContext(t.Context(), "/usr/bin/expect", "-c", `
set timeout 5
spawn -noecho /bin/sh -c {/bin/stty rows 24 cols 100 && exec "$CHIP" --workspace "$PROJECT" --allow-write file.txt --check 'verify=/usr/bin/grep -qx before file.txt' --task 'hey chip'}
match_max 65536
expect {
  -exact {Hey! What are we working on?} {}
  timeout {exit 1}
  eof {exit 2}
}
expect {
  -exact {Ready} {}
  timeout {exit 3}
  eof {exit 4}
}
send -- "/quit\r"
expect {
  eof {}
  timeout {exit 5}
}
exit [lindex [wait] 3]
`)
			cmd.Env = []string{"HOME=" + host.Home, "PATH=/usr/bin:/bin", "TERM=xterm-ghostty",
				"CHIP=" + filepath.Join(install, "bin", "chipolata"), "PROJECT=" + root}
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("standalone chat never reached the reply and returned to Ready: %v\n%s", err, out)
			}
			if bytes.Contains(out, []byte("Checking the proposed commit")) {
				t.Fatal("the conversation announced verification without proposing an edit")
			}
		})
		chipCheck := initChipolataCheck{AllocationID: allocation, BriefHash: fmt.Sprintf("%x", sha256.Sum256([]byte(brief))),
			Source: `import { readFileSync } from "node:fs"; if (readFileSync("file.txt", "utf8") !== "ready\n") process.exit(1); console.log("exact check passed");`}
		b, _ := json.Marshal(chipCheck)
		write(checkPath, string(b))
		pass := filepath.Join(root, passPath)
		// The fixture's usage reaches US$5, so the chef's settings set the stop there.
		settings := initIdentityTestDir(t, filepath.Join(host.Home, "Library", "Application Support", "Chipolata"))
		if err := os.WriteFile(filepath.Join(settings, "settings.json"), []byte(`{"cookSpendStopUsd": 5}`), 0600); err != nil {
			t.Fatal(err)
		}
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
		if err := run("language-styles"); err != nil {
			t.Fatalf("managed Chipolata could not hand in: %v", err)
		}
		plate, err := os.ReadFile(pass)
		head, gitErr := initLaunchGit(t.Context(), c, "rev-parse", "HEAD").Output()
		mainHead, mainErr := initLaunchGit(t.Context(), main, "rev-parse", "main").Output()
		if err != nil || gitErr != nil || mainErr != nil || !bytes.Contains(plate, bytes.TrimSpace(head)) ||
			!bytes.Contains(plate, []byte(allocation)) || strings.TrimSpace(string(mainHead)) != request.Head {
			t.Fatalf("wrong protected hand-in: %s, station %q, main %q (%v, %v, %v)", plate, head, mainHead, err, gitErr, mainErr)
		}
		var retired struct {
			Holder       *string
			Card         string
			AllocationID string
			History      []string
		}
		saved, err := os.ReadFile(filepath.Join(root, leasePath))
		if err != nil || json.Unmarshal(saved, &retired) != nil || retired.Holder != nil ||
			retired.Card != "WORK-1" || retired.AllocationID != allocation || strings.Join(retired.History, ",") != "earlier-cook,cook" {
			t.Fatalf("expected retirement with intact review history: %s (%v)", saved, err)
		}
		if _, err := os.Stat(filepath.Join(root, ".git", "jstack-station-Alpha.lock")); !os.IsNotExist(err) {
			t.Fatalf("retirement left a station mutation lock: %v", err)
		}
		t.Run("only an independent reviewer passes the review gate", func(t *testing.T) {
			for _, reviewer := range []string{"cook", "independent-reviewer"} {
				write(".scratch/orchestration/lanes/Alpha/review.md",
					"PASS "+strings.TrimSpace(string(head))+"\nBy: "+reviewer+"\nCommand: inspect the exact commit\n")
				cmd := exec.CommandContext(t.Context(), filepath.Join(native, "go-core"), "verify-review", "WORK-1")
				cmd.Dir = root
				cmd.Env = append(os.Environ(), "JSTACK_ROOT="+source, "JSTACK_BUN="+bun)
				out, err := cmd.CombinedOutput()
				if reviewer == "cook" {
					if err != nil || len(bytes.TrimSpace(out)) != 0 {
						t.Fatalf("old holder passed independent review and entered card verification: %v: %s", err, out)
					}
				} else if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 2 || !bytes.Contains(out, []byte("WORK-1")) {
					// The fresh reviewer passes the gate and reaches card lookup.
					// The synthetic card does not exist, so no check runs.
					t.Fatalf("independent reviewer did not enter card verification: %v: %s", err, out)
				}
			}
		})
		t.Run("verified hand-in cannot retire a replacement lease", func(t *testing.T) {
			var proof initChipolataPass
			if err := json.Unmarshal(plate, &proof); err != nil {
				t.Fatal(err)
			}
			old := initLease{Slice: "Alpha", Holder: "cook", Since: "today", Card: "WORK-1", AllocationID: allocation}
			const replacement = `{"slice":"Alpha","holder":"fresh-cook","since":"tomorrow","card":"WORK-2","allocationId":"00000000-0000-4000-8000-000000000002","history":["earlier-cook","cook","fresh-cook"]}`
			write(leasePath, replacement)
			lock, err := initCheckoutLock(c, syscall.LOCK_SH|syscall.LOCK_NB)
			if err != nil {
				t.Fatal(err)
			}
			defer lock.Close()
			checkout, err := os.OpenRoot(root)
			if err != nil {
				t.Fatal(err)
			}
			defer checkout.Close()
			request.Check = chipCheck.Source
			err = initRetireChipolata(t.Context(), c, checkout, host, install, old, request,
				initChipolataCompletion{SessionID: proof.Log.SessionID, Commit: proof.Commit}, func() bool {
					held, err := initCookLease(checkout, leasePath, "Alpha")
					return err == nil && held == old
				}, nil, nil)
			if err == nil || !strings.Contains(err.Error(), "Handed in; release unconfirmed") {
				t.Fatalf("replacement allocation was not distinguished from a missing hand-in: %v", err)
			}
			saved, err := os.ReadFile(filepath.Join(root, leasePath))
			if err != nil || string(saved) != replacement {
				t.Fatalf("broker touched the replacement lease: %s (%v)", saved, err)
			}
		})
		t.Run("seals signed hand-in before release", func(t *testing.T) {
			provider("green")
			checkManagedCandidateHandIn(t, main, host, install, grant, chipCheck.Source)
		})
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
const greeting = process.argv[2] === "greeting";
const threadId = "thread", turnId = "turn";
const send = value => console.log(JSON.stringify(value));
const notify = (method, data) => send({ method, params: { threadId, turnId, ...data } });
const turn = status => ({ id: turnId, status, items: [], itemsView: "notLoaded",
  rootTurnId: null, error: null, startedAt: null, completedAt: null, durationMs: null });
const complete = status => send({ method: "turn/completed", params: { threadId, turn: turn(status) } });
const charge = (inputTokens, outputTokens) => {
  const tokens = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
    cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 };
  if (!greeting) notify("rawResponse/completed", { responseId: "fixture-response", usage: tokens, usageMetadata: null });
  notify("thread/tokenUsage/updated", { tokenUsage: { last: tokens, total: tokens, modelContextWindow: 2_000_000 } });
};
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
      assert.equal(params.model, greeting ? undefined : "gpt-6.2-sol");
      assert.equal(params.experimentalRawEvents, greeting ? undefined : true);
      if (process.argv[2] === "language-styles") {
        assert.match(params.baseInstructions, /OCT language styles[\s\S]*\nRust:\n- /);
        assert.doesNotMatch(params.baseInstructions, /\nCSS:\n|\nTypeScript:\n/);
      }
      return reply({ thread: { id: threadId, ephemeral: true, environments: [] }, cwd: process.cwd(),
        approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false }, runtimeWorkspaceRoots: [],
        instructionSources: [], modelProvider: "openai", model: "gpt-6.2-sol", serviceTier: "default", reasoningEffort: null });
    case "turn/start": {
      reply({ turn: turn("inProgress") });
      if (cutoff) return charge(1_250_000, 0);
      if (greeting) {
        notify("item/agentMessage/delta", { itemId: "greeting", delta: "Hey! What are we working on?" });
        charge(10, 2);
        return complete("completed");
      }
      return tool("read", "read_file", { path: "file.txt", first: 1, last: 1 });
    }
    case "turn/interrupt": reply({}); return complete("interrupted");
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
  charge(10, 2);
  complete("completed");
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
