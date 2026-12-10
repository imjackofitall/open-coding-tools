// Tests for formal.ts. Run: bun test jstack/formal/
// Each test builds a small kitchen under its own .scratch/test/formal-*/ with formal.ts copied into kitchen/formal/, as jstack
// sync puts it, and runs the real CLI there with a stand-in for Bend, so the tests need no Bend installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(path.join(HERE, "../../.scratch/test"), { recursive: true });
const TMP = fs.mkdtempSync(path.join(HERE, "../../.scratch/test/formal-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const RESULTS = ".scratch/formal/results.json";
// Bend's two verdicts: a file fails when it holds the word BROKEN. The tests empty the PATH, so grep is named whole.
const FAKE_BEND = '#!/bin/sh\nif /usr/bin/grep -q BROKEN "$1"; then echo "SOME PROOFS FAIL"; echo "Location: c"; exit 1; fi\necho "ALL PROOFS CHECK"\n';

type Envelope = { exit: number; ok: boolean; data: { files: { file: string; laws: string[]; result: string }[] } | null; errors: { code: string; message: string; fix: string }[] };

function kitchen(name: string, files: Record<string, string>): string {
  const k = path.join(TMP, name);
  fs.rmSync(k, { recursive: true, force: true });
  for (const [rel, text] of Object.entries({ "kitchen/formal/formal.ts": fs.readFileSync(path.join(HERE, "formal.ts"), "utf8"), ...files })) {
    fs.mkdirSync(path.dirname(path.join(k, rel)), { recursive: true });
    fs.writeFileSync(path.join(k, rel), text);
  }
  return k;
}

function check(k: string, env: Record<string, string | undefined>): Envelope {
  const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", path.join(k, "kitchen/formal/formal.ts"), "check", "--json"], { encoding: "utf8", env: { ...process.env, ...env } });
  const out = JSON.parse(p.stdout) as Envelope;
  assert.equal(out.exit, p.status, p.stderr);
  return out;
}

const results = (k: string) => JSON.parse(fs.readFileSync(path.join(k, RESULTS), "utf8"));

test("FORMAL-1 a law is proved only when its whole file checks", () => {
  const k = kitchen("verdicts", {
    "laws/good.bend": "import Base\n\nlaw a:\n  {1n == 1n : Nat}\n\ndef a:\n  {==}\n\nlaw b.c:\n  {2n == 2n : Nat}\n",
    ".plans/area/bad.bend": "import Base\n# BROKEN\nlaw c:\n  {1n == 2n : Nat}\n\nlaw d:\n  {1n == 1n : Nat}\n",
    "src/plain.bend": "import Base\n\ndef main() -> Nat:\n  1n\n",
    "node_modules/pkg/dep.bend": "law e:\n  {1n == 1n : Nat}\n",
    [RESULTS]: JSON.stringify({ "laws/good.bend!gone": "proved" }),
    "bend": FAKE_BEND,
  });
  fs.chmodSync(path.join(k, "bend"), 0o755);
  const env = check(k, { PATH: "", BEND: path.join(k, "bend") });
  assert.deepEqual(results(k), { ".plans/area/bad.bend!c": "failed", ".plans/area/bad.bend!d": "failed", "laws/good.bend!a": "proved", "laws/good.bend!b.c": "proved" });
  assert.deepEqual([env.exit, env.errors.map((e) => e.code)], [1, ["proof-failed"]]);
  assert.match(env.errors[0].message, /\.plans\/area\/bad\.bend does not check, so its laws \(c, d\) are failed/);
  assert.match(env.errors[0].fix, /bend \.plans\/area\/bad\.bend --verdict$/);
});

test("FORMAL-2 without bend the check says how to install it and writes nothing", () => {
  const was = JSON.stringify({ "laws/good.bend!a": "proved" });
  const k = kitchen("no-bend", { "laws/good.bend": "law a:\n  {1n == 1n : Nat}\n", [RESULTS]: was });
  const env = check(k, { PATH: "", HOME: k, BEND: undefined });
  assert.deepEqual([env.exit, env.data, env.errors.map((e) => e.code)], [2, null, ["no-bend"]]);
  assert.match(env.errors[0].fix, /bend-lang\.com\/install\.sh/);
  assert.equal(fs.readFileSync(path.join(k, RESULTS), "utf8"), was);
});
