#!/usr/bin/env node
// Invariants, not bandaids: every requirement says how it is held, and a fix names the one it restores.
//
//   node invariants.ts                  the table: each requirement, its status and where it lives
//   node invariants.ts --check          the failures only
//   node invariants.ts --json [ID]      the CLI envelope (cli/CONTRACT.md) of every requirement, or of the one ID names
//   node invariants.ts --commits A..B   also refuse a fix commit in A..B that names no requirement and adds none
//   node invariants.ts --sources        also list each source check's count per file
//   node invariants.ts --tighten        lower the source baseline to today's counts; it never rises
//   node invariants.ts --root DIR ...   judge DIR, a copy of this repo, in place of the repo (the git gate's copy of
//                                       what a commit stages); DIR holds its own baseline and proof results
//
// Every mode but --tighten exits 1 when anything fails. The repo is the folder two up from this file (a
// kitchen's root, from kitchen/invariants/). README.md beside this file says how a requirement is written.
// Plain Node 24 or later: no dependencies, no build.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = path.resolve(HERE, "../..");
const OPTS = parse(process.argv.slice(2));
const ROOT = typeof OPTS === "object" && OPTS.root ? path.resolve(OPTS.root) : HOME;
const BASELINE = path.join(ROOT, path.relative(HOME, path.join(HERE, "..", "invariants-baseline.json")));
// What the last proof run found, as {"<file>!<law>": "proved" | "failed"}. Machine-local, so in scratch.
const RESULTS = path.join(ROOT, ".scratch/formal/results.json");
const SELF = path.relative(HOME, fileURLToPath(import.meta.url));
const OWN = path.relative(HOME, HERE) + "/";
const FILE_CAP = 1024 * 1024;
// Build output, dependencies and archives hold no live requirement. Hidden folders are tooling and scratch,
// except .plans, where a kitchen keeps its plans.
const SKIP = new Set(["node_modules", "build", "dist", "target", "vendor", "archive", "__pycache__", "coverage", "Pods", "DerivedData"]);
const REQ_EXT = /\.(py|sh|bash|zsh|js|mjs|cjs|ts|tsx|jsx|swift|go|rs|rb|java|kt|c|h|cc|cpp|m|mm|bend|toml|ya?ml|md)$/;

type Status = "ok" | "missing" | "unmarked" | "planned" | "stated";
const STATUSES: Status[] = ["ok", "missing", "unmarked", "planned", "stated"];
type Test = { name: string; file: string; line: number; aliases: string[] };
type Law = { file: string; law: string };
type Req = { id: string; name: string; file: string; line: number; relied: string[]; proved: Law[]; planned: boolean; stated: boolean; body: string };
type Err = { code: string; message: string; fix: string };
type Check = { why: string; pattern: string; files: string[] };
type Baseline = { checks?: Record<string, Check | null>; sources?: Record<string, Record<string, number>> };

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
const open = (file: string, line = 1) => `"\${EDITOR:-vi}" +${line} ${q(file)}`;
const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;
const err = (code: string, message: string, fix: string): Err => ({ code, message, fix });

function walk(): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    const entries = fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && !SKIP.has(e.name) && (!e.name.startsWith(".") || e.name === ".plans")) visit(rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  visit("");
  return out;
}

const texts = new Map<string, string>();
function read(rel: string): string {
  let text = texts.get(rel);
  if (text === undefined) {
    try {
      const p = path.join(ROOT, rel);
      text = fs.statSync(p).size > FILE_CAP ? "" : fs.readFileSync(p, "utf8");
    } catch {
      text = "";
    }
    texts.set(rel, text);
  }
  return text;
}

function isTest(rel: string): boolean {
  const parts = rel.split("/");
  const name = parts.pop() ?? "";
  return /^test_.*\.py$/.test(name) || /_test\.(py|go)$/.test(name) || /\.(test|spec)\./.test(name)
    || parts.some((p) => p === "test" || p === "tests" || p === "__tests__" || p.endsWith("Tests"));
}

const PY_TEST = /^[ \t]*(?:async[ \t]+)?def[ \t]+(test\w*)[ \t]*\(/gm;
const NODE_TEST = /\b(?:test|it)(?:\.\w+)?\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
const GO_TEST = /^func\s+(Test\w+)\s*\(/gm;
const RUST_TEST = /#\[(?:tokio::)?test\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g;
const SWIFT_TEST = /@Test\b(?:\s*\(\s*"((?:\\.|[^"\\])*)")?/;
const SWIFT_FUNC = /\bfunc\s+(\w+)/;
const XCTEST = /\bfunc\s+(test\w*)\s*\(/;

/** Every test: Python, node:test or Vitest, Swift, Go and Rust tests by name; a `*.test.sh` file is one test, named by its file. */
function tests(files: string[]): Test[] {
  const out: Test[] = [];
  const each = (rel: string, text: string, re: RegExp, group: number) => {
    for (const m of text.matchAll(re)) out.push({ name: m[group], file: rel, line: lineAt(text, m.index), aliases: [] });
  };
  for (const rel of files) {
    const test = isTest(rel);
    if (rel.endsWith(".rs")) each(rel, read(rel), RUST_TEST, 1);
    if (!test) continue;
    if (rel.endsWith(".py")) each(rel, read(rel), PY_TEST, 1);
    else if (rel.endsWith("_test.go")) each(rel, read(rel), GO_TEST, 1);
    else if (/\.[cm]?[jt]sx?$/.test(rel)) each(rel, read(rel), NODE_TEST, 2);
    else if (rel.endsWith(".test.sh")) out.push({ name: path.basename(rel), file: rel, line: 1, aliases: [rel] });
    else if (rel.endsWith(".swift")) {
      const lines = read(rel).split("\n");
      lines.forEach((line, i) => {
        if (line.trimStart().startsWith("//")) return;
        const t = SWIFT_TEST.exec(line);
        const x = t ? null : XCTEST.exec(line);
        if (x) out.push({ name: x[1], file: rel, line: i + 1, aliases: [] });
        if (!t) return;
        const fn = lines.slice(i, i + 8).map((l) => SWIFT_FUNC.exec(l)?.[1]).find(Boolean) ?? "";
        out.push({ name: `${t[1] ?? ""} ${fn}`.trim(), file: rel, line: i + 1, aliases: [t[1], fn].filter((a): a is string => !!a) });
      });
    }
  }
  return out;
}

const REQ = /^Requirement:\s+([A-Z][A-Z0-9]*-\d+)\b\s*(.*)$/;
const MARK = /^\s*(?:#+|\/\/+|\/?\*+|--|\\\*|\(\*)\s?/;
const HEADING = /^#{1,6}\s/;
const FLAG = /^(Planned|Stated)\s*($|[:.(])/;

/** A line's text without its comment marks, list bullet or closing `* /`, and whether it was a comment. */
function strip(line: string, md: boolean): [string, boolean] {
  const m = md ? /^\s*[#>]*\s*/.exec(line) : MARK.exec(line);
  const text = (m ? line.slice(m[0].length) : line).replace(/\s*\*\/\s*$/, "").trim().replace(/^[-*]\s+/, "");
  return [text, md || !!m];
}

/** Every requirement block in a file. A block runs from its `Requirement:` line to the next one, or: in Markdown
 *  to the next heading or fence; in a comment to the first line that is not one; in a Python docstring to a blank line. */
function declarations(rel: string, text: string): Req[] {
  const md = rel.endsWith(".md");
  const lines = text.split("\n");
  const out: Req[] = [];
  let fence = false;
  lines.forEach((line, i) => {
    if (md && line.trimStart().startsWith("```")) fence = !fence;
    const [first, comment] = strip(line, md);
    const m = fence ? null : REQ.exec(first);
    if (!m || (!comment && !rel.endsWith(".py"))) return;
    const req: Req = { id: m[1], name: m[2].trim(), file: rel, line: i + 1, relied: [], proved: [], planned: false, stated: false, body: first };
    for (const next of lines.slice(i + 1)) {
      const [b, isComment] = strip(next, md);
      if (REQ.test(b)) break;
      if (md && (HEADING.test(next) || next.trimStart().startsWith("```"))) break;
      if (!md && comment && !isComment) break;
      if (!md && !comment && (!next.trim() || /"""|'''/.test(next))) break;
      req.body += "\n" + b;
      const flag = FLAG.exec(b);
      if (b.startsWith("Relied on:")) {
        const v = b.slice(10).replaceAll("`", "").trim();
        if (v) req.relied.push(v);
      } else if (b.startsWith("Proved:")) {
        const v = b.slice(7).replaceAll("`", "").trim();
        const bang = v.lastIndexOf("!");
        req.proved.push(bang < 0 ? { file: v, law: "" } : { file: v.slice(0, bang).trim(), law: v.slice(bang + 1).trim() });
      } else if (flag) req[flag[1] === "Planned" ? "planned" : "stated"] = true;
    }
    req.body = req.body.trim();
    out.push(req);
  });
  return out;
}

/** {id: requirement} over every source, and an error for each ID that names two requirements. */
function requirements(files: string[]): [Map<string, Req>, Err[]] {
  const found = new Map<string, Req>();
  const errors: Err[] = [];
  for (const rel of files) {
    if (!REQ_EXT.test(rel) || isTest(rel)) continue;
    const text = read(rel);
    if (!text.includes("Requirement:")) continue;
    for (const r of declarations(rel, text)) {
      const old = found.get(r.id);
      if (!old) found.set(r.id, r);
      // A plan and its code may state one requirement twice: one block, its links merged.
      else if (old.name.toLowerCase() === r.name.toLowerCase()) {
        old.relied.push(...r.relied);
        old.proved.push(...r.proved);
        old.planned ||= r.planned;
        old.stated ||= r.stated;
      } else {
        errors.push(err("clash", `${r.id} names two requirements: "${old.name}" (${old.file}:${old.line}) and "${r.name}" (${r.file}:${r.line}). Give the newer one the next free ID.`, open(r.file, r.line)));
      }
    }
  }
  return [found, errors];
}

// Requirement: REQ-2 A test counts for a requirement only by its exact ID
// A test SHALL count for CARD-3 when its name holds `CARD-3` or `CARD_3`, upper case, with no letter or digit
// before it and no digit after. It MUST NOT count for `CARD-30`, `XCARD-3`, `card_3` or `CARD3`.
// Scenario: WHEN tests name CARD-30, XCARD_3, card_3 and CARD3 THEN none counts for CARD-3.
// Scenario: WHEN a test is named test_CARD_3_holds THEN it counts for CARD-3.
// Relied on: REQ-2 a test counts only for its exact ID
const TOKEN = /(?<![A-Za-z0-9])([A-Z][A-Z0-9]*)[-_](\d+)(?!\d)/g;

function byId(found: Test[]): Map<string, Test[]> {
  const out = new Map<string, Test[]>();
  for (const t of found) {
    const ids = new Set([t.name, ...t.aliases].flatMap((n) => [...n.matchAll(TOKEN)].map((m) => `${m[1]}-${m[2]}`)));
    for (const id of ids) out.set(id, [...(out.get(id) ?? []), t]);
  }
  return out;
}

// Requirement: REQ-1 Every requirement block takes the status its links and tests give
// A block whose every `Relied on` names a test that exists SHALL be ok. One that names a test that does not
// exist MUST be missing (planned, if it says `Planned`). One with no `Relied on` that a test is named after
// MUST be unmarked. Otherwise `Planned` is planned, `Stated` is stated, and a block that says none MUST be
// missing: every block says how it is held. Missing and unmarked fail the check, naming the block and the fix.
// One ID under two names MUST fail too.
// Scenario: WHEN a block names a test that exists THEN it is ok.
// Scenario: WHEN a block names no test and says neither Planned nor Stated THEN the check names it as missing.
// Scenario: WHEN a test is named after a block with no Relied on line THEN the check names the test and the block.
// Relied on: REQ-1 each block takes the status its links and tests give
function status(r: Req, names: Map<string, Test>, hits: Test[], copied: Set<string>): { status: Status; linked: Test[]; errors: Err[] } {
  const where = `${r.file}:${r.line}`;
  const resolve = (v: string) => names.get(v) ?? (v.startsWith(r.id + " ") ? names.get(v.slice(r.id.length + 1).trim()) : undefined);
  const linked = r.relied.map(resolve).filter((t): t is Test => !!t);
  const absent = copied.has(r.file) ? [] : r.relied.filter((v) => !resolve(v));
  if (r.relied.length && !absent.length) return { status: "ok", linked, errors: [] };
  if (absent.length) {
    if (r.planned) return { status: "planned", linked, errors: [] };
    return { status: "missing", linked, errors: absent.map((v) => err("missing", `${r.id} (${where}) is relied on by "${v}", which is no test. Write the test, fix the name, or mark the block Planned.`, open(r.file, r.line))) };
  }
  if (hits.length) {
    return { status: "unmarked", linked, errors: hits.map((t) => err("unmarked", `${t.name} (${t.file}:${t.line}) is named after ${r.id}, but ${r.id} (${where}) has no "Relied on" line. Add "Relied on: ${r.id} ${t.name}" to its block.`, open(r.file, r.line))) };
  }
  if (r.planned) return { status: "planned", linked, errors: [] };
  if (r.stated) return { status: "stated", linked, errors: [] };
  return { status: "missing", linked, errors: [err("missing", `${r.id} (${where}) names no test. Add "Relied on: ${r.id} <test name>", or "Planned" (its test comes later), or "Stated" (no test can fail it).`, open(r.file, r.line))] };
}

// Requirement: REQ-7 A requirement jstack copied into a kitchen is held by jstack's own tests
// In a kitchen, a block in a file that kitchen/jstack.lock lists SHALL count every test it relies on as held, and that
// file SHALL count toward no source check: jstack's own tests and baseline hold it upstream, and sync copies only what
// a kitchen runs, not the display's tests. A block in the kitchen's own files MUST still name tests that exist. In
// jstack itself, which has no kitchen/jstack.lock, nothing changes.
// Scenario: WHEN a copied file's block relies on a test the kitchen does not have THEN it is ok.
// Scenario: WHEN the kitchen's own file relies on a test it does not have THEN it is missing.
// Relied on: REQ-7 a block jstack copied is held by jstack's tests
function copiedFiles(): Set<string> {
  const lock = path.join(ROOT, "kitchen", "jstack.lock");
  if (!fs.existsSync(lock)) return new Set();
  // jstack sync writes this file; `check` refuses one edited in place.
  const written: { files?: Record<string, string> } = JSON.parse(fs.readFileSync(lock, "utf8"));
  const files = Object.keys(written.files ?? {});
  // As jstack sync places them: the display's parts under dashboard/, the rest under kitchen/.
  return new Set(files.map((f) => (f.startsWith("dashboard/") ? f : `kitchen/${f}`)));
}

// Requirement: REQ-6 A proved law exists in its file and shows what the last proof run found
// Each `Proved: <file>!<law>` SHALL name a Bend file in the repo (its path from the repo root, or a path only one
// file ends with) that holds the law by name, or the check MUST fail naming the block. Its result SHALL be what the
// last proof run found (proved or failed) for that file's path from the repo root, else unknown, and a law that
// failed MUST fail the check.
// Scenario: WHEN a block names a law its file does not hold THEN the check names the block and the file.
// Scenario: WHEN the last run failed the law THEN the result is failed and the check fails.
// Scenario: WHEN a block names the file by a path only it ends with THEN the result is the one under its full path.
// Relied on: REQ-6 a proved law must exist and its last result shows
function proofs(r: Req, files: string[], results: Record<string, unknown>) {
  const errors: Err[] = [];
  const out = r.proved.map(({ file, law }) => {
    const key = `${file}!${law}`;
    const ends = files.filter((f) => f.endsWith("/" + file));
    const found = files.includes(file) ? file : ends.length === 1 ? ends[0] : "";
    const last = found ? results[`${found}!${law}`] : undefined;
    const result = last === "proved" || last === "failed" ? last : "unknown";
    const say = (code: string, why: string, fix: string) => errors.push(err(code, `${r.id} (${r.file}:${r.line}) is proved by ${key}, ${why}`, fix));
    if (!found) say("no-proof", ends.length ? `but ${ends.length} files end with ${file}: give its path from the repo root.` : `but no ${file} is in the repo.`, open(r.file, r.line));
    else if (!law || !new RegExp(`(?<![\\w.])${law.replace(/\W/g, "\\$&")}(?![\\w.])`).test(read(found))) {
      say("no-proof", `but ${found} holds no ${law || "law"}.`, open(found));
    } else if (result === "failed") {
      say("proof-failed", "and the last proof run failed it. Fix the code or the law, then prove it again.", open(found));
    }
    return { file, law, result };
  });
  return { proved: out, errors };
}

// Requirement: REQ-4 A source check's count per file may only fall
// Each source check SHALL count its pattern in every file its globs match, and the check MUST fail a file whose
// count is over its baseline. `--tighten` SHALL lower each count to today's and never raise one; it seeds a check
// with no baseline yet from today's counts. A kitchen adds or drops checks under `checks` in the baseline file.
// Scenario: WHEN a file gains a match over its baseline THEN the check names the file, the counts and why.
// Scenario: WHEN a file's count rose and the baseline is tightened THEN the baseline stays where it was.
// Relied on: REQ-4 a source count may only fall
const TEST_GLOBS = ["test_*.py", "*/test_*.py", "*_test.py", "*_test.go", "*.test.*", "*.spec.*", "test/*", "*/test/*", "tests/*", "*/tests/*", "*/__tests__/*", "*Tests/*"];
const CODE_GLOBS = ["*.py", "*.js", "*.mjs", "*.cjs", "*.ts", "*.tsx", "*.jsx", "*.swift", "*.go", "*.rs", "*.sh"];
const DEFAULT_CHECKS: Record<string, Check> = {
  "skipped-test": {
    why: "A skipped or focused test passes having checked nothing. Fix it or delete it, and name the requirement it held.",
    pattern: "\\b(?:it|test|describe)\\.(?:skip|only|todo)\\(|\\bx(?:it|describe)\\(|@(?:unittest\\.skip|pytest\\.mark\\.skip)\\b|\\.disabled\\(",
    files: TEST_GLOBS,
  },
  "silenced-check": {
    why: "A silenced lint or type error is a bandaid: fix what it flags. If the tool is wrong there, the chef raises its count.",
    pattern: "eslint-disable|biome-ignore|@ts-(?:ignore|nocheck|expect-error)|#\\s*noqa\\b|#\\s*type:\\s*ignore|#\\s*pragma:\\s*no cover|swiftlint:disable|//\\s*nolint\\b|#!?\\[allow\\(|shellcheck disable",
    files: CODE_GLOBS,
  },
};
const glob = (g: string) => new RegExp("^" + g.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");

function checksOf(baseline: Baseline): Record<string, Check> {
  const merged: Record<string, Check | null> = { ...DEFAULT_CHECKS, ...(baseline.checks ?? {}) };
  const out: Record<string, Check> = {};
  for (const [name, c] of Object.entries(merged)) {
    if (c === null) continue;
    if (typeof c?.why !== "string" || typeof c.pattern !== "string" || !Array.isArray(c.files)) throw new Error(`check ${name} needs why, pattern and files`);
    new RegExp(c.pattern);
    out[name] = c;
  }
  return out;
}

function sourceCounts(files: string[], checks: Record<string, Check>): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const [name, c] of Object.entries(checks)) {
    const globs = c.files.map(glob);
    const re = new RegExp(c.pattern, "gm");
    out[name] = {};
    for (const rel of files) {
      // This folder holds the patterns themselves.
      if (rel.startsWith(OWN) || !globs.some((g) => g.test(rel))) continue;
      const n = read(rel).match(re)?.length ?? 0;
      if (n) out[name][rel] = n;
    }
  }
  return out;
}

function sourceErrors(counts: Record<string, Record<string, number>>, base: Record<string, Record<string, number>>, checks: Record<string, Check>) {
  const errors: Err[] = [];
  const loose: string[] = [];
  const where = path.relative(ROOT, BASELINE);
  for (const [name, files] of Object.entries(counts)) {
    const b = base[name] ?? {};
    for (const [f, n] of Object.entries(files)) {
      if (n > (b[f] ?? 0)) errors.push(err("over-baseline", `${name}: ${f} has ${n}, baseline ${b[f] ?? 0}. ${checks[name].why} (Code moved, not added? Move its count in ${where}.)`, open(f, lineAt(read(f), read(f).search(new RegExp(checks[name].pattern, "m"))))));
    }
    for (const [f, n] of Object.entries(b)) if ((files[f] ?? 0) < n) loose.push(`${name}: ${f} is down to ${files[f] ?? 0} from ${n}`);
  }
  return { errors, loose };
}

// Requirement: REQ-3 A fix commit names the requirement it restores or adds one
// `--commits A..B` MUST refuse each commit whose subject starts `fix:` or `fix(<scope>):` when its message names
// no known requirement ID and its change adds no `Requirement:` line. Every other commit passes.
// Scenario: WHEN a fix commit says "Restores CARD-3" THEN it passes.
// Scenario: WHEN a fix commit names no ID and adds no requirement THEN the check names the commit and how to fix it.
// Relied on: REQ-3 a fix commit names its requirement or adds one
const FIX = /^fix(\([^)]*\))?!?:/;
const ANY_ID = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]*-\d+(?!\d)/g;
const git = (...args: string[]) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

function fixErrors(range: string, known: Map<string, Req>): Err[] {
  const errors: Err[] = [];
  const head = git("rev-parse", "HEAD").trim();
  for (const entry of git("log", "--format=%H%x00%B%x01", range).split("\x01")) {
    const [sha, body = ""] = entry.replace(/^\n+/, "").split("\x00");
    if (!sha || !FIX.test(body)) continue;
    if ((body.match(ANY_ID) ?? []).some((id) => known.has(id))) continue;
    const added = git("show", "--format=", "-U0", sha).split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
    if (added.some((l) => REQ.test(strip(l.slice(1), false)[0]))) continue;
    errors.push(err("fix-names-nothing", `${sha.slice(0, 8)} ${body.split("\n")[0]}: a fix names the requirement it restores. Put its ID in the message ("Restores CARD-3: ..."), or add the missing Requirement block and its test in the same commit. \`node ${SELF}\` lists the IDs. A fix that restores nothing a requirement states is a bandaid: find the rule it breaks.`,
      sha === head ? "git commit --amend" : `git rebase -i ${sha.slice(0, 8)}~1`));
  }
  return errors;
}

function loadJson<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

type Opts = { help: boolean; check: boolean; json: boolean; id: string; commits: string; sources: boolean; tighten: boolean; root: string };

const USAGE = `usage: node ${SELF} [--check] [--json [ID]] [--commits A..B] [--sources] [--tighten] [--root DIR]\n`;

function parse(argv: string[]): Opts | string {
  const o: Opts = { help: false, check: false, json: false, id: "", commits: "", sources: false, tighten: false, root: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--check") o.check = true;
    else if (a === "--sources") o.sources = true;
    else if (a === "--tighten") o.tighten = true;
    else if (a === "--json") {
      o.json = true;
      if (/^[A-Z][A-Z0-9]*-\d+$/.test(argv[i + 1] ?? "")) o.id = argv[++i];
    } else if (a === "--commits") {
      if (!argv[i + 1] || argv[i + 1].startsWith("--")) return "--commits needs a range, A..B";
      o.commits = argv[++i];
    } else if (a === "--root") {
      if (!argv[i + 1] || argv[i + 1].startsWith("--")) return "--root needs a folder";
      o.root = argv[++i];
    } else return `unknown argument ${a}`;
  }
  return o;
}

// Requirement: REQ-5 The JSON is the CLI envelope, of every requirement or the one ID names
// `--json` SHALL print the envelope of cli/CONTRACT.md: `data.requirements` holds each requirement's id, name, file,
// line, status, tests, the tests its `Relied on` lines name, its proofs and its block text, and `data.counts` the
// count of each status. `--json <ID>` SHALL hold that one requirement, and MUST exit 2 when no requirement has it.
// Scenario: WHEN every requirement holds THEN the envelope says ok with exit 0 and counts each status.
// Scenario: WHEN `--json` names an ID no requirement has THEN it exits 2 with no data.
// Relied on: REQ-5 json is the cli envelope and an ID picks one
function run(o: Opts) {
  const verb = "invariants";
  const sources = [{ source: ROOT, readAt: now() }];
  const envelope = (code: number, data: unknown, errors: Err[]) => ({ verb, exit: code, ok: code === 0, data, errors, sources });
  let baseline: Baseline;
  let results: Record<string, unknown>;
  let checks: Record<string, Check>;
  try {
    baseline = loadJson<Baseline>(BASELINE, {});
    checks = checksOf(baseline);
    results = loadJson<Record<string, unknown>>(RESULTS, {});
  } catch (e) {
    return { env: envelope(2, null, [err("bad-baseline", `cannot read ${path.relative(ROOT, BASELINE)} or ${path.relative(ROOT, RESULTS)}: ${(e as Error).message}`, `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1]))' ${q(path.relative(ROOT, BASELINE))}`)]), loose: [], counts: {} };
  }
  for (const f of [BASELINE, RESULTS]) if (fs.existsSync(f)) sources.push({ source: f, readAt: now() });

  const files = walk();
  const copied = copiedFiles();
  const counts = sourceCounts(files.filter((f) => !copied.has(f)), checks);
  if (o.tighten) {
    const base = baseline.sources ?? {};
    const said: string[] = [];
    for (const [name, now] of Object.entries(counts)) {
      if (!base[name]) {
        base[name] = now;
        said.push(`seeded ${name}: ${Object.keys(now).length} files`);
      } else {
        base[name] = Object.fromEntries(Object.entries(base[name]).flatMap(([f, n]) => ((now[f] ?? 0) ? [[f, Math.min(n, now[f])]] : [])));
      }
    }
    baseline.sources = base;
    fs.writeFileSync(BASELINE, JSON.stringify(baseline, null, 1) + "\n");
    return { env: envelope(0, { baseline: path.relative(ROOT, BASELINE), said }, []), loose: said.concat(`tightened ${path.relative(ROOT, BASELINE)}`), counts };
  }

  const [reqs, errors] = requirements(files);
  const found = tests(files);
  const names = new Map<string, Test>();
  for (const t of found) for (const n of [t.name, ...t.aliases]) if (!names.has(n)) names.set(n, t);
  const hitsOf = byId(found);
  const order = [...reqs.values()].sort((a, b) => {
    const [pa, na] = a.id.split("-");
    const [pb, nb] = b.id.split("-");
    return pa === pb ? Number(na) - Number(nb) : pa < pb ? -1 : 1;
  });
  const rows = order.map((r) => {
    const hits = hitsOf.get(r.id) ?? [];
    const s = status(r, names, hits, copied);
    const p = proofs(r, files, results);
    errors.push(...s.errors, ...p.errors);
    const seen = new Set<Test>();
    const testList = [...s.linked, ...hits].filter((t) => !seen.has(t) && !!seen.add(t)).map((t) => ({ name: t.name, file: t.file, line: t.line }));
    return { id: r.id, name: r.name, file: r.file, line: r.line, status: s.status, tests: testList, relied: r.relied, proved: p.proved, body: r.body };
  });
  const src = sourceErrors(counts, baseline.sources ?? {}, checks);
  errors.push(...src.errors);
  if (o.commits) {
    try {
      errors.push(...fixErrors(o.commits, reqs));
      sources.push({ source: `git log ${o.commits}`, readAt: now() });
    } catch (e) {
      const why = e instanceof Error && "stderr" in e && typeof e.stderr === "string" && e.stderr ? e.stderr : String(e);
      return { env: envelope(2, null, [err("bad-range", `cannot read the commits ${o.commits}: ${why.trim()}`, `git -C ${q(ROOT)} log --oneline ${q(o.commits)}`)]), loose: [], counts };
    }
  }
  const tally = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  const shown = o.id ? rows.filter((r) => r.id === o.id) : rows;
  if (o.id && !shown.length) return { env: envelope(2, null, [err("no-such-requirement", `no requirement has the ID ${o.id}`, `node ${q(SELF)}`)]), loose: [], counts };
  const checkData = Object.entries(checks).map(([name, c]) => {
    const b = baseline.sources?.[name] ?? {};
    const fileNames = [...new Set([...Object.keys(counts[name]), ...Object.keys(b)])].sort();
    return { name, why: c.why, files: fileNames.map((file) => ({ file, count: counts[name][file] ?? 0, baseline: b[file] ?? 0 })) };
  });
  return { env: envelope(errors.length ? 1 : 0, { requirements: shown, counts: tally, checks: checkData }, errors), loose: src.loose, counts };
}

function main(): number {
  const o = OPTS;
  if (typeof o === "string") {
    process.stderr.write(`${o}\n${USAGE}`);
    return 2;
  }
  if (o.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const { env, loose } = run(o);
  if (o.json) {
    process.stdout.write(JSON.stringify(env, null, 2) + "\n");
    return env.exit;
  }
  const data = env.data as { requirements?: { id: string; name: string; status: string; file: string; line: number }[]; counts?: Record<string, number>; checks?: { name: string; why: string; files: { file: string; count: number; baseline: number }[] }[] } | null;
  if (o.tighten) for (const l of loose) console.log(l);
  else if (data?.requirements && !o.check) {
    const w = Math.max(2, ...data.requirements.map((r) => r.id.length));
    for (const r of data.requirements) console.log(`${r.id.padEnd(w)}  ${r.status.padEnd(8)}  ${r.name.slice(0, 60).padEnd(60)}  ${r.file}:${r.line}`);
    const c = data.counts ?? {};
    console.log(`\n${data.requirements.length} requirements: ${STATUSES.filter((s) => c[s]).map((s) => `${c[s]} ${s}`).join(", ") || "none"}`);
    if (o.sources) {
      for (const ch of data.checks ?? []) {
        console.log(`\n${ch.name}: ${ch.why}`);
        for (const f of ch.files) console.log(`  ${String(f.count).padStart(3)}  (baseline ${f.baseline})  ${f.file}`);
      }
    }
    for (const l of loose) console.log(`lower the baseline (node ${SELF} --tighten): ${l}`);
  }
  for (const e of env.errors) process.stderr.write(`${e.code}: ${e.message}\n  fix: ${e.fix}\n`);
  return env.exit;
}

process.exitCode = main();
