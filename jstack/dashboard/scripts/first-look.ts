// first-look: does a newcomer understand every page of a running display within seconds? For each page in
// the sidebar, a fresh headless reader sees only a screenshot of it and answers three questions: what is this
// page, what is it telling you, do you need to do anything and what. Each answer is scored against a truth
// written from the page's real data at that moment. A page's score is the median of its runs; it passes at 3 of
// 3. The rule is in jstack/craft.md ("Screens"); the slice is .scratch/orchestration/slices/FL1.md.
//
//   bun --no-env-file --no-install jstack/dashboard/scripts/first-look.ts [url] [--runs 3] [--json] [--out <dir>] [--modules <dir>]
//
// Readers run as cold-read.ts runs them: `omp -p --config .omp/cook.yml --max-cost 0.5` in an empty folder with
// no tools, so the screenshot is all they have. A page is shot once it has finished loading: the shell marks its
// sheet aria-busy while any source is still being read. The truth is built from the records, never from the
// page's own words: the page's h1, its module README's summary, its tile and badge as the overview reads them,
// and its section, the data the display read from the kitchen's files. Whether to act is scored by code against
// the badge; a text-only marker (the same omp, no image) marks the rest against the truth, and where the tile and
// the records disagree, the records win. Screenshots, truths and answers are saved under --out.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { isMain } from "../../cli/entry.ts";
import { ask, lastObject, median } from "./cold-read.ts";
import { requirePinnedBun } from "./runtime.mjs";
import { dataOf, events } from "./sse.mjs";

type Badge = number | string | null;
type Tile = { label: string; value: number | string; tone?: string };
type Entry = { id: string; title: string; tile: Tile | null; badge: Badge };
type Kpi = { id: string; label: string; value: number | null; unit?: string; hint?: string };
/** The overview module's section: every module's tile, split by whether it waits on the chef. */
export type Overview = { needs?: Entry[]; rest?: Entry[]; kpis?: Kpi[] };

/** What the page really says, from its data. Written before any reader runs. */
export type Truth = {
  id: string;
  title: string;
  summary: string | null;
  headline: string | null;
  act: boolean;
  action: string | null;
  /** The module's section as JSON, long strings and lists cut: the records the page draws. */
  records: string;
  /** When the page was shot, so the marker can tell an age ("31 minutes") from the records' own times. */
  at: string;
};
export type Answer = { page: string; telling: string; act: boolean; action: string | null };
export type Mark = { ok: boolean; why: string };
export type Marks = { q1: Mark; q2: Mark; q3: Mark };
export type Scored = { total: number; questions: ({ q: 1 | 2 | 3 } & Mark)[] };

const USAGE = `usage: bun --no-env-file --no-install jstack/dashboard/scripts/first-look.ts [url] [--runs 3] [--json] [--out <dir>] [--modules <dir>]

Screenshots every page of a running display (default http://127.0.0.1:3335/), asks fresh headless readers
who see only the screenshot what the page is, what it tells them and whether they need to act, and scores
each answer against the page's real data. A page passes at 3 of 3, the median of its runs.
  --runs    readers per page, run side by side (default 3)
  --json    print {url, pages: [{id, title, truth, runs, median, pass}], pass} instead of a table
  --out     where screenshots, truths and answers go (default .scratch/first-look/<host>-<port>)
  --modules the display's modules folder, for each page's README summary (default this checkout's)
Exits 1 if any page fails; 2 if it could not run (bad arguments, no display, a page still loading after two
minutes, or a reader or marker that gave no answer).`;

export const PROMPT = `The attached image is a screenshot of one page of a web dashboard, exactly as you would see it the first
time you opened it. Imagine it is yours: you are the person it serves.

Answer three questions using ONLY what the screenshot shows. Never guess from what a dashboard usually shows.
If the screenshot does not tell you, say so in your answer.

1. What is this page? What it is and what it is for, in one sentence.
2. What is it telling you? The main thing it says right now, with any number that matters.
3. Do you need to do anything? true or false, and if true, what.

Reply with one JSON object and nothing else, in exactly this shape:
{"page":"...","telling":"...","act":false,"action":null}`;

const markPrompt = (t: Truth, answers: Answer[]) => `You are marking a first-look test of one page of a dashboard. Each newcomer saw only a screenshot of the
page (its top 1280 by 800 pixels) and answered three questions. Mark each answer right or wrong against the
truth below, which is written from the page's real data. Be strict: an answer vague enough to fit any
dashboard is wrong.

Q1 What is this page? Right if it names the page's subject as the truth's title and summary describe it, in
   any words. Wrong if it names another subject, or says it can't tell.
Q2 What is it telling you? Right if it gives the truth's headline in substance (the same fact, and the same
   number where the headline has one) and says nothing the records contradict. The records are the page's data
   as the display read them from the kitchen's files: where the headline and the records disagree, the records
   are right, and an answer that repeats what the records contradict is wrong. Where the headline is null, right
   if it gives the main point of the records. The truth's "at" is when the screenshot was taken: an age on the
   page is "at" minus a time in the records (times are ISO, or milliseconds since 1970).
Q3 Do you need to do anything, and what? Code has already checked the yes or no; mark only the action. Right
   if it addresses what the truth's action and the records say waits on the person. Where the truth's act is
   false, right.

Truth:
${JSON.stringify(t, null, 2)}

Answers, one per newcomer, in order:
${JSON.stringify(answers, null, 2)}

Reply with one JSON object and nothing else, one entry per answer in the same order, each why under 15 words:
{"marks":[{"q1":{"ok":true,"why":"..."},"q2":{"ok":false,"why":"..."},"q3":{"ok":true,"why":"..."}}]}`;

/** The records as the marker reads them: strings over 200 characters cut; a list over 30 items keeps its first 20
 *  and its last 10, as a trend's newest points are its last; 12000 characters at most. */
export function recordsOf(section: unknown): string {
  const text = JSON.stringify(section ?? null, (_, v: unknown) =>
    typeof v === "string" && v.length > 200 ? `${v.slice(0, 200)}…` : Array.isArray(v) && v.length > 30 ? [...v.slice(0, 20), `…${v.length - 30} more…`, ...v.slice(-10)] : v,
  );
  return text.length > 12_000 ? `${text.slice(0, 12_000)}…` : text;
}

/** The truth for one page. Pure. `section`: the page's module's section, undefined when the display has no
 *  module for it; `overview`: the overview module's section, or null when the display has none; `at`: when the
 *  page was shot, ms. */
export function truthOf(page: { id: string; title: string }, summary: string | null, badge: Badge, section: unknown, overview: Overview | null, at: number): Truth {
  const records = recordsOf(section);
  const when = new Date(at).toISOString();
  if (section === undefined) {
    const headline = `The display lists ${page.id} in dash.config.ts, but has no module for it`;
    return { id: page.id, title: page.title, summary, headline, act: true, action: `Write the ${page.id} module or take ${page.id} out of dash.config.ts`, records, at: when };
  }
  const entries = [...(overview?.needs ?? []), ...(overview?.rest ?? [])];
  const kpi = overview?.kpis?.find((k) => k.id === page.id);
  const own = entries.find((e) => e.id === page.id)?.tile;
  const needs = (overview?.needs ?? []).map((e) => (e.tile ? `${e.title} (${e.tile.label}: ${e.tile.value})` : e.title));
  const isOverview = page.id === "overview" && overview !== null;
  const headline = isOverview
    ? needs.length ? `Waiting on the chef: ${needs.join(", ")}` : "Nothing waits on the chef"
    : own ? `${own.label}: ${own.value}` : kpi ? `${kpi.hint ?? kpi.label} (${kpi.value ?? "none"}${kpi.unit ? ` ${kpi.unit}` : ""})` : null;
  const act = badge !== null && badge !== 0 && badge !== "";
  const action = !act ? null : isOverview ? `Deal with: ${needs.join(", ")}` : `${badge} on its badge: ${headline ?? page.title}`;
  return { id: page.id, title: page.title, summary, headline, act, action, records, at: when };
}

/** One run's score. Pure. Whether to act is all code; the marker's verdict counts only where the yes or no is right. */
export function score(a: Answer | null, m: Marks | null, t: Truth): Scored {
  const none = { ok: false, why: "no readable answer" };
  const q3: Mark = !a ? none : a.act !== t.act ? { ok: false, why: a.act ? "said act; nothing waits" : `said nothing to do; ${t.action}` } : t.act ? (m?.q3 ?? none) : { ok: true, why: "nothing to do" };
  const questions = [{ q: 1 as const, ...(a ? (m?.q1 ?? none) : none) }, { q: 2 as const, ...(a ? (m?.q2 ?? none) : none) }, { q: 3 as const, ...q3 }];
  return { total: questions.filter((q) => q.ok).length, questions };
}

export const answerOf = (reply: string) => lastObject<Answer>(reply, (o) =>
  "page" in o && typeof o.page === "string" && "telling" in o && typeof o.telling === "string" &&
  "act" in o && typeof o.act === "boolean" && "action" in o && (o.action === null || typeof o.action === "string"),
);

const isMark = (o: unknown): o is Mark => o !== null && typeof o === "object" &&
  "ok" in o && typeof o.ok === "boolean" && "why" in o && typeof o.why === "string";

function marksOf(reply: string | null, count: number): Marks[] {
  const got = reply === null ? null : lastObject<{ marks: Marks[] }>(reply, (o) => "marks" in o);
  if (!Array.isArray(got?.marks) || got.marks.length !== count ||
      !got.marks.every((m) => m && isMark(m.q1) && isMark(m.q2) && isMark(m.q3))) {
    throw new Error(`the marker did not give ${count} valid marks`);
  }
  return got.marks;
}

export function scoreReplies(truth: Truth, answers: readonly (Answer | null)[], marker: string | null) {
  const count = answers.filter((a) => a !== null).length;
  const marks = count ? marksOf(marker, count) : [];
  let next = 0;
  return answers.map((answer) => ({ answer, ...score(answer, answer ? marks[next++]! : null, truth) }));
}

/** The summary line of a module's README front matter, under `dir/<id>/` or a kitchen's `dir/<kitchen>/<id>/`. */
function summaryOf(dir: string, id: string): string | null {
  const own = path.join(dir, id, "README.md");
  const kitchen = fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((k: string) => path.join(dir, k, id, "README.md")) : [];
  const file = [own, ...kitchen].find((f) => fs.existsSync(f));
  if (!file) return null;
  const front = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(file, "utf8"))?.[1] ?? "";
  return /^summary:\s*["']?(.+?)["']?\s*$/m.exec(front)?.[1] ?? null;
}

type Frame = { badges?: Record<string, Badge>; sections?: Record<string, unknown> };

/** The stream's first full frame for one module: every badge, and that module's section. */
async function frameOf(base: URL, module: string): Promise<Frame> {
  const stop = new AbortController();
  try {
    const url = new URL(`api/stream?module=${encodeURIComponent(module)}`, base);
    for await (const event of events(url, stop.signal, { origin: base.origin })) {
      const data = dataOf(event);
      if (data !== undefined) return JSON.parse(data) as Frame;
    }
  } finally {
    stop.abort();
  }
  throw new Error(`${base}'s stream ended before its first frame`);
}

type Shot = { id: string; title: string; file: string; badge: Badge; section: unknown; overview: Overview | null; at: number };

/** How long a page may take to read its sources before first-look gives up on it. */
const SETTLE_MS = 120_000;

/** Every page in the sidebar, as a newcomer meets it: 1280 by 800, light, and finished loading (its sheet no longer
 *  aria-busy). Its section, its badge and the overview's tiles are read from the stream straight after its
 *  screenshot, so the truth is the data the reader saw. */
async function shoot(base: URL, out: string): Promise<Shot[]> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: "light", reducedMotion: "reduce" });
    await page.goto(base.href);
    const links = await page.locator('nav.side a[href^="#"]').evaluateAll((as) => as.map((a) => ({ id: a.getAttribute("href")!.slice(1), title: a.querySelector(".name")?.textContent ?? "" })));
    if (!links.length) throw new Error(`${base} shows no pages in its sidebar: is it a kitchen display?`);
    const shots: Shot[] = [];
    for (const { id, title } of links) {
      await page.goto(new URL(`#${id}`, base).href);
      await page.locator("main h1").filter({ hasText: title }).waitFor({ timeout: 15_000 });
      await page.locator("header .live").filter({ hasText: "Live" }).waitFor({ timeout: 15_000 });
      const settled = () => {
        const sheet = document.querySelector("main .sheet");
        return sheet?.getAttribute("aria-busy") === "false" && !sheet.querySelector('[aria-busy="true"]');
      };
      await page.waitForFunction(settled, null, { timeout: SETTLE_MS }).catch(() => {
        throw new Error(`${title} (#${id}) was still loading after ${SETTLE_MS / 1000} s`);
      });
      // A lazy View paints a frame after its chunk loads; wait for the page to sit still.
      await page.waitForTimeout(500);
      const file = path.join(out, `${id}.png`);
      await page.screenshot({ path: file });
      const at = Date.now();
      const own = await frameOf(base, id);
      const frame = await frameOf(base, "overview");
      const section = own.sections && id in own.sections ? own.sections[id] : undefined;
      shots.push({ id, title, file, badge: frame.badges?.[id] ?? null, section, overview: (frame.sections?.overview as Overview | undefined) ?? null, at });
    }
    return shots;
  } finally {
    await browser.close();
  }
}

type Run = { answer: Answer | null } & Scored;
type PageResult = { id: string; title: string; screenshot: string; truth: Truth; runs: Run[]; median: number; pass: boolean };

async function judge(shot: Shot, truth: Truth, runs: number, repo: string): Promise<Run[]> {
  const replies = await Promise.all(Array.from({ length: runs }, () => ask(PROMPT, repo, shot.file)));
  const answers = replies.map(answerOf);
  const read = answers.filter((a): a is Answer => a !== null);
  const marker = read.length ? await ask(markPrompt(truth, read), repo) : null;
  let result;
  try {
    result = scoreReplies(truth, answers, marker);
  } catch (e) {
    throw new Error(`${shot.id}: ${e instanceof Error ? e.message : String(e)}: ${marker?.trim().slice(-300) ?? ""}`);
  }
  fs.writeFileSync(shot.file.replace(/\.png$/, ".read.json"), `${JSON.stringify(result.map((r, i) => (r.answer ? r : { ...r, unreadable: replies[i] })), null, 2)}\n`);
  return result;
}

function table(url: string, pages: PageResult[]): string {
  const width = Math.max(4, ...pages.map((p) => p.title.length)) + 2;
  const rows = pages.map((p) => {
    const run = p.runs.find((r) => r.total === p.median) ?? p.runs[0]!;
    return [`${p.title.padEnd(width)}${p.median}/3  ${p.pass ? "pass" : "FAIL"}`, ...run.questions.map((q) => `    Q${q.q} ${q.ok ? "ok" : `no: ${q.why}`}`)].join("\n");
  });
  const passed = pages.filter((p) => p.pass).length;
  return [`first look at ${url}: median of ${pages[0]?.runs.length ?? 0} readers a page; Q1 what it is, Q2 what it tells, Q3 whether to act`, "", ...rows, "", `${passed} of ${pages.length} pages pass`].join("\n");
}

async function main() {
  requirePinnedBun();
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: "string", default: "3" }, json: { type: "boolean" }, out: { type: "string" }, modules: { type: "string" }, help: { type: "boolean", short: "h" } } });
  if (values.help) return console.log(USAGE);
  const runs = Number(values.runs);
  let base: URL;
  try {
    base = new URL(positionals[0] ?? "http://127.0.0.1:3335/");
  } catch {
    base = new URL("x:");
  }
  if (!(runs >= 1) || !base.protocol.startsWith("http") || positionals.length > 1) {
    console.error(USAGE);
    process.exit(2);
  }
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const out = path.resolve(values.out ?? path.join(repo, ".scratch/first-look", `${base.hostname}-${base.port || "80"}`));
  fs.mkdirSync(out, { recursive: true });

  const shots = await shoot(base, out);
  const modules = path.resolve(values.modules ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../modules"));
  const pages: PageResult[] = [];
  for (const shot of shots) {
    const truth = truthOf(shot, summaryOf(modules, shot.id), shot.badge, shot.section, shot.overview, shot.at);
    fs.writeFileSync(shot.file.replace(/\.png$/, ".truth.json"), `${JSON.stringify(truth, null, 2)}\n`);
    const scored = await judge(shot, truth, runs, repo);
    const m = median(scored.map((s) => s.total));
    pages.push({ id: shot.id, title: shot.title, screenshot: path.relative(repo, shot.file), truth, runs: scored, median: m, pass: m === 3 });
    if (!values.json) console.error(`${shot.title}: ${m}/3`);
  }
  const pass = pages.every((p) => p.pass);
  console.log(values.json ? JSON.stringify({ url: base.href, pages, pass }, null, 2) : table(base.href, pages));
  if (!pass) process.exitCode = 1;
}

if (isMain(import.meta.url)) {
  // Could not run is 2, never 1: a lane must tell a failing page from a check that never got to judge one.
  main().catch((e) => {
    console.error(`first-look: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  });
}
