import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [tmp, native] = process.argv.slice(2);
assert.ok(tmp && native, "usage: replay.ts TMP_DIR NATIVE_BIN_DIR");
const work = fs.realpathSync(tmp!);
const source = fileURLToPath(new URL("../../../", import.meta.url));
const candidate = path.join(work, "candidate", "jstack");
const reference = path.join(fs.realpathSync(process.env.JSTACK_BUN_BASELINE!), "jstack");
const installed = path.join(path.dirname(candidate), ".scratch/jstack-bin");
const referenceHooks = path.join(reference, "git-hooks");
const candidateHooks = path.join(candidate, "git-hooks");
const hookDirs = [referenceHooks, candidateHooks];
const frozen = "harness/fixtures/git-hooks";
const bin = path.join(work, "bin");
const nativeBin = path.join(work, "native-bin");
const repo = path.join(work, "timed repo");
const bun = fs.realpathSync(process.execPath);
const env = {
  HOME: work, TMPDIR: work, PATH: bin, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
  NODE_ENV: "test",
} as const;
const bunFlags = ["run", "--config=/dev/null", "--no-install", "--no-env-file"];
type Observation = { exit: number; stdout: string; stderr: string };
function run(command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; input?: string; timeout?: number } = {}): Observation {
  const r = spawnSync(command, args, { cwd: repo, env, timeout: 10_000, encoding: "utf8", ...options });
  if (r.error) throw new Error(`${command} ${args.join(" ")}: ${r.error.message}\n${r.stdout}${r.stderr}`, { cause: r.error });
  if (r.status === null) assert.fail(`${command}: ${r.signal}`);
  return { exit: r.status, stdout: r.stdout, stderr: r.stderr };
}
function git(...args: string[]) {
  const r = run("git", args);
  assert.equal(r.exit, 0, r.stderr);
  return r.stdout.trim();
}
function put(rel: string, text: string) { fs.writeFileSync(path.join(repo, rel), text); }
function copy(src: string, dst: string) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
function show(r: Observation) { return r.stdout + r.stderr; }

for (const dir of [repo, bin, nativeBin]) fs.mkdirSync(dir);
for (const tool of ["git", "bash", "basename", "dirname", "cat"]) {
  const found = spawnSync("which", [tool], { encoding: "utf8" });
  assert.equal(found.status, 0, `missing fixture tool: ${tool}`);
  for (const dir of [bin, nativeBin]) fs.symlinkSync(found.stdout.trim(), path.join(dir, tool));
}
fs.symlinkSync(bun, path.join(bin, "bun"));
fs.cpSync(path.join(source, "git-hooks"), candidateHooks, { recursive: true });
fs.mkdirSync(installed, { recursive: true });
for (const name of ["git-gate", "invariants", "jstack"]) copy(path.join(native, name), path.join(installed, name));
fs.cpSync(path.join(source, "invariants"), path.join(candidate, "invariants"), { recursive: true });
fs.cpSync(path.join(source, "hooks"), path.join(candidate, "hooks"), { recursive: true });
for (const name of ["cli", "executive-chef", "orders", "trail", "formal"]) fs.symlinkSync(path.join(reference, name), path.join(candidate, name));
// The two runtimes use the same installed board library and dependencies.
const dependencies = path.join(source, "dashboard/node_modules");
const referenceDependencies = path.join(reference, "dashboard/node_modules");
if (fs.existsSync(dependencies) && !fs.existsSync(referenceDependencies)) fs.symlinkSync(dependencies, referenceDependencies);
fs.symlinkSync(path.join(source, "dashboard"), path.join(candidate, "dashboard"));
copy(path.join(reference, frozen, "replay.ts"), path.join(candidate, frozen, "replay.ts"));
const frozenExpected = fs.readFileSync(path.join(reference, frozen, "expected.json"), "utf8")
  .replace("`node <jstack>/invariants/invariants.ts`", '\\"<jstack>/invariants/invariants\\"');
fs.writeFileSync(path.join(candidate, frozen, "expected.json"), frozenExpected);

for (const [i, top] of [reference, candidate].entries()) {
  const label = ["Bun", "Go"][i];
  const r = run(bun, [...bunFlags, path.join(top, frozen, "replay.ts")], { timeout: 30_000 });
  assert.equal(r.exit, 0, `${label} frozen hook replay:\n${show(r)}`);
  console.log(`${label}: ${r.stdout.trim()}`);
}

for (const [i, top] of [reference, candidate].entries()) {
  const label = ["Bun", "Go"][i];
  const tests = path.join(top, "git-hooks", "gate.test.ts");
  const policy = "GATE-8 (a card edited by hand|a move to ready without the owner key|the human's move with the owner key)|CARD-5 an executive chef's merge|GATE-11 a push from a station|GATE-12 |STATION-GATE-";
  const tested = run(bun, ["test", "--timeout", "20000", "--test-name-pattern", policy, tests], { timeout: 60_000 });
  assert.equal(tested.exit, 0, `${label} policy tests:\n${show(tested)}`);
  const passed = show(tested).match(/^\s*(\d+) pass$/m);
  assert.equal(passed?.[1], "14", `${label} policy tests were not all selected:\n${show(tested)}`);
  console.log(`${label}: ${passed[1]} policy tests passed`);
}

git("init", "-q", "-b", "main", "--object-format=sha1", "--template=");
for (const [key, value] of Object.entries({ "user.name": "Test", "user.email": "test@example.com", "maintenance.auto": "false", "gc.auto": "0" })) git("config", key, value);
put("example.ts", "export const safeValue = 1;\n");
git("add", "example.ts");
git("commit", "-qm", "base");
put("example.ts", "export const safeValue = 2;\n");
git("add", "example.ts");

const hook = (dir: string, ...args: string[]) => ["-c", `core.hooksPath=${dir}`, "hook", "run", ...args];
const direct = (dir: string) => dir === candidateHooks ? path.join(installed, "git-gate") : path.join(dir, "gate.ts");
const nativeEnv = { ...env, PATH: nativeBin, JSTACK_GATE_DIR: candidate };
const clean = (r: Observation) => ({ ...r, stderr: r.stderr
  .replaceAll(candidate, "<jstack>").replaceAll(reference, "<jstack>").replaceAll(work, "<work>")
  .replace('"<jstack>/invariants/invariants"', "`node <jstack>/invariants/invariants.ts`")
  .replace(/^usage: git-gate /, "usage: ./gate.ts ") });
function parity(name: string, want: number, launch: (dir: string, childEnv: NodeJS.ProcessEnv) => Observation) {
  const expected = clean(launch(referenceHooks, env));
  assert.equal(expected.exit, want, `${name}: Bun: ${show(expected)}`);
  const actual = clean(launch(candidateHooks, nativeEnv));
  assert.deepEqual(actual, expected, name);
  console.log(`parity: ${name} (Go without Bun on PATH)`);
}

const index = path.join(work, "alternate index");
const alternate = { ...env, GIT_INDEX_FILE: index };
assert.equal(run("git", ["read-tree", "HEAD"], { env: alternate }).exit, 0);
put("example.ts", "// Requirement: ALT-1 The alternate index is checked\n// Relied on: ALT-1 a missing test\n");
assert.equal(run("git", ["add", "example.ts"], { env: alternate }).exit, 0);
parity("alternate index refused while the default index passes", 1, (dir, childEnv) =>
  run("git", hook(dir, "pre-commit"), { env: { ...childEnv, GIT_INDEX_FILE: index } }));
parity("default index still passes", 0, (dir, childEnv) => run("git", hook(dir, "pre-commit"), { env: childEnv }));

const message = "message file";
for (const [name, text, exit] of [
  ["known requirement", "# comment\nfix(gate): restores GATE-8\n", 0],
  ["unknown requirement, known ID only in comment", "fix: restores UNKNOWN-999\n# GATE-8\n", 1],
] as const) {
  put(message, text);
  parity(name, exit, (dir, childEnv) => run("git", hook(dir, "commit-msg", "--", message), { env: childEnv }));
}
put("example.ts", "// Requirement: NEW-1 A fix may declare its requirement\n");
git("add", "example.ts");
put(message, "fix: declare the missing requirement\n");
parity("new staged requirement", 0, (dir, childEnv) => run("git", hook(dir, "commit-msg", "--", message), { env: childEnv }));

put("kitchen.config", '[paths]\nprivate = ["private.txt",\n');
parity("malformed kitchen policy", 1, (dir, childEnv) => run(direct(dir), ["pre-push", "origin"], { env: childEnv, input: "" }));
put("kitchen.config", '\uFEFF[paths]\nprivate = ["private.txt"]\n');
parity("policy with an unsupported byte-order mark", 1, (dir, childEnv) => run(direct(dir), ["pre-push", "origin"], { env: childEnv, input: "" }));
fs.unlinkSync(path.join(repo, "kitchen.config"));
parity("missing verb argument", 2, (dir, childEnv) => run(direct(dir), ["commit-msg"], { env: childEnv }));
const bad = run(direct(candidateHooks), ["pre-push", "origin"], { env: nativeEnv, input: "incomplete ref line\n" });
assert.equal(bad.exit, 1);
assert.match(bad.stderr, /invalid ref update/);
console.log("negative: Go refuses an incomplete ref update");

put("example.ts", "export const safeValue = 2;\n");
git("add", "example.ts");
const checker = path.join(installed, "invariants");
fs.renameSync(checker, `${checker}.hidden`);
try {
  const missing = run("git", hook(candidateHooks, "pre-commit"), { env: { ...env, PATH: nativeBin } });
  assert.equal(missing.exit, 1);
  assert.match(missing.stderr, /invariants check fails on what this commit stages/);
  console.log("negative: Go refuses when the native Invariants checker is missing");
} finally {
  fs.renameSync(`${checker}.hidden`, checker);
}

const warmups = 3, samples = 20;
const launches: [string, number, (dir: string) => [string, string[]]][] = [
  ["gate launch (usage path)", 2, dir => [direct(dir), ["commit-msg"]]],
  ["Git hook run (passing staged tree)", 0, dir => ["git", hook(dir, "pre-commit")]],
];
for (const [name, expected, launch] of launches) {
  const ms: number[][] = [[], []];
  const commands = hookDirs.map(launch);
  for (let i = 0; i < warmups + samples; i++) {
    const output = [];
    for (const at of [i % 2, 1 - i % 2]) {
      const [command, args] = commands[at]!;
      const before = performance.now();
      const result = run(command, args);
      const elapsed = performance.now() - before;
      assert.equal(result.exit, expected, show(result));
      output.push(clean(result));
      if (i >= warmups) ms[at]!.push(elapsed);
    }
    assert.deepEqual(output[0], output[1], name);
  }
  const runs = ms.map((values, i) => {
    const sorted = values.slice().sort((a, b) => a - b);
    return { runtime: ["Bun", "Go"][i], command: commands[i], medianMs: (sorted[9]! + sorted[10]!) / 2, p90Ms: sorted[17], ms: values };
  });
  console.log(JSON.stringify({ name, git: git("--version"), bun: process.versions.bun, warmups, samples, runs }));
}
