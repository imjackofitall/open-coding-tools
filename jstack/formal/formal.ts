#!/usr/bin/env -S bun --no-install --no-env-file
// Prove the kitchen's laws: run Bend's proof check on every Bend file that states a law, and keep what it found.
//
//   bun --no-install --no-env-file formal.ts check [--json]   prove the laws, save results, exit 1 when any fails
//
// The results are {"<file>!<law>": "proved" | "failed"}, the file's path from the repo root. invariants.ts reads
// them for each `Proved: <file>!<law>` line. The repo is the folder two up from this file (a kitchen's root, from
// kitchen/formal/). README.md beside this file says how a law is written. Bun 1.4.5 runs it without a build.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const RESULTS = path.join(ROOT, ".scratch/formal/results.json");
const SELF = path.relative(ROOT, fileURLToPath(import.meta.url));
const INSTALL = "curl -fsSL https://bend-lang.com/install.sh | sh";
// A proof that has not finished in this long is stuck, not slow.
const LIMIT_MS = 120_000;
// As invariants.ts walks: build output, dependencies and archives hold no live law, nor hidden folders but .plans.
const SKIP = new Set(["node_modules", "build", "dist", "target", "vendor", "archive", "__pycache__", "coverage", "Pods", "DerivedData"]);
const LAW = /^law\s+([\w.]+)\s*:/gm;

type Result = "proved" | "failed";
type Err = { code: string; message: string; fix: string };
type Proof = { file: string; laws: string[]; result: Result; output: string };

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

function walk(dir = ""): string[] {
  const out: string[] = [];
  const entries = fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory() && !SKIP.has(e.name) && (!e.name.startsWith(".") || e.name === ".plans")) out.push(...walk(rel));
    else if (e.isFile() && rel.endsWith(".bend")) out.push(rel);
  }
  return out;
}

// $BEND, then bend on the PATH, then where Bend's installer puts it.
function findBend(): string | null {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const tries = process.env.BEND ? [process.env.BEND] : [...dirs.map((d) => path.join(d, "bend")), path.join(os.homedir(), ".bend/bin/bend")];
  return tries.find((f) => {
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

// Requirement: FORMAL-1 A law is proved only when its whole file checks
// `check` SHALL run Bend's proof check (`bend <file> --verdict`) on every Bend file in the repo that states a law.
// Every law in a file SHALL be proved only when Bend prints ALL PROOFS CHECK and exits 0; otherwise every law in
// it MUST be failed, since a law may lean on another in the file. The results SHALL hold this run's laws and no
// others, and the check MUST exit 1 naming each failed file and the command that shows why.
// Scenario: WHEN one file checks and another fails THEN the first file's laws are proved and every law of the
// second is failed.
// Scenario: WHEN a law is gone from its file THEN it is gone from the results.
// Relied on: FORMAL-1 a law is proved only when its whole file checks
function prove(bend: string, file: string, laws: string[]): Proof {
  const p = spawnSync(bend, [file, "--verdict"], { cwd: ROOT, encoding: "utf8", timeout: LIMIT_MS, maxBuffer: 16 * 1024 * 1024 });
  const output = `${p.stdout ?? ""}${p.stderr ?? ""}`.trim();
  const ok = p.status === 0 && /^ALL PROOFS CHECK$/m.test(p.stdout ?? "");
  const why = p.error ? (p.signal === "SIGTERM" ? `took over ${LIMIT_MS / 1000} s` : p.error.message) : output;
  return { file, laws, result: ok ? "proved" : "failed", output: ok ? output : why };
}

function check() {
  const verb = "formal check";
  const sources = [{ source: ROOT, readAt: now() }];
  const envelope = (code: number, data: unknown, errors: Err[]) => ({ verb, exit: code, ok: code === 0, data, errors, sources });
  // Requirement: FORMAL-2 Without Bend the check says how to install it and changes nothing
  // When no Bend is found ($BEND, the PATH, ~/.bend/bin), `check` MUST exit 2 with the install command as its
  // fix, and MUST leave the last results as they were.
  // Scenario: WHEN Bend is not installed THEN the check exits 2, names the install command and writes nothing.
  // Relied on: FORMAL-2 without bend the check says how to install it and writes nothing
  const bend = findBend();
  if (!bend) {
    return envelope(2, null, [{ code: "no-bend", message: "Bend is not installed, so no law can be proved. A human installs it once, then runs the check again.", fix: INSTALL }]);
  }
  const proofs = walk()
    .map((file) => ({ file, laws: [...fs.readFileSync(path.join(ROOT, file), "utf8").matchAll(LAW)].map((m) => m[1]) }))
    .filter((f) => f.laws.length)
    .map((f) => prove(bend, f.file, f.laws));
  sources.push({ source: bend, readAt: now() });
  const results: Record<string, Result> = {};
  for (const p of proofs) for (const law of p.laws) results[`${p.file}!${law}`] = p.result;
  fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
  const tmp = `${RESULTS}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(results, null, 1) + "\n");
  fs.renameSync(tmp, RESULTS);
  const errors = proofs.filter((p) => p.result === "failed").map((p) => ({
    code: "proof-failed",
    message: `${p.file} does not check, so its laws (${p.laws.join(", ")}) are failed: ${p.output.split("\n").slice(0, 8).join("\n")}`,
    fix: `${q(bend)} ${q(p.file)} --verdict`,
  }));
  const data = { results: path.relative(ROOT, RESULTS), files: proofs.map(({ file, laws, result }) => ({ file, laws, result })) };
  return envelope(errors.length ? 1 : 0, data, errors);
}

function main(): number {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  if (rest.length !== 1 || rest[0] !== "check") {
    process.stderr.write(`usage: bun --no-install --no-env-file ${SELF} check [--json]\n`);
    return 2;
  }
  const env = check();
  if (json) {
    process.stdout.write(JSON.stringify(env, null, 2) + "\n");
    return env.exit;
  }
  const data = env.data as { files: { file: string; laws: string[]; result: Result }[] } | null;
  for (const f of data?.files ?? []) console.log(`${f.result.padEnd(6)}  ${f.file}  (${f.laws.length} ${f.laws.length === 1 ? "law" : "laws"})`);
  if (data && !data.files.length) console.log("no Bend file states a law");
  for (const e of env.errors) process.stderr.write(`${e.code}: ${e.message}\n  fix: ${e.fix}\n`);
  return env.exit;
}

process.exitCode = main();
