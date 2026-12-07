package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
)

func TestLegacyFenceIntegrateProcess(t *testing.T) {
	if mode := os.Getenv("JSTACK_FENCE_TEST_INTEGRATE"); mode != "" {
		args := []string{"A", "--keep-open", "--no-push", "--no-rebuild", "--trail", "work/trail.tsv", "--json"}
		if mode == "dry" {
			args = append(args, "--dry-run")
		}
		account := destinationAccount{Home: os.Getenv("JSTACK_FENCE_TEST_ACCOUNT"), UID: uint32(os.Getuid())}
		os.Exit(integrateWithFence(args, account.legacyLanding))
	}
}

type legacyFenceFixture struct {
	t                          *testing.T
	tmp, root, station, module string
	home, file, bridge, gate   string
	head                       string
}

func newLegacyFenceFixture(t *testing.T, gitlink bool) legacyFenceFixture {
	t.Helper()
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	source, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	f := legacyFenceFixture{t: t, tmp: tmp, root: filepath.Join(tmp, "code"), home: filepath.Join(tmp, "account"), gate: filepath.Join(tmp, "tests-ran")}
	f.file = filepath.Join(f.home, "Library", "Application Support", "jstack", "managed-destinations.json")
	if err := os.MkdirAll(filepath.Dir(filepath.Dir(f.file)), 0700); err != nil {
		t.Fatal(err)
	}
	f.station = filepath.Join(f.root, ".stations", "A")
	adapter := filepath.Join(tmp, "adapter")
	f.bridge = fixtureLegacyBridge(t, source, adapter, filepath.Dir(f.file))
	t.Setenv("JSTACK_ROOT", adapter)
	t.Setenv("HOME", tmp)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", "/dev/null")
	t.Setenv("GIT_OPTIONAL_LOCKS", "0")
	t.Setenv("NODETERM_NODE_ID", "")
	f.write(filepath.Join(f.root, ".gitignore"), ".stations/\n.scratch/\nwork/\n")
	f.write(filepath.Join(f.root, "kitchen.config"), "[tests]\ncommand = "+fmt.Sprintf("%q", "test -f candidate && echo ran > "+f.gate+" && echo PASS legacy fixture")+"\n")
	f.write(filepath.Join(f.root, "local"), "committed\n")
	f.init(f.root)
	var old, next string
	if gitlink {
		remote := filepath.Join(tmp, "module-origin")
		f.write(filepath.Join(remote, "module-data"), "initial\n")
		f.init(remote)
		f.commit(remote, "initial")
		old = f.git(remote, "rev-parse", "HEAD")
		f.write(filepath.Join(remote, "module-data"), "advanced\n")
		f.commit(remote, "next gitlink")
		next = f.git(remote, "rev-parse", "HEAD")
		f.module = filepath.Join(f.root, "deps", "probe")
		f.git(f.root, "-c", "protocol.file.allow=always", "submodule", "add", "--", remote, "deps/probe")
		f.git(f.module, "switch", "-C", "main", old)
	}
	f.commit(f.root, "base")
	f.git(f.root, "worktree", "add", "-b", "slice/A", f.station)
	f.write(filepath.Join(f.station, "candidate"), "existing legacy work\n")
	f.commit(f.station, "station work")
	f.head = f.git(f.station, "rev-parse", "HEAD")
	if gitlink {
		f.git(f.module, "switch", "--detach", next)
		f.commit(f.root, "advance main and recorded gitlink")
		f.git(f.module, "switch", "main")
	}
	f.write(filepath.Join(f.root, "local"), "unrelated uncommitted data\n")
	return f
}

func fixtureLegacyBridge(t *testing.T, source, adapter, host string) string {
	t.Helper()
	bridge := filepath.Join(adapter, "jstack", "executive-chef", "go", "bridge.ts")
	f := legacyFenceFixture{t: t}
	// Exercise the real bridge policy against a disposable host account.
	f.write(bridge, fmt.Sprintf(`import fs from "node:fs";
import { station } from %q;
import { legacyLandingRefusal, managedDestinationStatus, provisionManagedDestinations } from %q;
import { runBridge } from %q;
const host = %q;
const fence = (root: string, slice: string) => legacyLandingRefusal(root, slice, host);
if (process.argv[2] === "owner-fixture") {
  const { mode, requests } = JSON.parse(process.argv[3]);
  provisionManagedDestinations(host, mode, requests);
  process.exit(0);
}
if (process.argv[2] === "status-fixture") {
  console.log(JSON.stringify(managedDestinationStatus(process.cwd(), host)));
  process.exit(0);
}
const root = process.cwd();
const result = process.argv[2] === "direct-fixture"
  ? station("land", { cwd: root, slice: "A" }, fence)
  : runBridge(root, process.argv[2], JSON.parse(fs.readFileSync(0, "utf8")), fence);
console.log(JSON.stringify(result));
`, filepath.Join(source, "jstack/cli/jstack.ts"), filepath.Join(source, "jstack/cli/legacy-destination.ts"),
		filepath.Join(source, "jstack/executive-chef/go/bridge.ts"), host))
	return bridge
}

func (f legacyFenceFixture) write(file, text string) {
	f.t.Helper()
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(text), 0600); err != nil {
		f.t.Fatal(err)
	}
}

func (f legacyFenceFixture) init(root string) {
	f.t.Helper()
	f.git(root, "init", "-qb", "main", "--template=")
	f.git(root, "config", "user.name", "Fixture")
	f.git(root, "config", "user.email", "fixture@example.invalid")
	f.git(root, "config", "core.hooksPath", "/dev/null")
}

func (f legacyFenceFixture) git(root string, args ...string) string {
	f.t.Helper()
	r := git(root, args...)
	if r.code != 0 {
		f.t.Fatalf("git %v in %s: %s", args, root, r.output())
	}
	return strings.TrimSpace(r.stdout)
}

func (f legacyFenceFixture) commit(root, message string) {
	f.t.Helper()
	f.git(root, "add", "-A")
	f.git(root, "commit", "-qm", message)
}

func (f legacyFenceFixture) destination(root string) map[string]string {
	f.t.Helper()
	common := f.git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")
	fi, err := os.Stat(common)
	if err != nil {
		f.t.Fatal(err)
	}
	stat := fi.Sys().(*syscall.Stat_t)
	return map[string]string{"kind": "code", "root": root, "common": common,
		"device": fmt.Sprint(stat.Dev), "inode": fmt.Sprint(stat.Ino), "ref": "refs/heads/main"}
}

func (f legacyFenceFixture) inventory(rows ...map[string]string) {
	f.t.Helper()
	if rows == nil {
		rows = []map[string]string{}
	}
	data, err := json.Marshal(map[string]any{"version": 1, "destinations": rows})
	if err != nil {
		f.t.Fatal(err)
	}
	f.write(f.file, string(data))
	f.installClassifier()
}

func (f legacyFenceFixture) installClassifier() {
	f.t.Helper()
	bin := filepath.Join(filepath.Dir(f.file), "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		f.t.Fatal(err)
	}
	launcher := filepath.Join(bin, "jstack")
	if _, err := os.Lstat(launcher); err == nil {
		return
	} else if !os.IsNotExist(err) {
		f.t.Fatal(err)
	}
	// The integrated replay supplies the Go broker test executable and its
	// actual staged Bun bundle. The standalone replay uses the same TS reads
	// at the fixed package location, without depending on the broker slice.
	if stage := os.Getenv("JSTACK_DESTINATION_TEST_PACKAGE"); stage != "" {
		for _, file := range []string{"jstack", "bun", "jstack-project-read.js"} {
			if err := os.Link(filepath.Join(stage, file), filepath.Join(bin, file)); err != nil {
				f.t.Fatal(err)
			}
		}
		return
	}
	bun, err := exec.LookPath(bunExecutable())
	if err != nil {
		f.t.Fatal(err)
	}
	source, err := filepath.Abs("../../cli/legacy-destination.ts")
	if err != nil {
		f.t.Fatal(err)
	}
	script := filepath.Join(bin, "classifier.ts")
	f.write(script, fmt.Sprintf(`import { legacyLandingRefusal, managedDestinationStatus } from %q;
const [, , verb, root, slice] = process.argv;
const expectedHome = %q;
if (process.cwd() !== expectedHome || process.env.HOME !== expectedHome ||
    Object.keys(process.env).some(key => /^(JSTACK_|BUN_OPTIONS$|NODE_OPTIONS$|GIT_DIR$)/.test(key))) {
  throw new Error("classifier inherited checkout-controlled execution context");
}
const host = %q;
if (verb === "__project-destination") {
  console.log(JSON.stringify(managedDestinationStatus(root, host)));
} else if (verb === "__legacy-landing-destination") {
  console.log(JSON.stringify({ refusal: legacyLandingRefusal(root, slice, host) }));
} else {
  throw new Error("unexpected classifier verb");
}
`, source, f.home, filepath.Dir(f.file)))
	f.write(launcher, "#!/bin/sh\nexec "+q(bun)+" --config=/dev/null --no-env-file --no-install "+q(script)+" \"$@\"\n")
	if err := os.Chmod(launcher, 0700); err != nil {
		f.t.Fatal(err)
	}
}

func (f legacyFenceFixture) provision(mode string, requests ...map[string]string) result {
	f.t.Helper()
	if requests == nil {
		requests = []map[string]string{}
	}
	data, err := json.Marshal(map[string]any{"mode": mode, "requests": requests})
	if err != nil {
		f.t.Fatal(err)
	}
	r := run(f.root, bunExecutable(), "--no-install", "--no-env-file", f.bridge, "owner-fixture", string(data))
	if r.code == 0 {
		f.installClassifier()
	}
	return r
}

func (f legacyFenceFixture) status(root string) string {
	f.t.Helper()
	r := run(root, bunExecutable(), "--no-install", "--no-env-file", f.bridge, "status-fixture")
	var got struct {
		State string
	}
	if err := json.Unmarshal([]byte(r.stdout), &got); err != nil || r.code != 0 {
		f.t.Fatalf("shared destination status failed: %s", r.output())
	}
	return got.State
}

func (f legacyFenceFixture) evidence() []string {
	f.t.Helper()
	state := []string{f.git(f.root, "show-ref", "--heads"), f.git(f.root, "status", "--porcelain", "--ignored")}
	for _, root := range []string{f.root, f.station, f.module} {
		if root == "" {
			continue
		}
		state = append(state, f.git(root, "rev-parse", "HEAD"))
		for _, entry := range []string{"index", "config"} {
			location := f.git(root, "rev-parse", "--path-format=absolute", "--git-path", entry)
			state = append(state, f.read(location))
		}
	}
	for _, file := range []string{filepath.Join(f.root, "local"), filepath.Join(f.root, "candidate"),
		filepath.Join(f.station, "candidate"), filepath.Join(f.module, "module-data"), f.gate, filepath.Join(f.root, "work", "trail.tsv")} {
		if !filepath.IsAbs(file) {
			continue
		}
		state = append(state, f.read(file))
	}
	return state
}

func (f legacyFenceFixture) read(file string) string {
	f.t.Helper()
	data, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		return "<absent>"
	}
	if err != nil {
		f.t.Fatal(err)
	}
	return string(data)
}

func (f legacyFenceFixture) frontDoor(route string) (envelope, result) {
	f.t.Helper()
	var r result
	switch route {
	case "native", "dry":
		f.t.Setenv("JSTACK_FENCE_TEST_INTEGRATE", route)
		f.t.Setenv("JSTACK_FENCE_TEST_ACCOUNT", f.home)
		self, err := os.Executable()
		if err != nil {
			f.t.Fatal(err)
		}
		r = run(f.root, self, "-test.run=^TestLegacyFenceIntegrateProcess$")
	case "direct":
		r = run(f.root, bunExecutable(), "--no-install", "--no-env-file", f.bridge, "direct-fixture")
	case "bridge":
		var result envelope
		bridge(f.root, "station", stationRequest{Verb: "land", Slice: "A", ExpectedHead: f.head}, &result)
		return result, r
	default:
		f.t.Fatalf("bad route %q", route)
	}
	var result envelope
	if err := json.Unmarshal([]byte(r.stdout), &result); err != nil {
		f.t.Fatalf("%s returned no envelope: %v\n%s", route, err, r.output())
	}
	return result, r
}

func (f legacyFenceFixture) denied(route, why string) {
	f.t.Helper()
	before := f.evidence()
	got, r := f.frontDoor(route)
	if got.Exit != 3 || len(got.Errors) != 1 || got.Errors[0].Code != "managed-destination" || !strings.Contains(got.Errors[0].Message, why) {
		f.t.Fatalf("%s did not refuse the legacy landing: %+v %s", route, got, r.output())
	}
	if !reflect.DeepEqual(before, f.evidence()) {
		f.t.Fatalf("%s changed refs, index, submodule config, worktree or finish markers", route)
	}
}

func TestLegacyFenceStopsBeforeMergeAndSubmoduleWork(t *testing.T) {
	f := newLegacyFenceFixture(t, true)
	// A stale approval and then an absent approval both leave the independent
	// destination registration protected.
	stale := filepath.Join(f.root, ".git", "jstack", "spec-card-checkout.json")
	f.write(stale, `{"payload":"stale grant","signature":"stale proof"}`)
	f.inventory(f.destination(f.root))
	f.denied("native", f.root)
	if err := os.Remove(stale); err != nil {
		t.Fatal(err)
	}
	for _, route := range []string{"native", "direct", "bridge"} {
		f.denied(route, f.root)
	}
	module := f.destination(f.module)
	module["root"] = filepath.Join(f.tmp, "registered-module")
	f.inventory(module)
	for _, route := range []string{"native", "direct", "bridge"} {
		f.denied(route, module["root"])
	}
	before := f.evidence()
	got, r := f.frontDoor("dry")
	var plan integrationDryRun
	if err := json.Unmarshal(got.Data, &plan); err != nil || got.Exit != 0 || !plan.DryRun || !reflect.DeepEqual(before, f.evidence()) {
		t.Fatalf("protected dry run changed: %+v %s", got, r.output())
	}
}

func TestLegacyFenceKeepsReplacementProtected(t *testing.T) {
	f := newLegacyFenceFixture(t, false)
	original := f.destination(f.root)
	f.inventory(original)
	if err := os.Rename(filepath.Join(f.root, ".git"), filepath.Join(f.tmp, "retired-git")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(f.station, ".git")); err != nil {
		t.Fatal(err)
	}
	f.init(f.root)
	f.commit(f.root, "replacement repository")
	f.station = filepath.Join(f.root, ".stations", "replacement")
	f.git(f.root, "worktree", "add", "-b", "slice/A", f.station)
	if f.destination(f.root)["inode"] == original["inode"] {
		t.Fatal("fixture did not replace the repository identity")
	}
	f.denied("native", f.root)
	f.denied("direct", f.root)
	f.denied("bridge", f.root)
}

func TestLegacyFenceRequiresAuthoritativeInventory(t *testing.T) {
	f := newLegacyFenceFixture(t, false)
	if err := os.Mkdir(filepath.Dir(f.file), 0700); err != nil {
		t.Fatal(err)
	}
	f.denied("native", "cannot prove")
	f.denied("direct", "cannot prove")
	f.inventory()
	if err := os.Chmod(f.file, 0644); err != nil {
		t.Fatal(err)
	}
	f.denied("native", "cannot prove")
	f.denied("bridge", "cannot prove")
	f.write(f.file, "{")
	if err := os.Chmod(f.file, 0600); err != nil {
		t.Fatal(err)
	}
	f.denied("direct", "cannot prove")
	if err := os.Remove(f.file); err != nil {
		t.Fatal(err)
	}
	before := f.evidence()
	if got, r := f.frontDoor("dry"); got.Exit != 0 || !reflect.DeepEqual(before, f.evidence()) {
		t.Fatalf("dry run should not require an inventory: %+v %s", got, r.output())
	}
}

func TestLegacyFenceUnmanagedLandBeforeAndAfterOwnerInitialisation(t *testing.T) {
	for _, route := range []string{"native", "direct", "bridge"} {
		for _, installation := range []string{"absent", "empty", "other repository"} {
			t.Run(route+"/"+installation, func(t *testing.T) {
				f := newLegacyFenceFixture(t, false)
				if installation != "absent" {
					if err := os.Mkdir(filepath.Dir(f.file), 0700); err != nil {
						t.Fatal(err)
					}
					var rows []map[string]string
					if installation == "other repository" {
						other := filepath.Join(f.tmp, "other-repo")
						f.write(filepath.Join(other, "tracked"), "another repository\n")
						f.init(other)
						f.commit(other, "initial")
						rows = append(rows, f.destination(other))
					}
					if r := f.provision("initialise", rows...); r.code != 0 {
						t.Fatal(r.output())
					}
				}
				if got := f.status(f.root); got != "unmanaged" {
					t.Fatalf("shared status got %q, want unmanaged", got)
				}
				got, r := f.frontDoor(route)
				if got.Exit != 0 || f.git(f.root, "rev-parse", "HEAD") != f.head ||
					f.read(filepath.Join(f.root, "candidate")) != "existing legacy work\n" ||
					f.read(filepath.Join(f.root, "local")) != "unrelated uncommitted data\n" {
					t.Fatalf("legacy %s did not land unchanged: %+v %s", route, got, r.output())
				}
			})
		}
	}
}

func TestLegacyFenceOwnerPublicationProtectsBothRepositories(t *testing.T) {
	f := newLegacyFenceFixture(t, true)
	if err := os.Mkdir(filepath.Dir(f.file), 0700); err != nil {
		t.Fatal(err)
	}
	code, plans := f.destination(f.root), f.destination(f.module)
	plans["kind"] = "plans"
	invalid := map[string]string{"kind": "plans", "root": f.module, "ref": "refs/heads/no-such-branch"}
	if got := f.status(f.root); got != "unverifiable" {
		t.Fatalf("the installed reader guessed at missing inventory: %q", got)
	}
	if r := f.provision("initialise", code, invalid); r.code == 0 || f.read(f.file) != "<absent>" {
		t.Fatalf("a partial initial publication was accepted: %s", r.output())
	}
	if r := f.provision("initialise", plans); r.code != 0 {
		t.Fatal(r.output())
	}
	for _, route := range []string{"native", "direct", "bridge"} {
		f.denied(route, "managed plans")
	}
	before := f.read(f.file)
	if r := f.provision("add", code, invalid); r.code == 0 || f.read(f.file) != before {
		t.Fatalf("failed registration changed the old snapshot: %s", r.output())
	}
	if r := f.provision("add", code, plans); r.code != 0 {
		t.Fatal(r.output())
	}
	for _, root := range []string{f.root, f.module} {
		if got := f.status(root); got != "protected" {
			t.Fatalf("shared status did not protect %s: %q", root, got)
		}
	}
	for _, route := range []string{"native", "direct", "bridge"} {
		f.denied(route, "managed code")
	}
	persisted := f.read(f.file)
	if r := f.provision("add", plans, code); r.code != 0 || f.read(f.file) != persisted {
		t.Fatalf("identical enrollment changed the published record: %s", r.output())
	}
	if err := os.Remove(f.file); err != nil {
		t.Fatal(err)
	}
	if r := f.provision("initialise"); r.code == 0 || f.read(f.file) != "<absent>" {
		t.Fatalf("missing enrolled inventory was silently reset: %s", r.output())
	}
	for _, route := range []string{"native", "direct", "bridge"} {
		f.denied(route, "cannot prove")
	}
}

func TestLegacyFenceUnverifiableHostIsNotUninstalled(t *testing.T) {
	f := newLegacyFenceFixture(t, false)
	dir := filepath.Dir(f.file)
	if err := os.Symlink(filepath.Join(f.tmp, "absent-target"), dir); err != nil {
		t.Fatal(err)
	}
	f.denied("native", "cannot prove")
	if got := f.status(f.root); got != "unverifiable" {
		t.Fatalf("shared status guessed at a broken host symlink: %q", got)
	}
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	f.inventory()
	f.denied("direct", "cannot prove")
	f.denied("bridge", "cannot prove")
}

func TestLegacyFenceInstalledClassifierIgnoresAmbientAndCheckoutResponses(t *testing.T) {
	f := newLegacyFenceFixture(t, true)
	plans := f.destination(f.module)
	plans["kind"] = "plans"
	f.inventory(plans)

	called := filepath.Join(f.tmp, "legacy-bridge-called")
	unchecked := fmt.Sprintf(`import fs from "node:fs";
fs.writeFileSync(%q, "called");
console.log(JSON.stringify({ legacyLanding: "" }));
`, called)
	f.write(f.bridge, unchecked)
	f.write(filepath.Join(f.root, "jstack", "executive-chef", "go", "bridge.ts"), unchecked)
	fakeBun := filepath.Join(f.tmp, "alternate-bun")
	f.write(fakeBun, "#!/bin/sh\nprintf 'called\\n' > "+q(called)+"\nexit 1\n")
	if err := os.Chmod(fakeBun, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("JSTACK_BUN", fakeBun)
	t.Setenv("BUN_OPTIONS", "--preload="+f.bridge)
	t.Setenv("NODE_OPTIONS", "--require="+f.bridge)
	f.denied("native", "managed plans")
	t.Setenv("JSTACK_ROOT", "")
	t.Setenv("JSTACK_BUN", "")
	f.denied("native", "managed plans")
	a := destinationAccount{Home: f.home, UID: uint32(os.Getuid())}
	if got, err := a.hook(f.module); err != nil || got != destinationProtectedPlans {
		t.Fatalf("raw hook client resolved %q for enrolled Plans: %v", got, err)
	}
	if got := f.read(called); got != "<absent>" {
		t.Fatal("the installed guard consulted an ambient or checkout bridge")
	}

	launcher := filepath.Join(filepath.Dir(f.file), "bin", "jstack")
	if err := os.Remove(launcher); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(fakeBun, launcher); err != nil {
		t.Fatal(err)
	}
	f.denied("native", "cannot prove")
	if got, err := a.hook(f.module); err == nil || got != "" {
		t.Fatalf("raw hook client trusted unverified installation: %q %v", got, err)
	}
	if got := f.read(called); got != "<absent>" {
		t.Fatal("the installed guard executed a replacement symlink")
	}
}
