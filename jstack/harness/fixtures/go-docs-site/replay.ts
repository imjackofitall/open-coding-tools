import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const [work, go] = process.argv.slice(2);
const root = resolve(import.meta.dirname, "../../../..");
const docs = join(work, "docs");
const site = join(docs, "_site");
const cases = join(work, "cases");
const valid = join(cases, "valid");
const bin = join(work, "bin");
const bun = process.execPath;
const env = { ...process.env, PATH: bin };
const checkEnv = { ...env, PATH: "" };
const referenceScript = join(root, "jstack/harness/fixtures/docs-build/reference.mjs");
const exclude = ["node_modules", "_site", "_site-e2e", "test-results", "playwright-report"];
cpSync(join(root, "docs"), docs, { recursive: true, filter: (file) => !exclude.includes(basename(file)) });
cpSync(join(root, "jstack/mascot/svg"), join(work, "jstack/mascot/svg"), { recursive: true });
symlinkSync(join(root, "node_modules"), join(work, "node_modules"));
mkdirSync(bin);
symlinkSync(bun, join(bin, "bun"));
symlinkSync("/bin/rm", join(bin, "rm"));

function run([cmd, ...args]: readonly string[], launchEnv = env) {
  const start = performance.now();
  const { status, stdout, stderr, error } = spawnSync(cmd, args, {
    cwd: docs, env: launchEnv, encoding: "utf8", timeout: 30_000,
  });
  const ms = performance.now() - start;
  if (error) throw error;
  return { result: { status, stdout, stderr }, ms };
}

const page = "jstack/work-items/index.html";
const expected = {
  valid: "",
  "broken-link": `${page}: broken a href="/__docs-build-missing__/"\n`,
  "missing-drawing": `${page}: a diagram figure has no SVG\n${page}: a diagram has no accTitle\n`,
};
let clean = "";
for (const [name, stderr] of Object.entries(expected)) {
  const dir = join(cases, name);
  const { result: reference } = run([bun, referenceScript, dir], checkEnv);
  const { result: candidate } = run([go, "check-site", dir], checkEnv);
  assert.deepEqual(candidate, reference, name);
  if (name === "valid") {
    assert.match(candidate.stdout, /^ok: [1-9]\d* pages, [1-9]\d* diagrams, every link resolves, nothing loads from another origin\n$/);
    clean = candidate.stdout;
  }
  assert.deepEqual(candidate, { status: stderr ? 1 : 0, stdout: stderr ? "" : clean, stderr }, name);
  console.log(`parity: ${name} exit ${candidate.status}\n${(candidate.stdout || candidate.stderr).trimEnd()}`);
}

function compareSite() {
  assert.deepEqual(run(["/usr/bin/diff", "-qr", valid, site]).result, { status: 0, stdout: "", stderr: "" });
}

mkdirSync(site);
writeFileSync(join(site, "stale-build-file"), "must be removed by a clean build\n");
const installed = join(work, ".scratch/native");
mkdirSync(installed, { recursive: true });
symlinkSync(go, join(installed, "docs-site"));
const { result: full } = run([bun, "run", "--no-env-file", "check"]);
assert.equal(full.status, 0, full.stdout + full.stderr);
assert.ok(full.stdout.endsWith(clean), full.stdout);
assert.deepEqual(run([go, "check-site"], checkEnv).result, { status: 0, stdout: clean, stderr: "" });
compareSite();
console.log("parity: Go check removed stale output and rebuilt the entire Bun site byte for byte");

function measure(label: string, commands: [string[], string[]], launchEnv = env, check = false) {
  const samples: number[][] = [[], []];
  for (let i = 0; i < 8; i++) {
    for (const side of [i % 2, 1 - i % 2]) {
      const { result, ms } = run(commands[side], launchEnv);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      if (check) assert.deepEqual(result, { status: 0, stdout: clean, stderr: "" });
      else compareSite();
      if (i) samples[side].push(ms);
    }
  }
  for (const [side, times] of samples.entries()) {
    const median = times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)];
    console.log(`${label} ${side === 0 ? "Bun" : "Go"}: median ${median.toFixed(2)} ms; samples ${times.map((ms) => ms.toFixed(2)).join(", ")}`);
  }
}

measure("generated-site check", [[bun, referenceScript, valid], [go, "check-site", valid]], checkEnv, true);
measure("clean site build", [[bun, "run", "build"], [go, "build"]]);
