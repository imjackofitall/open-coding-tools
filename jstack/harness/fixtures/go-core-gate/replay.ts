import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const source = process.env.JSTACK_ROOT ?? path.resolve(path.dirname(fs.realpathSync(process.argv[1])), "../../../..");
const candidate = process.env.GO_CORE!;
const native = process.env.JSTACK_NATIVE_DIR!;
const measuring = process.argv[2] === "--speed";
const production = process.argv[2] === "--production";
const bun = process.execPath;
const cli = path.join(source, "jstack/cli/jstack.ts");
const open = path.join(source, "jstack/executive-chef/open-cook.ts");
const gate = path.join(source, "jstack/test.sh");
const orch = ".scratch/orchestration";
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "go-core-cases-")));
type Runtime = "Bun" | "Go" | "Installed";
type Driver = "open-cook" | "integrate" | "test";
type Run = { status: number | null; stdout: string; stderr: string; ms: number };
type Fixture = {
  root: string;
  home: string;
  bin: string;
  run: (program: string, args: string[], options?: { cwd?: string; native?: string }) => Run;
  call: (driver: Driver, ...args: string[]) => Run;
  put: (file: string, text: string, mode?: number) => void;
  read: (file: string) => string;
  git: (...args: string[]) => string;
  begin: () => void;
  commit: (subject: string, ...files: string[]) => void;
  normal: (result: Run) => readonly [number | null, string, string];
  text: (value: string) => string;
};

const save = (file: string, text: string, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};

function fixture(name: string, runtime: Runtime): Fixture {
  const root = path.join(work, name, runtime);
  const home = path.join(root, ".scratch/home");
  const bin = path.join(home, "bin");
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key in env) if (/^(GIT_|NODETERM_)/.test(key)) delete env[key];
  Object.assign(env, {
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  });
  fs.mkdirSync(bin, { recursive: true });
  const put = (file: string, text: string, mode?: number) => save(path.join(root, file), text, mode);
  const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
  const run: Fixture["run"] = (program, args, options = {}) => {
    const start = performance.now();
    const result = spawnSync(program, args, {
      cwd: options.cwd ?? root,
      env: options.native === undefined ? env : { ...env, JSTACK_NATIVE_DIR: options.native },
      encoding: "utf8", timeout: 15_000,
    });
    const ms = performance.now() - start;
    if (result.error) throw result.error;
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, ms };
  };
  const git = (...args: string[]) => {
    const p = run("git", args);
    assert.equal(p.status, 0, p.stderr);
    return p.stdout.trimEnd();
  };
  const call = (driver: Driver, ...args: string[]) => runtime === "Go" ? run(candidate, [driver, ...args])
    : driver === "test" ? run("bash", ["jstack/test.sh", ...args])
    : run(bun, driver === "open-cook" ? [open, ...args] : [cli, driver, ...args]);
  const text = (value: string) => value.replaceAll(home, "$HOME").replaceAll(root, "$ROOT")
    .replaceAll(/cook ( +)pid \d+/g, "cook $1pid PID")
    .replaceAll(/\(pid \d+:/g, "(pid PID:").replaceAll(/or kill \d+,/g, "or kill PID,")
    .replaceAll(/(cook-AL1-)[a-f0-9]{8}(-[12])/g, "$1REQUEST$2")
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)/g, "TIME");
  const normal = (p: Run) => [p.status, text(p.stdout), text(p.stderr)] as const;
  const begin = () => {
    git("init", "-qb", "main", "--template=");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "core.hooksPath", "/dev/null");
    git("config", "maintenance.auto", "false");
    put(".gitignore", ".scratch/\n.stations/\n");
  };
  const commit = (subject: string, ...files: string[]) => {
    git("add", "--", ...files);
    git("commit", "-qm", subject);
  };
  return { root, home, bin, run, call, put, read, git, begin, commit, normal, text };
}

function seedNativeGate(f: Fixture, want: number) {
  f.put("jstack/test.sh", fs.readFileSync(gate, "utf8"), 0o755);
  f.put("jstack/invariants-baseline.json", "{}\n");
  f.put("jstack/probe/core.test.ts", `import { test } from "node:test";
import assert from "node:assert/strict";
test("candidate gate", () => assert.equal(2 + 2, ${want}, "seeded runtime regression"));
`);
  f.put("jstack/dashboard/.gitkeep", "");
  f.put("package.json", '{"type":"module"}\n');
  for (const rel of ["node_modules", "jstack/dashboard/node_modules"]) {
    const deps = path.join(source, rel);
    if (fs.existsSync(deps)) fs.symlinkSync(deps, path.join(f.root, rel), "dir");
  }
  f.commit("seed installed gate", "package.json", "jstack/test.sh", "jstack/invariants-baseline.json", "jstack/probe/core.test.ts", "jstack/dashboard/.gitkeep");
}

function installedGate() {
  const f = fixture("installed-gate", "Installed");
  f.begin();
  const wrapper = path.join(f.root, "jstack/test.sh");
  f.put("jstack/test.sh", "#!/bin/sh\nmkdir -p .scratch/test/jstack\nprintf 'retained diagnostic\\n' > .scratch/test/jstack/probe.log\nprintf 'historical gate\\n'\nexit 7\n");
  f.commit("seed historical gate", ".gitignore", "jstack/test.sh");
  const historical = f.git("rev-parse", "HEAD");
  seedNativeGate(f, 4);
  const inDefault = (args: string[]) => f.run("bash", [wrapper, ...args], { cwd: f.home, native: "" });
  const syncedCLI = path.join(f.root, "kitchen/cli/jstack.ts");
  fs.symlinkSync(path.join(source, "jstack"), path.join(f.root, "kitchen"), "dir");
  const missing = inDefault([]);
  assert.equal(missing.status, 127);
  assert.match(missing.stderr, /bash jstack\/harness\/go\/install\.sh \[KITCHEN_ROOT\]/);
  for (const file of ["go-core", "invariants"]) {
    const target = path.join(f.root, ".scratch/jstack-bin", file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(native, file), target);
    fs.chmodSync(target, 0o755);
  }
  for (const args of [["extra"], ["--unknown"], ["--at"], ["--at", ""], ["--at", "HEAD", "extra"]]) {
    const result = inDefault(args);
    assert.deepEqual([result.status, result.stdout, result.stderr], [2, "", "usage: jstack/test.sh [--at <ref>]\n"]);
  }
  const badRef = inDefault(["--at", "--help"]);
  assert.equal(badRef.status, 2);
  assert.match(badRef.stderr, /--at: --help is not a commit here/);
  const old = inDefault(["--at", historical]);
  assert.deepEqual([old.status, old.stdout, old.stderr], [7, `historical gate\nfailing logs kept in .scratch/test/at/${historical}\n`, ""]);
  assert.equal(f.read(`.scratch/test/at/${historical}/probe.log`), "retained diagnostic\n");
  const runtime = f.read("jstack/probe/core.test.ts");
  f.put("jstack/probe/core.test.ts", runtime.replace(", 4,", ", 5,"));
  const runtimeRed = inDefault([]);
  assert.equal(runtimeRed.status, 1, runtimeRed.stderr + runtimeRed.stdout);
  assert.match(runtimeRed.stdout, /^FAIL probe\/\*\.test\.ts /m);
  assert.match(f.read(".scratch/test/jstack/probe.log"), /AssertionError.*seeded runtime regression/);
  f.put("jstack/probe/core.test.ts", runtime);
  f.put("jstack/probe/type.ts", 'export const checked: number = "seeded type regression";\n');
  const typeRed = inDefault([]);
  assert.equal(typeRed.status, 1, typeRed.stderr + typeRed.stdout);
  assert.match(typeRed.stdout, /^PASS probe\/\*\.test\.ts:/m);
  assert.match(typeRed.stdout, /^FAIL tsc --erasableSyntaxOnly /m);
  assert.match(f.read(".scratch/test/jstack/tsc.log"), /type\.ts.*TS2322/);
  const committed = inDefault(["--at", "HEAD"]);
  assert.equal(committed.status, 0, committed.stderr + committed.stdout);
  assert.match(committed.stdout, /^PASS invariants --check:/m);
  assert.match(committed.stdout, /^PASS probe\/\*\.test\.ts:/m);
  assert.equal(f.git("worktree", "list", "--porcelain").split("worktree ").length, 2);
  const launch = f.run(path.join(native, "go-core"), ["open-cook", "--help"]);
  assert.deepEqual([launch.status, launch.stdout, launch.stderr], [2, "", "go-core: unknown command open-cook\n"]);

  for (const [args, diagnostic] of [
    [["--json"], /required: SLICE/],
    [["A", "B"], /unrecognized arguments: B/],
    [["A", "--bogus"], /Unknown option '--bogus'/],
    [["A", "--trail"], /argument missing/],
    [["A", "--tell", "--dry-run"], /argument is ambiguous/],
    [["A", "--keep-open=false"], /does not take an argument/],
  ] as const) {
    const result = f.run(bun, [syncedCLI, "integrate", ...args]);
    assert.deepEqual([result.status, result.stdout], [2, ""]);
    assert.match(result.stderr, diagnostic);
  }
}

const times: Record<string, Partial<Record<Runtime, number>>> = {};
function timed<T>(scenario: string, runtime: Runtime, result: Run, observation: T) {
  (times[scenario] ??= {})[runtime] = result.ms;
  return observation;
}

function testAt(runtime: Runtime) {
  const f = fixture("gate-at", runtime);
  f.begin();
  f.put("jstack/test.sh", `#!/bin/sh\ncd "$(dirname "$0")/.."\ntest ! -e untracked && grep -qx tracked a.txt || exit 5\nmkdir -p .scratch/test/jstack\necho 'seeded detached error' > .scratch/test/jstack/probe.log\necho 'FAIL detached probe'\nexit 7\n`);
  f.put("a.txt", "tracked\n");
  f.commit("seed gate", ".gitignore", "a.txt", "jstack/test.sh");
  fs.copyFileSync(gate, path.join(f.root, "jstack/test.sh"));
  f.put("untracked", "not in the candidate\n");
  const sha = f.git("rev-parse", "HEAD");
  const missing = f.call("test", "--at");
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /usage: jstack\/test.sh/);
  const bad = f.call("test", "--at", "not-a-ref");
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--at: not-a-ref is not a commit here/);
  const detached = f.call("test", "--at", sha);
  assert.equal(detached.status, 7, detached.stderr);
  assert.equal(f.read(`.scratch/test/at/${sha}/probe.log`), "seeded detached error\n");
  assert.equal(f.git("worktree", "list", "--porcelain").split("worktree ").length, 2);
  return timed("detached gate and log retention", runtime, detached, [missing, bad, detached].map(f.normal));
}

function card(status: string, check: string) {
  return `---
id: KT-9
title: Gate candidate
area: test
status: ${status}
owner: Chef
agent: ${status === "doing" ? "cook-a" : "null"}
estimate: null
created: "2026-01-01T00:00:00Z"
updated: "2026-01-01T00:00:00Z"
acceptance:
  - id: a1
    text: The candidate passes its command
    how: command
    command: ${JSON.stringify(check)}
    claim: null
    verified: null
suggestions: []
log: []
---
`;
}
const cardFile = ".plans/test/cards/KT-9.md";

function launchFixture(runtime: Runtime, name: string) {
  const f = fixture(name, runtime);
  f.begin();
  f.put(cardFile, card("ready", "true"));
  f.commit("seed launch", ".gitignore", cardFile);
  f.put("kitchen.config", `[paths.shared]\ntodos = "work/todos"\n[team]\ncook = "sh ${f.root}/cook.sh"\n`);
  f.put("brief.md", 'Owns: a.ts.\nReader: an isolated kitchen\nChef: "run the checked work"\n');
  f.put("check.sh", "true\n");
  f.put("cook.sh", '#!/bin/sh\nprintf "cook got %s\\n" "$*"\nsleep 30\n', 0o755);
  const args = ["AL1", "--card", "KT-9", "--brief", "brief.md", "--check", "check.sh", "--area", "Probe", "--title", "Gate cook", "--order", "order"];
  return { f, args };
}

function headless(runtime: Runtime) {
  const { f, args } = launchFixture(runtime, "headless");
  const wrong = f.call("open-cook", ...args.filter((_, i) => i !== 1 && i !== 2), "--dry-run");
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /no card named/);
  f.put(cardFile, card("idea", "true"));
  const idea = f.call("open-cook", ...args);
  assert.equal(idea.status, 1);
  assert.match(idea.stderr, /KT-9 "Gate candidate" is in Idea, not Ready/);
  assert.ok(!fs.existsSync(path.join(f.root, ".stations")));
  f.put(cardFile, card("ready", "true"));
  const dry = f.call("open-cook", ...args, "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /moves to Doing, taken by AL1/);
  assert.ok(!fs.existsSync(path.join(f.root, ".stations")));
  const started = f.call("open-cook", ...args);
  const pid = Number(/^cook +pid (\d+)/m.exec(started.stdout)?.[1] ?? 0);
  try {
    assert.equal(started.status, 0, started.stderr);
    assert.ok(pid);
    const log = ".stations/AL1/.scratch/cook.log";
    const sent = `${orch}/sent/AL1.md`;
    const expected = `cook got @${f.root}/${sent}\n`;
    const end = performance.now() + 1000;
    const wait = new Int32Array(new SharedArrayBuffer(4));
    while (f.read(log) !== expected && performance.now() < end) Atomics.wait(wait, 0, 0, 10);
    assert.equal(f.read(log), expected);
    assert.equal(fs.realpathSync(path.join(f.root, ".stations/AL1", sent)), path.join(f.root, sent));
    assert.match(f.read(cardFile), /^status: doing$/m);
    assert.equal(f.read("work/orders/order/checks/AL1.sh"), "true\n");
    assert.equal(f.read("work/orders/order/briefs/AL1.md"), f.read(sent));
    const duplicate = f.call("open-cook", ...args);
    assert.equal(duplicate.status, 1);
    assert.match(duplicate.stderr, /AL1's cook is still running/);
    return timed("headless cook start", runtime, started, [f.normal(wrong), f.normal(idea), f.normal(dry), f.normal(started), f.normal(duplicate), f.text(f.read(sent))]);
  } finally {
    if (pid) process.kill(-pid, "SIGTERM");
  }
}

function canvasShim(f: Fixture, shove: boolean) {
  const term = "term-probe-00000001";
  const frame = "group-probe-00000002";
  const sent = `${f.root}/${orch}/sent/AL1.md`;
  save(path.join(f.bin, "ps"), `#!/bin/sh\nif [ -f '${f.root}/.scratch/canvas-open' ]; then\n  printf ' 4242 Thu Jan  1 00:00:00 2026 sh %s @%s\\n' '${f.root}/cook.sh' '${sent}'\nfi\n`, 0o755);
  save(path.join(f.home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh"), `#!/bin/sh
set -eu
cd '${f.root}'
if [ "$1" != list ]; then printf '%s\\n' "$1" >> .scratch/canvas-calls; fi
case "$1" in
  list)
    if [ -f .scratch/shoved ]; then x=99; else x=10; fi
    echo "term-chef-00000001 [terminal] Unrelated @ $x,10 80×60"
    if [ -f .scratch/canvas-open ]; then
      if [ -f .scratch/canvas-frame ]; then
        echo '${frame} [group] Probe @ 0,1248 1104×1200'
        echo '${term} [terminal] cook @ 24,1310 1028×1100 in ${frame}'
      else
        echo '${term} [terminal] cook @ 4400,0 1028×1100'
      fi
    fi ;;
  open-terminal) : > .scratch/canvas-open; echo 'opened 1 terminal(s): ${term}' ;;
  group) : > .scratch/canvas-frame; echo 'grouped 1 node(s) into ${frame}' ;;
  rename) ${shove ? ": > .scratch/shoved; " : ""}echo ok ;;
  place|arrange|resize) echo ok ;;
  *) echo "unexpected canvas call $*" >&2; exit 9 ;;
esac
`);
  return { term, frame };
}

function canvasLaunch(runtime: Runtime, shove: boolean) {
  const { f, args } = launchFixture(runtime, shove ? "canvas-guard" : "canvas-launch");
  const { term, frame } = canvasShim(f, shove);
  const r = f.call("open-cook", ...args);
  assert.equal(r.status, shove ? 1 : 0, r.stderr);
  if (shove) {
    assert.match(r.stderr, /moved what open-cook did not make/);
    assert.match(r.stderr, /No canvas call was made after it/);
  }
  const record = JSON.parse(f.read(`${orch}/nodes/AL1.json`));
  assert.deepEqual(record, { slice: "AL1", node: term, title: "Gate cook", frame });
  const mutations = f.read(".scratch/canvas-calls").trimEnd().split("\n");
  assert.deepEqual(mutations.slice(0, 4), ["open-terminal", "group", "place", "rename"]);
  if (shove) assert.equal(mutations.length, 4);
  else assert.ok(mutations.includes("arrange"));
  return timed(shove ? "canvas guard refusal" : "canvas cook start", runtime, r, [f.normal(r), record, mutations]);
}

function integration(runtime: Runtime) {
  const f = fixture("integrate", runtime);
  f.begin();
  if (runtime === "Installed") {
    seedNativeGate(f, 5);
    fs.symlinkSync(path.join(source, "jstack"), path.join(f.root, "kitchen"), "dir");
  }
  const suite = runtime === "Installed" ? "bash jstack/test.sh" : 'grep -qx candidate a.txt && test ! -e private.txt && echo PASS suite';
  const accepted = 'grep -qx candidate a.txt && test ! -e private.txt && echo PASS card';
  const config = `[tests]\ncommand = ${JSON.stringify(suite)}\n`;
  f.put("a.txt", "base\n");
  f.put("kitchen.config", config);
  f.commit("seed land", ".gitignore", "a.txt", "kitchen.config");
  f.git("init", "-q", "--bare", "-b", "main", ".scratch/origin.git");
  f.git("remote", "add", "origin", path.join(f.root, ".scratch/origin.git"));
  const base = f.git("rev-parse", "HEAD");
  f.git("clone", "-q", "--bare", ".", ".scratch/sub-origin.git");
  f.git("clone", "-q", ".scratch/sub-origin.git", ".scratch/sub");
  f.git("update-index", "--add", "--cacheinfo", `160000,${base},.scratch/sub`);
  f.git("commit", "-qm", "track submodule");
  f.git("-C", ".scratch/sub", "checkout", "-q", "--detach");
  const ahead = f.git("-C", ".scratch/sub", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", `${base}^{tree}`, "-p", base, "-m", "unpushed submodule main");
  f.git("-C", ".scratch/sub", "update-ref", "refs/heads/main", ahead);
  assert.equal(f.git("-C", ".scratch/sub", "rev-list", "--count", "origin/main..main"), "1");
  const remotes = ["origin", "sub-origin"];
  if (runtime === "Installed")
    for (const name of remotes)
      f.put(`.scratch/${name}.git/hooks/pre-receive`, '#!/bin/sh\n: > unexpectedly-pushed\n', 0o755);
  const main = f.git("rev-parse", "main");
  f.put(cardFile, card("doing", accepted));
  // Existing command creates the real lease; the legacy brief recovers the card for this lease.
  const made = f.run(bun, [cli, "station", "new", "A", "--holder", "cook-a", "--json"]);
  assert.equal(made.status, 0, made.stderr + made.stdout);
  f.put(`${orch}/sent/A.md`, "# KT-9: Gate candidate\n");
  f.put(".stations/A/a.txt", "candidate\n");
  f.git("-C", ".stations/A", "add", "a.txt");
  f.git("-C", ".stations/A", "commit", "-qm", "candidate");
  let head = f.git("rev-parse", "slice/A");
  f.put("private.txt", "not in detached gate\n");
  const refs = () => remotes.map((name) => f.git("--git-dir", `.scratch/${name}.git`, "for-each-ref"));
  const before = refs();
  assert.match(before[1], /refs\/heads\/main/);
  assert.equal(before[0], "");
  const results: unknown[] = [];
  const opts = ["A", "--keep-open", "--no-rebuild"];
  const trail = "work/trail/gate.tsv";
  const atStation = (...args: string[]) => f.run(bun, [path.join(f.root, "kitchen/cli/jstack.ts"), "integrate", ...opts, ...args], { cwd: path.join(f.root, ".stations/A") });
  if (runtime === "Installed") {
    const dry = atStation("--trail=" + trail, "--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /\bdry run: nothing changed/);
    assert.match(dry.stdout, /bash jstack\/test\.sh/);
    assert.equal(dry.stderr, "");
    assert.equal(f.git("rev-parse", "main"), main);
  }
  const attempt = (label: string, code: number, error?: string) => {
    const flags = ["--trail", trail, "--json"];
    const r = runtime === "Installed" ? atStation(...flags) : f.call("integrate", ...opts, ...flags);
    assert.equal(r.status, code, r.stderr + r.stdout);
    const env = JSON.parse(r.stdout);
    assert.deepEqual([env.verb, env.exit, env.ok], ["integrate", code, code === 0]);
    assert.equal(env.sources[0].source, "git worktree list");
    assert.equal(env.errors[0]?.code, error);
    if (code !== 0) assert.equal(f.git("rev-parse", "main"), main);
    assert.deepEqual(refs(), before);
    for (const name of remotes)
      assert.ok(!fs.existsSync(path.join(f.root, `.scratch/${name}.git/unexpectedly-pushed`)), name);
    const [status, stdout, stderr] = f.normal(r);
    results.push([status, JSON.parse(stdout), stderr]);
    return timed(label, runtime, r, { r, env });
  };
  f.put("kitchen.config", '[team]\ncook = "unused"\n');
  attempt("integration without test command", 2, "no-tests");
  f.put("kitchen.config", config);
  attempt("missing independent review", 3, "lane-evidence");
  const review = `${orch}/lanes/A/review.md`;
  const verdict = (by: string) => f.put(review, `PASS ${head}\nBy: ${by}\nCommand: inspect the candidate\n`);
  verdict("cook-a");
  assert.match(attempt("self-authored review", 3, "lane-evidence").env.errors[0].message, /cooked the slice/);
  verdict("fixture taster");
  f.put(cardFile, card("doing", "echo seeded card error; exit 7"));
  const red = attempt("red accepted card command", 3, "card-command-failed");
  assert.match(red.r.stderr, /seeded card error/);
  assert.match(red.env.errors[0].message, /KT-9 a1.*exit 7/);
  assert.doesNotMatch(red.r.stderr, /^test {4}/m);
  f.put(cardFile, card("doing", accepted));
  if (runtime === "Installed") {
    const suiteRed = attempt("installed suite prevents landing", 3, "tests-failed");
    assert.equal(suiteRed.env.data.tests.at, head);
    assert.match(suiteRed.r.stderr, /^FAIL probe\/\*\.test\.ts/m);
    assert.doesNotMatch(f.read(trail), /\tintegrate\tlanded\t/);
    f.put(".stations/A/jstack/probe/core.test.ts", f.read("jstack/probe/core.test.ts").replace(", 5,", ", 4,"));
    f.git("-C", ".stations/A", "add", "jstack/probe/core.test.ts");
    f.git("-C", ".stations/A", "commit", "-qm", "fix candidate gate");
    head = f.git("rev-parse", "slice/A");
    attempt("review must name the repaired head", 3, "lane-evidence");
    verdict("fixture taster");
  }
  const green = attempt("reviewed local-only landing", 0);
  assert.deepEqual([green.env.data.land.to, green.env.data.pushed, green.env.data.note], [head, false, null]);
  assert.equal(f.git("show", "main:a.txt"), "candidate");
  assert.equal(f.git("rev-parse", "main^"), head);
  assert.equal(f.git("worktree", "list", "--porcelain").split("worktree ").length, 3);
  if (runtime === "Installed") {
    assert.equal(green.env.data.tests.at, head);
    assert.equal(green.env.data.tests.passed, 3);
    assert.match(green.r.stderr, /^PASS card$/m);
    for (const suite of [/^PASS probe\/\*\.test\.ts:/m, /^PASS tsc --erasableSyntaxOnly:/m, /^PASS invariants --check:/m])
      assert.match(green.r.stderr, suite);
  } else {
    assert.deepEqual(green.r.stderr.match(/^PASS .*$/gm), ["PASS card", "PASS suite"]);
  }
  assert.match(green.r.stderr, /push {4}none: no signed push \(--push FILE\), so the landing stays local/);
  const trailBody = f.read(trail);
  assert.match(trailBody, /\tintegrate\tlanded\t.*\tdone\tA/);
  const landed = JSON.parse(f.read(`${orch}/landings.jsonl`));
  assert.deepEqual([landed.slice, landed.from, landed.to, landed.evidenced], ["A", main, head, true]);
  return [results, f.text(trailBody), { ...landed, at: "TIME" }, before];
}

const cases = [
  ["detached gate and negative refs", testAt],
  ["headless launch, Ready lane, duplicate cook, and no-write dry run", headless],
  ["canvas launch and layout", (r: Runtime) => canvasLaunch(r, false)],
  ["canvas guard stops after moving an unrelated window", (r: Runtime) => canvasLaunch(r, true)],
  ["local-only landing, independent review, and red accepted command", integration],
] as const;

const orders = [["Bun", "Go"], ["Go", "Bun"]] as const;
function stats(samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b);
  const mid = sorted.length / 2;
  return { samples, median: (sorted[mid - 1] + sorted[mid]) / 2, p90: sorted[Math.ceil(sorted.length * 0.9) - 1] };
}

function speed() {
  const dir = process.env.COOK_ORCH || path.join(source, ".scratch/orchestration");
  const evidence = path.join(dir, "mbt001");
  const landing: { samples: { order: ["Bun", "Go"] | ["Go", "Bun"]; warmup: boolean; ms: Record<"Bun" | "Go", number> }[] } =
    JSON.parse(fs.readFileSync(path.join(evidence, "finish-speed-landing-parity.json"), "utf8"));
  const fixtures = { Bun: fixture("gate-speed", "Bun"), Go: fixture("gate-speed", "Go") };
  for (const f of Object.values(fixtures)) {
    f.begin();
    seedNativeGate(f, 4);
  }
  // The parent of the cutover uses Node. 45b5c7a preserves its Bun port.
  const baseline = fixtures.Bun.git("-C", source, "show", "45b5c7a27b4d65dca75dedc819dd7d7c4f275186:jstack/test.sh");
  // Keep the native invariants checker fixed; only the gate driver is under test.
  fixtures.Bun.put("jstack/test.sh", baseline.replace(
    "bun jstack/invariants/invariants.ts --check", '"$JSTACK_NATIVE_DIR/invariants" --check',
  ) + "\n");
  const run = (runtime: "Bun" | "Go") => {
    const f = fixtures[runtime];
    const result = runtime === "Bun" ? f.run("bash", ["jstack/test.sh"], { native })
      : f.run(path.join(native, "go-core"), ["test"], { native });
    assert.deepEqual([result.status, result.stderr], [0, ""], result.stdout);
    assert.match(result.stdout, /^PASS probe\/\*\.test\.ts:/m);
    assert.match(result.stdout, /^PASS tsc --erasableSyntaxOnly:/m);
    assert.match(result.stdout, /^PASS invariants --check:/m);
    assert.deepEqual(fs.readdirSync(path.join(f.root, ".scratch/test/jstack")), []);
    return result;
  };
  const expected = run("Bun").stdout;
  assert.equal(run("Go").stdout, expected);
  console.log(`Core gate green parity (exit 0, empty stderr):\n${expected.trimEnd()}`);
  const measured: typeof landing.samples = [];
  for (let i = 0; i < 23; i++) {
    const order = orders[i % 2];
    const ms = { Bun: 0, Go: 0 };
    for (const runtime of order) {
      const result = run(runtime);
      assert.equal(result.stdout, expected, `${runtime}, pair ${i + 1}`);
      ms[runtime] = result.ms;
    }
    if (i >= 3) measured.push({ order: [...order], warmup: false, ms });
  }
  const summarize = (name: string, pairs: typeof measured) => {
    const misses: string[] = [];
    const byOrder = Object.fromEntries(orders.map(([first]) => {
      const order = `${first} first`;
      const pair = pairs.filter(p => !p.warmup && p.order[0] === first);
      assert.equal(pair.length, 10, `${name}, ${order}`);
      const Bun = stats(pair.map(p => p.ms.Bun)), Go = stats(pair.map(p => p.ms.Go));
      if (Go.median > 0.95 * Bun.median) misses.push(`${order}: Go median improved by less than 5%`);
      if (Go.p90 >= 1.05 * Bun.p90) misses.push(`${order}: Go p90 regressed by at least 5%`);
      console.log(`${name}, ${order} (median / p90 ms): Bun ${Bun.median.toFixed(2)} / ${Bun.p90.toFixed(2)}, Go ${Go.median.toFixed(2)} / ${Go.p90.toFixed(2)}`);
      return [order, { Bun, Go }];
    }));
    return { name, selected: misses.length ? "Bun" : "Go", why: misses.join("; ") || "Go meets the median and p90 bar in both orders", orders: byOrder };
  };
  const operations = [summarize("integrate", landing.samples), summarize("test", measured)];
  fs.writeFileSync(path.join(evidence, "orchestration-speed.json"), JSON.stringify({ operations }, null, 2) + "\n");
  for (const op of operations) console.log(`${op.name}: ${op.selected} (${op.why})`);
}

function launchTimings(driver: "open-cook" | "integrate") {
  const ref = fixture(`${driver}-help`, "Bun");
  const go = fixture(`${driver}-help`, "Go");
  const values = { Bun: [] as number[], Go: [] as number[] };
  for (let i = 0; i < 14; i++) {
    const order = i % 2 ? [go, ref] : [ref, go];
    const [first, second] = order.map((f) => f.call(driver, "--help"));
    assert.deepEqual([first.status, first.stdout, first.stderr], [0, second.stdout, second.stderr]);
    assert.equal(second.status, 0);
    if (i >= 2) {
      values.Bun.push((i % 2 ? second : first).ms);
      values.Go.push((i % 2 ? first : second).ms);
    }
  }
  const stats = (xs: number[]) => {
    xs.sort((a, b) => a - b);
    return `${((xs[5] + xs[6]) / 2).toFixed(2)} / ${xs[10].toFixed(2)} ms`;
  };
  console.log(`launch only ${driver} --help (median / p90, n=12): Bun ${stats(values.Bun)}, Go ${stats(values.Go)}`);
}

try {
  if (production) {
    installedGate();
    console.log("installed gate: green, runtime and type failures, historical and native refs, argument failures, and no native open-cook");
    integration("Installed");
    console.log("installed integrate: independent review, red suite blocks landing, local landing leaves both remotes untouched");
  } else if (measuring) {
    speed();
  } else {
    for (const [i, [name, scenario]] of cases.entries()) {
      const order: Runtime[] = i % 2 ? ["Go", "Bun"] : ["Bun", "Go"];
      const [first, second] = order.map(scenario);
      assert.deepEqual(first, second, name);
      console.log(`parity: ${name}`);
    }
    for (const [scenario, time] of Object.entries(times)) {
      console.log(`actual work ${scenario}: Bun ${time.Bun!.toFixed(2)} ms, Go ${time.Go!.toFixed(2)} ms`);
    }
    launchTimings("open-cook");
    launchTimings("integrate");
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
