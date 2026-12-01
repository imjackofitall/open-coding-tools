// The generic `now` module: the display's first screen. It answers the chef's four questions from the kitchen's
// own records, on one screen with no scrolling or clicking: what needs me, is the kitchen working without me, can
// I trust what landed, and what changed today. It reads the cards, the trail, the fault log, the cooks' to-do
// lists, their pass events, the lanes' verdict files and measure.ts, and changes nothing. See README.md.
//
// Requirement: NOW-1 Needs you holds only the chef's decisions, with their count
// The module SHALL list, with their count, each card in Review (to mark Done), each card in Shaping (to mark
// Ready) and each card with an open suggestion, and nothing else. Cards it cannot read MUST show as Missing,
// never as nothing needed.
// Scenario: WHEN one card is in Review, one in Shaping and one Doing with an open suggestion THEN the count is 3.
// Relied on: NOW-1 lists cards to mark Done or Ready and open suggestions, with their count, and nothing else
//
// Requirement: NOW-2 Each cook shows its state: done, working or stuck
// Every to-do list SHALL show as a cook with its in-progress task. A cook whose pass event exists is done. One
// with no pass event and no list or event change for over 10 minutes is stuck (a role such as the coordinator,
// named without a digit, is idle). Any other cook is working.
// Scenario: WHEN a cook's list changed 30 minutes ago and it has no pass event THEN it is stuck for 30 min.
// Relied on: NOW-2 a cook is done by its pass event, stuck when quiet over 10 minutes, else working
//
// Requirement: NOW-3 Each slice shows its latest lane verdict and commit
// The module SHALL show one plate per slice a lane judged: the first line of the lane's verdict.md when there is
// one, else the newest lane row in the trail that names the slice first, with its PASS, ISSUES or BLOCKED and
// the commit it names. ISSUES and BLOCKED come first.
// Scenario: WHEN a slice has a PASS row, a later ISSUES row and a verdict.md saying ISSUES c539697 THEN it shows ISSUES c539697.
// Relied on: NOW-3 one plate per slice: its verdict file, else its newest lane row, trouble first
//
// Requirement: NOW-4 Today's numbers count today only, and say when they cannot
// The module SHALL count the trail's decisions made today, the faults logged today that name a kitchen change,
// and show each hypothesis number before and after (measure.ts's first and last wave). With one wave the
// hypotheses MUST read not measured; a source it cannot read MUST show as Missing, never as zero.
// Relied on: NOW-4 counts today's decisions and changed faults, and hypotheses before and after
import { Gauge } from "lucide-react";
import { lazy } from "react";
import type { SharedPaths } from "../../core/config";
import type { CommandSpec, Ran, Read, SourceSpec } from "../../core/contract";
import { defineModule } from "../../core/contract";
import { type Card, cardsCommand, readDeck } from "../../core/cards";
import { age, findJson, found, parseTodos, type TodoList } from "../agents";
import { faults, type Faults } from "../faults";
import { trail, type Trail } from "../trail";

export type NowOptions = {
  /** kitchen.config's [paths.shared]: trail, faults and todos. */
  shared: Read<SharedPaths>;
  /** The plans folder the cards live in, e.g. ".plans". */
  cards: string;
  /** Where cooks' pass events land, one `<slice>.json` each. */
  events: string;
  /** Where lane cooks write `<slice>/verdict.md`. */
  lanes: string;
  /** The command that prints measure.ts's JSON, run from the repo root; null when the kitchen has none. */
  measure: readonly string[] | null;
};

/** Missing, or still reading. */
export type Gap = { ok: false; pending: boolean; file: string; why: string };
export type Part<T> = { ok: true; value: T } | Gap;

export type Need = { id: string; title: string; ask: string; file: string };
export type CookState = "working" | "idle" | "stuck" | "done" | "failed";
/** `since`: the list's or event's last change, ms; `doing`: the task in progress. */
export type Cook = { name: string; state: CookState; since: number | null; doing: string | null; done: number; total: number; note?: string };
export type Verdict = "PASS" | "ISSUES" | "BLOCKED";
/** `at`: the trail row's time, null for a verdict file with no row. `from`: the file it came from. */
export type Plate = { slice: string; verdict: Verdict; commit: string | null; at: string | null; from: string };
export type Measure = { label: string; before: string; after: string };
export type Hypotheses = { measured: boolean; from: string; to: string; rows: Measure[] };

export type Now = {
  at: number;
  needs: Part<Need[]>;
  cooks: Part<Cook[]>;
  plates: Part<Plate[]>;
  decisions: Part<number>;
  faults: Part<{ changed: number; logged: number }>;
  hypotheses: Part<Hypotheses>;
};

const QUIET = 10 * 60_000;
/** A slice ID as the trail writes it first in a decision: V4, TR1, L-TR1, DB1b. */
const SLICE = /^([A-Z][A-Z0-9-]*\d[A-Za-z0-9]*)(?=[\s:(]|$)/;
/** A short or full commit hash: hex with a letter and a digit, so a number or a word is not one. */
const COMMIT = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;
const TROUBLE: Record<Verdict, number> = { BLOCKED: 0, ISSUES: 0, PASS: 1 };
const COOK_RANK: Record<CookState, number> = { failed: 0, stuck: 0, working: 1, idle: 2, done: 3 };

const gap = (file: string, why: string, pending = false): Gap => ({ ok: false, pending, file, why });
const time = (ts: string | null) => (ts && Date.parse(ts)) || -Infinity;
/** Local midnight of `now`, and its date as the fault log writes it. */
function today(now: number) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return { from: d.getTime(), date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` };
}

/** Cards waiting on the chef: Review first, then open suggestions, then Shaping. Pure. */
export function needsOf(cards: readonly Card[]): Need[] {
  const out: (Need & { rank: number })[] = [];
  for (const c of cards) {
    const open = c.suggestions.filter((s) => s.state === "open").length;
    const asks = [c.status === "review" && "mark Done", c.status === "shaping" && "mark Ready", open && `${open} ${open === 1 ? "suggestion" : "suggestions"} to answer`].filter(Boolean);
    if (asks.length) out.push({ id: c.id, title: c.title, ask: asks.join("; "), file: c.file, rank: c.status === "review" ? 0 : open ? 1 : 2 });
  }
  return out.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)).map(({ rank: _, ...n }) => n);
}

export type Event = { key: string; at: number; result: string | null };

/** The events command's output: one JSON object per line. */
export function parseEvents(stdout: string): Event[] {
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Event);
}

/** Each to-do list as a cook. Pure. */
export function cooksOf(lists: readonly TodoList[], events: readonly Event[], now: number): Cook[] {
  const ev = new Map(events.map((e) => [e.key, e]));
  const cooks = lists.map((l): Cook => {
    const e = ev.get(l.name);
    const since = Math.max(l.at ?? -Infinity, e?.at ?? -Infinity);
    const last = Number.isFinite(since) ? since : null;
    const live = l.tasks.filter((t) => t.status !== "abandoned");
    const base = { name: l.name, since: last, doing: l.tasks.find((t) => t.status === "in_progress")?.content ?? null, done: live.filter((t) => t.status === "completed").length, total: live.length };
    if (l.problem) return { ...base, state: "failed", note: l.problem };
    if (e?.result === "pass") return { ...base, state: "done" };
    if (e?.result === "stuck" || last === null || now - last > QUIET) return { ...base, state: /\d/.test(l.name) ? "stuck" : "idle" };
    return { ...base, state: "working" };
  });
  return cooks.sort((a, b) => COOK_RANK[a.state] - COOK_RANK[b.state] || a.name.localeCompare(b.name));
}

/** The lanes command's output, `<dir>/<slice>/verdict.md\0<line 1>` per line, as plates; a line that is not
 *  `PASS|ISSUES|BLOCKED <commit>` is a problem naming the file. Pure. */
export function parseVerdicts(stdout: string): { plates: Plate[]; problems: { file: string; why: string }[] } {
  const plates: Plate[] = [];
  const problems: { file: string; why: string }[] = [];
  for (const out of stdout.split("\n")) {
    const at = out.indexOf("\0");
    if (at < 0) continue;
    const file = out.slice(0, at);
    const m = /^(PASS|ISSUES|BLOCKED)\b\s*([0-9a-f]{7,40})?/.exec(out.slice(at + 1).trim());
    if (!m) problems.push({ file, why: "line 1 is not PASS, ISSUES or BLOCKED and a commit" });
    else plates.push({ slice: file.split("/").at(-2)!, verdict: m[1] as Verdict, commit: m[2] ?? null, at: null, from: file });
  }
  return { plates, problems };
}

/** One plate per slice: its verdict file, else its newest lane row. Trouble first, then newest. Pure. */
export function platesOf(t: Extract<Trail, { ok: true }>, files: readonly Plate[]): Plate[] {
  const by = new Map<string, Plate>();
  for (const o of t.orders)
    for (const r of o.rows) {
      const slice = SLICE.exec(r.decision)?.[1];
      if (r.phase !== "lane" || !slice || !Object.hasOwn(TROUBLE, r.result)) continue;
      const had = by.get(slice);
      if (had && time(had.at) >= time(r.ts)) continue;
      const commit = COMMIT.exec(r.decision)?.[0] ?? COMMIT.exec(r.evidence)?.[0] ?? null;
      by.set(slice, { slice, verdict: r.result as Verdict, commit, at: r.ts, from: `${o.file}:${r.line}` });
    }
  for (const f of files) by.set(f.slice, { ...f, at: by.get(f.slice)?.at ?? null });
  return [...by.values()].sort((a, b) => TROUBLE[a.verdict] - TROUBLE[b.verdict] || time(b.at) - time(a.at) || a.slice.localeCompare(b.slice));
}

type Wave = { label: string; metrics: Record<string, Record<string, unknown>> };
/** measure.ts's metrics the chef's hypotheses are judged on, in its words, each read from one wave. */
const MEASURES: { label: string; of: (m: Wave["metrics"]) => string }[] = [
  { label: "Lane escapes", of: (m) => `${m.lane_escapes?.escapes ?? "?"} of ${m.lane_escapes?.plates ?? "?"}` },
  { label: "Wake minutes, median", of: (m) => String(m.wake_minutes?.median ?? "none") },
  // measure.ts gives a range when it can't tell whose commits are whose.
  { label: "Coordinator commits", of: (m) => String(m.coordinator_commits?.count ?? `${m.coordinator_commits?.at_least ?? "?"} to ${m.coordinator_commits?.at_most ?? "?"}`) },
  { label: "Dirty-checkout faults", of: (m) => String(m.dirty_checkout_faults?.count ?? "?") },
  { label: "Chef corrections", of: (m) => String(m.chef_corrections?.count ?? "?") },
];

/** measure.ts's JSON as before and after: its first wave and its last. One wave is not measured. Pure. */
export function hypothesesOf(r: Ran, file: string): Part<Hypotheses> {
  if (!r.done) return gap(file, "Measuring…", true);
  if (r.code !== 0) return gap(file, `exited ${r.code}: ${(r.stderr || r.stdout).trim().split("\n")[0]?.slice(0, 200) ?? ""}`);
  let json: unknown;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  if (!json || typeof json !== "object" || !("waves" in json) || !Array.isArray(json.waves)) return gap(file, "printed no waves of metrics");
  const waves: Wave[] = json.waves;
  const [first, last] = [waves[0], waves.at(-1)];
  if (!first || !last || waves.length < 2) return { ok: true, value: { measured: false, from: first?.label ?? "", to: "", rows: [] } };
  return { ok: true, value: { measured: true, from: first.label, to: last.label, rows: MEASURES.map((x) => ({ label: x.label, before: x.of(first.metrics), after: x.of(last.metrics) })) } };
}

/** Refuses a folder that find or node could take as an option, or that leaves the repo. */
function inside(dir: string, what: string): string {
  const d = dir.replace(/\/+$/, "");
  if (!/^[\w.][\w./-]*$/.test(d) || d.split("/").includes("..")) throw new Error(`now: the ${what} folder must be inside the repo, got ${dir}`);
  return d;
}

// Prints each event file's name, modified time and result as a JSON line. find cannot print a modified time the
// same way on macOS and Linux, and node is the display's own runtime.
const EVENTS_JS = `const fs=require("node:fs"),d=process.argv[1];for(const f of fs.readdirSync(d).sort())if(f.endsWith(".json")){const p=d+"/"+f;let r=null;try{r=JSON.parse(fs.readFileSync(p,"utf8")).result??null}catch{}console.log(JSON.stringify({key:f.slice(0,-5),at:fs.statSync(p).mtimeMs,result:r}))}`;

/** The module and its commands. Register the commands in run's allowlist. */
export function now(o: NowOptions) {
  const t = trail(o.shared);
  const f = faults(o.shared);
  const todos = inside((o.shared.ok && o.shared.value.todos) || "work/todos", "to-do");
  const events = inside(o.events, "events");
  const lanes = inside(o.lanes, "lanes");
  const commands: Record<string, CommandSpec> = {
    ...t.commands,
    cards: cardsCommand(o.cards),
    "agents-todos": findJson(todos),
    "now-events": { argv: ["node", "-e", EVENTS_JS, events], ttl: 5_000 },
    "now-lanes": { argv: ["find", lanes, "-mindepth", "2", "-maxdepth", "2", "-name", "verdict.md", "-exec", "grep", "-H", "--null", "-m", "1", "", "{}", "+"], ttl: 5_000 },
    ...(o.measure && { "now-measure": { argv: o.measure, ttl: 60_000 } }),
  };
  const sources: Record<string, SourceSpec> = {
    ...t.module.sources,
    ...f.sources,
    cards: { kind: "command", name: "cards" },
    todos: { kind: "command", name: "agents-todos" },
    events: { kind: "command", name: "now-events" },
    lanes: { kind: "command", name: "now-lanes" },
    ...(o.measure && { measure: { kind: "command", name: "now-measure" } }),
    now: { kind: "clock" },
  };
  const measureFile = o.measure ? o.measure.join(" ") : "dash.config.ts";

  const derive = (s: Record<string, unknown>): Now => {
    const at = s.now as number;
    const day = today(at);
    const deck = readDeck(s.cards as Ran, o.cards);
    const tr = t.module.derive({ trail: s.trail } as never);
    const fl: Faults = f.derive({ log: s.log } as never);
    const td = found(s.todos as Ran, todos);
    const ev = found(s.events as Ran, events);
    const ln = found(s.lanes as Ran, lanes);
    const verdicts = parseVerdicts(ln.stdout);

    const missing = [...td.missing, ...ev.missing][0];
    const unread = ln.missing[0] ?? verdicts.problems[0];
    return {
      at,
      needs: deck.ok ? { ok: true, value: needsOf(deck.cards) } : gap(deck.file, deck.why, deck.pending),
      cooks: td.pending || ev.pending ? gap(`${todos}/`, "Reading…", true) : missing ? gap(missing.file, missing.why) : { ok: true, value: cooksOf(parseTodos(td.stdout, todos), parseEvents(ev.stdout), at) },
      plates: !tr.ok
        ? gap(tr.file, tr.why, tr.pending)
        : ln.pending
          ? gap(`${lanes}/`, "Reading…", true)
          : unread
            ? gap(unread.file, unread.why)
            : { ok: true, value: platesOf(tr, verdicts.plates) },
      decisions: tr.ok ? { ok: true, value: tr.orders.reduce((n, x) => n + x.rows.filter((r) => time(r.ts) >= day.from).length, 0) } : gap(tr.file, tr.why, tr.pending),
      faults: fl.ok
        ? (() => {
            const logged = fl.causes.flatMap((c) => c.faults).filter((x) => x.date === day.date);
            return { ok: true, value: { changed: logged.filter((x) => x.change).length, logged: logged.length } };
          })()
        : gap(fl.file, fl.why),
      hypotheses: o.measure ? hypothesesOf(s.measure as Ran, measureFile) : gap(measureFile, "names no measure command for this kitchen"),
    };
  };

  const module = defineModule({
    id: "now",
    title: "Now",
    icon: Gauge,
    summary: "The chef's four questions on one screen: what needs you, how each cook is doing, what the lanes said of each plate, and what changed today.",
    sources,
    tick: 5_000,
    // derive runs on the server only, so the browser build leaves the card and trail readers out of the page's JS.
    derive:
      typeof window === "undefined"
        ? (s): Now => derive(s as Record<string, unknown>)
        : () => {
            throw new Error("now: a derive ran in the browser");
          },
    badge: (s) => (s.needs.ok ? s.needs.value.length || null : s.needs.pending ? null : "missing"),
    tile: (s) =>
      s.needs.ok
        ? { label: "Needs you", value: s.needs.value.length, tone: s.needs.value.length ? "warn" : "ok" }
        : { label: "Needs you", value: s.needs.pending ? "…" : "missing", tone: s.needs.pending ? "run" : "bad" },
    text: (s) => {
      const gapRow = (what: string, g: Gap) => [[what, g.pending ? "reading" : "missing", g.file, g.why]];
      return [
        ...(s.needs.ok ? (s.needs.value.length ? s.needs.value.map((n) => ["needs you", n.id, n.title, n.ask]) : [["needs you", "nothing"]]) : gapRow("needs you", s.needs)),
        ...(s.cooks.ok ? s.cooks.value.map((c) => ["cook", c.name, c.state, c.since === null ? "" : `${age(s.at - c.since)} ago`, c.doing ?? ""]) : gapRow("cooks", s.cooks)),
        ...(s.plates.ok ? s.plates.value.map((p) => ["plate", p.slice, p.verdict, p.commit ?? "", p.from]) : gapRow("plates", s.plates)),
        s.decisions.ok ? ["today", "decisions", String(s.decisions.value)] : ["today", "decisions", "missing", s.decisions.file],
        s.faults.ok ? ["today", "faults changed", `${s.faults.value.changed} of ${s.faults.value.logged}`] : ["today", "faults changed", "missing", s.faults.file],
        ...(s.hypotheses.ok
          ? s.hypotheses.value.measured
            ? s.hypotheses.value.rows.map((h) => ["hypothesis", h.label, h.before, h.after])
            : [["hypotheses", "not measured"]]
          : gapRow("hypotheses", s.hypotheses)),
      ];
    },
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
