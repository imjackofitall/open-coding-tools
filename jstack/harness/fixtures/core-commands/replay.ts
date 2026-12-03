import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixture = new URL("./", import.meta.url);
const repo = fileURLToPath(new URL("../../../../", fixture));
const input = JSON.parse(fs.readFileSync(new URL("kitchen.json", fixture), "utf8")) as {
  files: Record<string, string>; binary: Record<string, string>; executables: string[]; directories: string[];
  steps: { name: string; entry: string; args: string[]; stdin?: string; env?: Record<string, string>; json?: boolean }[];
};
type Run = { exit: number; stdout: unknown; stderr: string; written: Record<string, { mode: string; content: string } | null> };
const assets = [
  "jstack/cli", "jstack/executive-chef", "jstack/orders", "jstack/trail", "jstack/formal/formal.ts",
  "jstack/invariants/invariants.ts", "jstack/mascot/make.ts", "jstack/dashboard/app/kitchen.ts",
  "jstack/dashboard/app/results", "jstack/dashboard/core/config.ts", "jstack/dashboard/core/results.ts",
  "jstack/dashboard/core/cards",
];
const hash = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function replay(work: string, bin: string, reverse: boolean): Record<string, Run> {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(work, "kitchen-")));
  const home = path.join(cwd, "home");
  const env = {
    PATH: bin, HOME: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.test",
    TZ: reverse ? "Pacific/Auckland" : "UTC", LC_ALL: reverse ? "en_US.UTF-8" : "C",
    NODE_ENV: reverse ? "production" : "development", EDITOR: reverse ? "emacs" : "vi",
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", NODE_DISABLE_COMPILE_CACHE: "1",
  };
  fs.mkdirSync(home);
  execFileSync("git", ["init", "--quiet", "--template="], { cwd, env });
  for (const rel of assets) fs.cpSync(path.join(repo, rel), path.join(cwd, rel), {
    recursive: true, filter: (p) => !/\.test\.tsx?$/.test(p),
  });
  fs.copyFileSync(new URL("results-request.ts", fixture), path.join(cwd, "results-request.ts"));
  fs.symlinkSync(fs.realpathSync(path.join(repo, "node_modules")), path.join(cwd, "node_modules"), "dir");
  for (const rel of input.directories) fs.mkdirSync(path.join(cwd, rel), { recursive: true });
  const files = Object.entries({ ...input.files, ...input.binary });
  for (const [rel, content] of reverse ? files.reverse() : files) {
    const file = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rel in input.binary ? Buffer.from(content, "hex") : content, { mode: input.executables.includes(rel) ? 0o755 : 0o644 });
  }

  const normalize = (text: string) => text.replaceAll(cwd, "$KITCHEN")
    .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?=Z|\+00:00)/g, "@time")
    .replace(/\b\d{18}-shot\.png\b/g, "@image");
  function snapshot(dir = cwd, out: Record<string, { mode: string; content: string }> = {}) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) snapshot(file, out);
      else {
        const rel = normalize(path.relative(cwd, file));
        const mode = (fs.lstatSync(file).mode & 0o777).toString(8);
        const bytes = fs.readFileSync(file);
        out[rel] = { mode, content: /\.(?:png|svg|ans)$/.test(file) ? hash(bytes) : normalize(bytes.toString()) };
      }
    }
    return out;
  }

  let before = snapshot();
  const runs: Record<string, Run> = {};
  for (const step of input.steps) {
    const args = step.args.map(arg => arg === "/results/@image"
      ? `/results/${JSON.parse(fs.readFileSync(path.join(cwd, ".scratch/results/results.jsonl"), "utf8")).image}` : arg);
    const entry = path.join(cwd, step.entry);
    const result = step.entry === "results-request.ts"
      ? spawnSync("bun", ["--no-install", "--no-env-file", entry, ...args], { cwd, env, input: step.stdin, encoding: "utf8", timeout: 10_000 })
      : spawnSync(entry, args, { cwd, env: { ...env, ...step.env }, input: step.stdin, encoding: "utf8", timeout: 10_000 });
    if (result.error) throw result.error;
    assert.ok(result.status !== null, `${step.name}: ${result.stderr || result.signal}`);
    if (step.json) assert.ok(result.stdout, `${step.name}: expected JSON, got exit ${result.status}: ${result.stderr}`);
    const stdout = normalize(result.stdout);
    const after = snapshot();
    const written = Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
      .filter(file => before[file]?.mode !== after[file]?.mode || before[file]?.content !== after[file]?.content)
      .map(file => [file, after[file] ?? null]));
    runs[step.name] = { exit: result.status, stdout: step.json ? JSON.parse(stdout) : stdout, stderr: normalize(result.stderr), written };
    before = after;
  }
  return runs;
}

assert.equal(process.versions.bun, "1.4.5", "run with the pinned Bun");
const args = process.argv.slice(2);
const capture = args.length === 1 && args[0] === "--capture";
assert.ok(capture || !args.length, "usage: bun replay.ts [--capture]");
const expected: Record<string, Run> | undefined = capture ? undefined : JSON.parse(fs.readFileSync(new URL("expected.json", fixture), "utf8"));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "core-commands-"));
try {
  const bin = path.join(work, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(fs.realpathSync(process.execPath), path.join(bin, "bun"));
  const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  fs.symlinkSync(fs.realpathSync(git), path.join(bin, "git"));
  const forward = replay(work, bin, false);
  const reverse = replay(work, bin, true);
  assert.deepEqual(Object.keys(reverse), Object.keys(forward));
  if (expected) assert.deepEqual(Object.keys(forward), Object.keys(expected));
  for (const [name, run] of Object.entries(forward)) {
    assert.deepEqual(reverse[name], run, `${name} (reverse)`);
    if (expected) assert.deepEqual(run, expected[name], name);
  }
  if (capture) console.log(JSON.stringify(forward, null, 2));
  else console.log(`Matched ${input.steps.length} command outcomes twice with no Node or npm on PATH.`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
