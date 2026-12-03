// cold-read: does the display's first screen answer the chef's four questions? A fresh headless agent sees
// only one screenshot of it, answers the four questions as JSON, and each answer is scored against ground
// truth recorded from the kitchen's real records at the moment the screenshot was taken. Score: questions
// answered correctly, 0 to 4, per run; the median of the runs is the screen's score. See slices/DB1.md.
//
//   bun --no-env-file --no-install jstack/dashboard/scripts/cold-read.ts <screenshot.png> --truth <truth.json> [--runs 3] [--json]
//
// The reader runs as `omp -p --config .omp/cook.yml --max-cost 0.5` in an empty temp folder with no tools,
// context files, skills, rules or extensions, so the image is all it has. COOK_* is cleared from its
// environment, so it publishes no to-do list and fires no pass event in the caller's name. Each run's answer
// is saved beside the screenshot as <name>.read.json.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "../../cli/entry.ts";
import { requirePinnedBun } from "./runtime.mjs";

export type CookState = "working" | "idle" | "stuck" | "done" | "ended" | "failed";
export type Verdict = "PASS" | "ISSUES" | "BLOCKED";
/** One answer, or the truth, in the same shape. A null is "the screen does not say". */
export type Answers = {
  needs: { count: number | null; items: string[] };
  cooks: { slice: string; state: CookState }[] | null;
  landed: { slice: string; verdict: Verdict; commit: string | null }[] | null;
  changed: { decisions: number | null; faultsChanged: number | null; hypotheses: "measured" | "not measured" | null };
};
export type Scored = { total: number; questions: { q: 1 | 2 | 3 | 4; ok: boolean; why: string }[] };

const USAGE = `usage: bun --no-env-file --no-install jstack/dashboard/scripts/cold-read.ts <screenshot.png> --truth <truth.json> [--runs 3] [--json]

Asks a fresh headless agent, which sees only the screenshot, the chef's four questions, and scores each
run 0 to 4 against the truth file (the Answers shape in this script). Prints each run and the median.
  --truth   ground truth recorded from the real records when the screenshot was taken
  --runs    how many readers, run side by side (default 3)
  --json    print {screenshot, runs: [{total, questions}], median} instead of text`;

export const PROMPT = `The attached image is a screenshot of the first screen of a kitchen display: a dashboard for a software
"kitchen", where a human chef directs AI coding agents called cooks. Each cook works one slice (an ID such as
TR1 or DB1). A plate is a slice's landed work; a lane checks it on a clean main and gives a verdict.

Answer the chef's four questions using ONLY what the screenshot shows. If it does not show an answer, use null.
Never guess, never assume, never infer from what a dashboard usually shows.

1. What needs the chef now? Only decisions the chef alone can make: cards to mark Ready or Done, sign-offs,
   anything blocked waiting on the chef. The count, and each item's ID or title. If the screen says nothing
   needs the chef, the count is 0.
2. Is the kitchen working without the chef? Every cook the screen shows, by slice ID, with its state: working,
   idle (waiting, not done), stuck (flagged stuck), done (its check passed or its list finished), ended (its
   session stopped before its list was done) or failed.
3. Can the chef trust what landed? Every plate with a lane verdict: slice ID, verdict (PASS, ISSUES or
   BLOCKED) and its commit (the short hash).
4. What changed today? How many decisions the kitchen made today, how many faults were turned into kitchen
   changes, and whether the hypotheses were measured (before and after shown) or not measured.

Reply with one JSON object and nothing else, in exactly this shape:
{"needs":{"count":0,"items":["..."]},
 "cooks":[{"slice":"...","state":"working"}],
 "landed":[{"slice":"...","verdict":"PASS","commit":"abc1234"}],
 "changed":{"decisions":0,"faultsChanged":0,"hypotheses":"not measured"}}
Use null for "cooks" or "landed" when the screen shows none of them, and null for any number it does not show.`;

const up = (s: string) => s.trim().toUpperCase();
// A plate whose lane named no commit is read right as null; one that names a commit must match it.
const sameCommit = (a: string | null, b: string | null) => (a === null && b === null) || (!!a && !!b && a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a)));

/** Scores one answer against the truth. Pure. Each question is all or nothing. */
export function score(a: Answers | null, t: Answers): Scored {
  if (!a) return { total: 0, questions: ([1, 2, 3, 4] as const).map((q) => ({ q, ok: false, why: "no readable answer" })) };
  const q1 = (() => {
    if (a.needs.count !== t.needs.count) return { ok: false, why: `count ${a.needs.count} for ${t.needs.count}` };
    const said = up(a.needs.items.join(" | "));
    const lost = t.needs.items.filter((i) => !said.includes(up(i)));
    return lost.length ? { ok: false, why: `missed ${lost.join(", ")}` } : { ok: true, why: `count ${t.needs.count}` };
  })();
  const q2 = (() => {
    if (!a.cooks || !t.cooks) return a.cooks === t.cooks ? { ok: true, why: "no cooks" } : { ok: false, why: a.cooks ? "cooks where there are none" : "no cooks read" };
    const got = new Map(a.cooks.map((c) => [up(c.slice), c.state]));
    const wrong = t.cooks.filter((c) => got.get(up(c.slice)) !== c.state).map((c) => `${c.slice} ${got.get(up(c.slice)) ?? "missing"} for ${c.state}`);
    const extra = [...got.keys()].filter((k) => !t.cooks!.some((c) => up(c.slice) === k));
    return wrong.length || extra.length ? { ok: false, why: [...wrong, ...extra.map((e) => `${e} is no cook`)].join("; ") } : { ok: true, why: `${t.cooks.length} cooks` };
  })();
  const q3 = (() => {
    if (!a.landed || !t.landed) return a.landed === t.landed ? { ok: true, why: "no plates" } : { ok: false, why: a.landed ? "plates where there are none" : "no plates read" };
    const wrong = t.landed.filter((p) => !a.landed!.some((g) => up(g.slice) === up(p.slice) && g.verdict === p.verdict && sameCommit(g.commit, p.commit))).map((p) => p.slice);
    const extra = a.landed.filter((g) => !t.landed!.some((p) => up(p.slice) === up(g.slice))).map((g) => g.slice);
    return wrong.length || extra.length ? { ok: false, why: [...wrong.map((w) => `${w} wrong or missing`), ...extra.map((e) => `${e} is no plate`)].join("; ") } : { ok: true, why: `${t.landed.length} plates` };
  })();
  const q4 = (() => {
    const c = a.changed;
    const g = t.changed;
    const off = [
      c.decisions !== g.decisions && `decisions ${c.decisions} for ${g.decisions}`,
      c.faultsChanged !== g.faultsChanged && `fault changes ${c.faultsChanged} for ${g.faultsChanged}`,
      c.hypotheses !== g.hypotheses && `hypotheses ${c.hypotheses} for ${g.hypotheses}`,
    ].filter(Boolean);
    return off.length ? { ok: false, why: off.join("; ") } : { ok: true, why: `${g.decisions} decisions, ${g.faultsChanged} fault changes` };
  })();
  const questions = [q1, q2, q3, q4].map((r, i) => ({ q: (i + 1) as 1 | 2 | 3 | 4, ...r }));
  return { total: questions.filter((r) => r.ok).length, questions };
}

/** The last JSON object in a reader's reply that `is` accepts, or null when there is none. */
export function lastObject<T>(reply: string, is: (v: object) => boolean): T | null {
  const end = reply.lastIndexOf("}");
  for (let start = end; start > 0;) {
    start = reply.lastIndexOf("{", start - 1);
    if (start < 0) break;
    try {
      const v = JSON.parse(reply.slice(start, end + 1));
      if (v && typeof v === "object" && is(v)) return v as T;
    } catch {}
  }
  return null;
}

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const quantity = (v: unknown) => v === null || (Number.isSafeInteger(v) && Number(v) >= 0);

/** Unreadable replies must not earn points for saying nothing. */
export function answerOf(reply: string): Answers | null {
  return lastObject<Answers>(reply, (o) => {
    if (!record(o)) return false;
    const { needs, cooks, landed, changed } = o;
    return record(needs) && quantity(needs.count) && Array.isArray(needs.items) && needs.items.every((item) => typeof item === "string") &&
      (cooks === null || (Array.isArray(cooks) && cooks.every((c) => record(c) && typeof c.slice === "string" &&
        typeof c.state === "string" && ["working", "idle", "stuck", "done", "ended", "failed"].includes(c.state)))) &&
      (landed === null || (Array.isArray(landed) && landed.every((p) => record(p) && typeof p.slice === "string" &&
        (p.verdict === "PASS" || p.verdict === "ISSUES" || p.verdict === "BLOCKED") && (p.commit === null || typeof p.commit === "string")))) &&
      record(changed) && quantity(changed.decisions) && quantity(changed.faultsChanged) &&
      (changed.hypotheses === null || changed.hypotheses === "measured" || changed.hypotheses === "not measured");
  });
}

export const median = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)]!;

/** One reader: omp in an empty folder with no tools, and only the screenshot attached when one is given. Resolves
 *  with its reply. Also used by first-look.ts, for its readers and its text-only marker. */
export function ask(prompt: string, repo: string, shot?: string): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cold-read-"));
  if (shot) fs.copyFileSync(shot, path.join(dir, "screen.png"));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("COOK_")) delete env[k];
  const argv = ["-p", "--config", path.join(repo, ".omp/cook.yml"), "--max-cost", "0.5", "--no-tools", "--no-context-files", "--no-skills", "--no-rules", "--no-extensions", "--no-session", "--no-title", "--cwd", dir, ...(shot ? ["@screen.png"] : []), prompt];
  // The tsconfig's lib (es2023) has no Promise.withResolvers.
  return new Promise((resolve, reject) => {
    const child = spawn("omp", argv, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (code !== 0 && !out) reject(new Error(`omp exited ${code}: ${err.trim().split("\n").slice(-3).join(" ")}`));
      else resolve(out);
    });
  });
}

async function main() {
  requirePinnedBun();
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { truth: { type: "string" }, runs: { type: "string", default: "3" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  if (values.help) return console.log(USAGE);
  const shot = positionals[0];
  const runs = Number(values.runs);
  if (!shot || !values.truth || !(runs >= 1)) {
    console.error(USAGE);
    process.exit(2);
  }
  if (!fs.existsSync(shot)) throw new Error(`no screenshot at ${shot}: take one first`);
  const truth = JSON.parse(fs.readFileSync(values.truth, "utf8")) as Answers;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const replies = await Promise.all(Array.from({ length: runs }, () => ask(PROMPT, repo, path.resolve(shot))));
  const read = replies.map((r) => ({ reply: r, answer: answerOf(r) }));
  fs.writeFileSync(shot.replace(/\.png$/, "") + ".read.json", `${JSON.stringify(read.map((r) => r.answer ?? { unreadable: r.reply }), null, 2)}\n`);
  const scored = read.map((r) => score(r.answer, truth));
  const result = { screenshot: shot, runs: scored, median: median(scored.map((s) => s.total)) };
  if (values.json) return console.log(JSON.stringify(result, null, 2));
  for (const [i, s] of scored.entries()) console.log(`run ${i + 1}: ${s.total}/4  ${s.questions.map((q) => `Q${q.q} ${q.ok ? "ok" : "no"} (${q.why})`).join("  ")}`);
  console.log(`median ${result.median}/4`);
}

if (isMain(import.meta.url)) {
  main().catch((e) => {
    console.error(`cold-read: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
