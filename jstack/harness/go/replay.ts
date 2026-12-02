import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [go, git, mode] = process.argv.slice(2);
assert.ok(go && git && (mode === "parity" || mode === "launch"), "expected Go binary, git binary and parity|launch");
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const reference = new URL("../fixtures/go-git-gate/reference/invariants.ts.txt", import.meta.url);
const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "jstack-go-replay-"));
const script = path.join(work, "reference/jstack/invariants/invariants.ts");
fs.mkdirSync(path.dirname(script), { recursive: true });
fs.copyFileSync(reference, script);
const bun = [process.execPath, "--no-install", "--no-env-file", script];

type Files = Record<string, string>;
type Run = { exit: number; stdout: unknown; stderr: string; written: Record<string, string | null> };
type Step = { args: string[]; exit: number; writes?: string[] };
type Case = { name: string; files: Files; steps: Step[]; saved?: string; commits?: boolean; installed?: "jstack" | "kitchen" };
const fixture = <T>(name: string): T => JSON.parse(fs.readFileSync(new URL(`../fixtures/invariants/${name}.json`, import.meta.url), "utf8"));
const trees = fixture<Record<"passing" | "refused", Files>>("trees");
const saved = fixture<Record<string, Run>>("expected");
const baseline = "jstack/invariants-baseline.json";
const results = ".scratch/formal/results.json";
const noChecks = { "skipped-test": null, "silenced-check": null };
const clean = { [baseline]: JSON.stringify({ checks: noChecks }) };
const seed = { ...trees.passing, [baseline]: JSON.stringify({ checks: {
  ...noChecks, custom: { why: "Use the safe value.", pattern: "^export.*unsafeValue", files: ["src/*.ts"] },
}, extra: { keep: "a<b>&c" } }) };
const lower = { ...trees.passing, [baseline]: JSON.stringify({ sources: {
  "unsafe-value": { "src/gone.ts": 3, "src/a.ts": 2 }, "skipped-test": {}, "retired-check": { "src/old.ts": 1 },
}, checks: { "unsafe-value": { pattern: "unsafeValue", files: ["src/*.ts"], why: "Use the safe value." } } }) };
const coverage = {
  ...clean,
  ".plans/pilot.md": "## Requirement: ALL-10 The plan holds\n- Stated\n\n```\nRequirement: ALL-99 Example only\n```\n",
  "src/b.py": '# Requirement: ALL-2 The Python test links\n# Relied on: ALL-2 test_ALL_2_holds\ny=1\n# Requirement: ALL-14 A link is missing\n# Relied on: ALL-14 test_gone\n',
  "src/tests/test_pilot.py": "def test_ALL_2_holds(): pass\nasync def test_ALL_4_holds(): pass\ndef test_ALL_140_near(): pass\n",
  "src/a.ts": '// Requirement: ALL-1 The Node test links\n// Relied on: ALL-1 a "quote"\n// Relied on: ALL-1 template test\nexport {};\n// Requirement: ALL-4 A test has no link\n',
  "src/a.test.ts": `test('a "quote"', () => {});\nit(\`template test\`, () => {});\n`,
  "src/core.rs": "// Requirement: ALL-5 The Rust test links\n// Relied on: ALL-5 rust_holds\n#[tokio::test]\n#[cfg(test)]\nasync fn rust_holds() {}\n",
  "src/Rules.swift": "// Requirement: ALL-6 Both Swift tests link\n// Relied on: ALL-6 display name\n// Relied on: ALL-6 testXCTHolds\n",
  "AppTests/Pilot.swift": '@Test("display name")\nfunc swiftHolds() {}\nfunc testXCTHolds() {}\n',
  "src/go.go": "// Requirement: ALL-7 The Go test links\n// Relied on: ALL-7 TestALL_7_holds\n",
  "src/go_test.go": "func TestALL_7_holds(t *testing.T) {}\n",
  "src/shell.sh": "# Requirement: ALL-8 The shell test links\n# Relied on: ALL-8 src/check.test.sh\n",
  "src/check.test.sh": "exit 0\n",
  "src/proofs.py": '# Requirement: ALL-9 Proof results show\n# Proved: laws/pilot.bend!good\n# Proved: laws/pilot.bend!failed\n# Proved: laws/pilot.bend!unknown\n# Proved: laws/pilot.bend!gone\n# Proved: shared.bend!good\n# Proved: lost.bend!good\n# Stated\n',
  "formal/laws/pilot.bend": "def good(): return True\ndef failed(): return False\ndef unknown(): return True\ndef ns.gone(): return True\n",
  "formal/shared.bend": "def good(): return True\n",
  "src/shared.bend": "def good(): return True\n",
  [results]: '{"formal/laws/pilot.bend!good":"proved","formal/laws/pilot.bend!failed":"failed"}',
  "src/duplicate.ts": "// Requirement: ALL-1 The Node test links\n// Relied on: ALL-1 escape\\'d\n// Requirement: ALL-10 A different name clashes\n// Stated\n",
  "src/duplicate.spec.ts": "test('escape\\'d', () => {});\n",
  "src/standalone.md": "Requirement: ALL-11 A test will come later\nPlanned\nRequirement: ALL-12 This holds without a test\nStated\n",
  "src/hidden/.ignore/skip.md": "Requirement: HIDDEN-1 Not live\n",
  "node_modules/skip.md": "Requirement: HIDDEN-2 Not live\n",
  "kitchen/jstack.lock": '{"files":{"copied.ts":"0","dashboard/copied.js":"0"}}',
  "kitchen/copied.ts": "// Requirement: ALL-13 Copied kitchen code\n// Relied on: ALL-13 upstream holds\n",
  "dashboard/copied.js": "// Requirement: ALL-15 Copied display code\n// Relied on: ALL-15 upstream holds\n",
};
const step = (exit: number, ...args: string[]): Step => ({ exit, args });
const tightened = (args: string[]): Step => ({ args, exit: 0, writes: [`tree/${baseline}`] });
const cases: Case[] = [
  { name: "saved passing", files: trees.passing, steps: [step(0, "--check")], saved: "passing" },
  { name: "saved refused", files: trees.refused, steps: [step(1, "--check")], saved: "refused" },
  { name: "passing and table or envelope selection", files: trees.passing, steps: [step(0), step(0, "--json"),
    step(0, "--json", "PILOT-1"), step(2, "--json", "ABSENT-1")] },
  { name: "refused table and envelopes", files: trees.refused, steps: [step(1), step(1, "--json"), step(1, "--json", "PILOT-1", "--check")] },
  { name: "tighten seed then check", files: seed, steps: [step(1, "--check"), tightened(["--tighten"]), step(0, "--check")] },
  { name: "tighten lower then idempotent", files: lower, steps: [step(0), tightened(["--tighten", "--json"]),
    step(0, "--tighten", "--json"), step(0, "--check")] },
  { name: "tighten cannot raise existing counts", files: trees.refused, steps: [tightened(["--tighten"]), step(1, "--check")] },
  { name: "bad arguments", files: trees.passing, steps: [step(2, "--bogus"), step(2, "--root"), step(2, "--commits"),
    step(2, "--json", "wrong-id"), step(0, "--help"), step(0, "-h")] },
  { name: "bad baseline syntax", files: { ...trees.passing, [baseline]: "{\"checks\":" }, steps: [step(2, "--json"), step(2, "--check")] },
  { name: "bad baseline shape", files: { ...trees.passing, [baseline]: '{"checks":{"broken":{}}}' }, steps: [step(2, "--json")] },
  { name: "bad proof result syntax", files: { ...trees.passing, [results]: "{" }, steps: [step(2, "--json")] },
  { name: "requirements, ordering, tests, proofs and lock", files: coverage, steps: [step(1, "--json"), step(1), step(1, "--check")] },
  { name: "commit range accepts known and new requirements; refuses unnamed and unknown IDs", files: { ...clean,
    "src/a.py": "# Requirement: FIX-1 The fix restores one thing\n# Stated\nx = 0\n",
  }, commits: true, steps: [step(0, "--json", "--commits", "HEAD~4..HEAD~2"), step(1, "--json", "--commits", "HEAD~4..HEAD"),
    step(1, "--check", "--commits", "HEAD~1..HEAD"), step(2, "--json", "--commits", "missing..HEAD")] },
  { name: "published kitchen layout and implicit root outside cwd", installed: "kitchen", files: { ...coverage,
    "kitchen/invariants-baseline.json": JSON.stringify({ checks: noChecks }),
  }, steps: [step(1, "--json"), step(0, "--help")] },
];

function put(root: string, name: string, content: string) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function sandbox(cwd: string, reverse: boolean, withGit: boolean): NodeJS.ProcessEnv {
  fs.mkdirSync(cwd);
  const home = path.join(cwd, "home");
  const bin = path.join(cwd, "bin");
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  if (withGit) fs.symlinkSync(git, path.join(bin, "git"));
  return {
    PATH: bin, HOME: home, TMPDIR: home, EDITOR: reverse ? "emacs" : "vi",
    LC_ALL: reverse ? "en_US.UTF-8" : "C", TZ: reverse ? "Pacific/Auckland" : "UTC",
    NODE_ENV: reverse ? "production" : "development",
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
    GIT_AUTHOR_NAME: "Replay", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Replay", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
}

function launch(command: string[], args: string[], cwd: string, env: NodeJS.ProcessEnv, timed = false) {
  const [bin, ...prefix] = command;
  const result = spawnSync(bin, [...prefix, ...args], { cwd, env, encoding: "utf8", timeout: 5000,
    stdio: timed ? "ignore" : "pipe", maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.notEqual(result.status, null, `${bin}: killed by ${result.signal}`);
  return result;
}

function commitHistory(cwd: string, env: NodeJS.ProcessEnv, tree: string) {
  const g = (...args: string[]) => {
    const result = launch([git], ["-C", tree, ...args], cwd, env);
    assert.equal(result.status, 0, result.stderr);
  };
  g("init", "-q", "--template=", "--object-format=sha1", "-b", "replay");
  g("add", ".");
  g("commit", "-qm", "fixture base");
  const changes = [
    ["fix: restores FIX-1", "src/a.py", "x = 1\n"],
    ["fix: add the missing requirement", "src/b.py", "# Requirement: FIX-2 The new requirement holds\n# Stated\n"],
    ["fix(cli): restores UNKNOWN-1", "src/a.py", "x = 2\n"],
    ["fix!: names nothing", "src/a.py", "x = 3\n"],
  ];
  for (const [msg, file, text] of changes) {
    fs.appendFileSync(path.join(tree, file), text);
    g("add", file);
    g("commit", "-qm", msg);
  }
}

function snapshot(cwd: string): Files {
  const files: Files = {};
  for (const entry of fs.readdirSync(cwd, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const name = path.relative(cwd, file);
    if (entry.isFile()) files[name] = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    else if (entry.isSymbolicLink()) files[name] = `link:${fs.readlinkSync(file)}`;
    else if (entry.isDirectory()) files[name] = "directory";
  }
  return files;
}

function normaliseCommands(text: string): string {
  return text.replace(/(?<![\w/])(jstack|kitchen)\/invariants\/invariants(?![\w./-])/g, "bun --no-install --no-env-file $1/invariants/invariants.ts");
}

function envelope(stdout: string, tree: string): unknown {
  if (!stdout.startsWith("{")) return normaliseCommands(stdout);
  stdout = normaliseCommands(stdout);
  assert.ok(stdout.endsWith("\n"), "JSON output ends with a newline");
  const value = JSON.parse(stdout);
  for (const s of value.sources) {
    assert.match(s.readAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00$/);
    s.readAt = "<clock>";
    if (s.source === tree || s.source.startsWith(`${tree}/`)) s.source = `<fixture>${s.source.slice(tree.length)}`;
  }
  return value;
}

function run(test: Case, cwd: string, reverse: boolean, runtime: "Bun" | "Go", candidate = [go]): Run[] {
  const tree = path.join(cwd, "tree");
  const env = sandbox(cwd, reverse, !!test.commits);
  try {
    const files = Object.entries(test.files);
    for (const [name, text] of reverse ? files.reverse() : files) put(tree, name, text);
    if (test.commits) commitHistory(cwd, env, tree);
    let command = runtime === "Go" ? candidate : bun;
    if (test.installed) {
      const target = path.join(tree, test.installed, "invariants");
      fs.mkdirSync(target, { recursive: true });
      const old = path.join(target, path.basename(script));
      const next = path.join(target, "invariants");
      fs.copyFileSync(script, old);
      fs.copyFileSync(go, next);
      command = runtime === "Go" ? [next] : [...bun.slice(0, -1), old];
    }
    return test.steps.map(({ args }) => {
      const before = snapshot(cwd);
      const result = launch(command, test.installed || args.includes("--root") ? args : [...args, "--root", "tree"], cwd, env);
      const after = snapshot(cwd);
      const written = Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
        .filter(name => before[name] !== after[name]).map(name => [name, after[name] ?? null]));
      return { exit: result.status!, stdout: envelope(result.stdout, tree), stderr: normaliseCommands(result.stderr), written };
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function verify(test: Case, label: string, expected: Run[], actual: Run[]) {
  for (const [i, s] of test.steps.entries()) {
    const which = `${label}: ${test.name} ${s.args.join(" ") || "table"}`;
    assert.equal(actual[i].exit, s.exit, `${which}: exit`);
    assert.deepEqual(Object.keys(actual[i].written), s.writes ?? [], `${which}: written paths`);
    assert.deepEqual(actual[i], test.saved ? saved[test.saved] : expected[i], which);
  }
}

function parity() {
  for (const [i, test] of cases.entries()) {
    // Bad-range prints the root in a shell command. Replay it at the same path rather than masking that text.
    const forward = path.join(work, `forward-${i}`);
    const reference = run(test, forward, false, "Bun");
    verify(test, "Bun forward", reference, reference);
    verify(test, "Go forward", reference, run(test, forward, false, "Go"));
    const reverse = test.commits ? forward : path.join(work, `reverse-${i}`);
    verify(test, "Bun reverse", reference, run(test, reverse, true, "Bun"));
    verify(test, "Go reverse", reference, run(test, reverse, true, "Go"));
    console.log(`parity: ${test.name}`);
  }
  const cwd = path.join(work, "real");
  const env = sandbox(cwd, false, false);
  const root = path.resolve(repo);
  const args = ["--root", root, "--json"];
  const reference = launch(bun, args, cwd, env);
  const candidate = launch([go], args, cwd, env);
  assert.equal(candidate.status, reference.status, "checkout exit");
  assert.equal(normaliseCommands(candidate.stderr), reference.stderr, "checkout stderr");
  assert.deepEqual(envelope(candidate.stdout, root), envelope(reference.stdout, root), "checkout envelope");
  console.log(`parity: full checkout envelope (exit ${candidate.status}), with no Node or Bun on the command PATH`);

  // Prove the replay gate can fail, independently of the candidate being green.
  const refused = cases[1];
  const accepted = run(refused, path.join(work, "mutant-exit"), false, "Go", ["/bin/sh", "-c", "exit 0", "mutant"]);
  assert.throws(() => verify(refused, "mutant", [], accepted), /saved refused --check: exit/);
  const passing = cases[0];
  const wrote = run(passing, path.join(work, "mutant-write"), false, "Go", ["/bin/sh", "-c", ': > tree/unexpected; exec "$@"', "mutant", go]);
  assert.throws(() => verify(passing, "mutant", [], wrote), /saved passing --check: written paths/);
  console.log("negative controls: verifier rejects accepted regression and unexpected write");
}

function measure() {
  const cwd = path.join(work, "launch");
  const env = sandbox(cwd, false, false);
  for (const [name, text] of Object.entries(trees.passing)) put(path.join(cwd, "tree"), name, text);
  const commands = [bun, [go]];
  for (const [label, args] of [["startup (--help)", ["--help"]], ["passing fixture (--check)", ["--check", "--root", "tree"]]] as const) {
    const samples: number[][] = [[], []];
    for (let i = -2; i < 20; i++) {
      for (const runtime of i % 2 === 0 ? [0, 1] : [1, 0]) {
        const start = performance.now();
        const result = launch(commands[runtime], [...args], cwd, env, true);
        const elapsed = performance.now() - start;
        assert.equal(result.status, 0, label);
        if (i >= 0) samples[runtime].push(elapsed);
      }
    }
    for (const [i, name] of ["Bun 1.4.5", "Go 1.27.4"].entries()) {
      const ms = samples[i].sort((a, b) => a - b);
      const median = (ms[9] + ms[10]) / 2;
      console.log(`${label} | ${name} | n=${ms.length} | median ${median.toFixed(2)} ms | p90 ${ms[17].toFixed(2)} ms`);
    }
  }
}

try {
  if (mode === "parity") parity();
  else measure();
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
