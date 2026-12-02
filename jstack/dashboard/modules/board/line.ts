// The kitchen line beside the board: how each cook is doing, what the lanes said of each plate, and what changed
// today. Read from the kitchen's own records (the cooks' to-do lists, their pass events, the lanes' verdict files,
// the trail, the fault log and measure.ts); it changes nothing. Moved here from the first screen that came before
// the board (DB1's `now` module), so the chef's four answers sit on the board's one screen.
//
// Requirement: BOARD-2 Each cook shows its state: working, stuck, idle, done, ended or failed
// Every to-do list SHALL show as a cook with its in-progress task. A cook whose pass event exists, or whose every
// task is done, is done. One with no pass event and no list or event change for over 10 minutes is stuck, and
// after an hour it has ended: a cook that ended MUST NOT read as stuck. A role named without a digit, such as the
// coordinator, is idle instead of either. A list written by hand with `items` in place of `tasks` reads the same.
// A stuck event is stuck until the list is written after it (a fresh cook took the station over), or until an hour
// passes with no change: the cook has retired, and it has ended. Any other cook is working.
// Scenario: WHEN a cook's list changed 30 minutes ago and it has no pass event THEN it is stuck for 30 min.
// Scenario: WHEN a cook's list changed 3 hours ago with a task still in progress THEN it has ended, not stuck.
// Scenario: WHEN a cook's stuck event is 2 hours old and its list is older THEN it has ended, not stuck.
// Relied on: BOARD-2 a cook is done by its pass event or its list, stuck when quiet over 10 minutes, ended after an hour
//
// Requirement: BOARD-3 Each slice shows its latest lane verdict and commit
// The board SHALL show one plate per slice a lane judged: the first line of the lane's verdict.md when there is
// one, else the newest lane row in the trail that names the slice (in its slice column, or first in its
// decision), with its PASS, ISSUES or BLOCKED and the commit it names. A verdict.md that lane rows cite in their
// evidence is the verdict of the slices those rows name. ISSUES and BLOCKED come first.
// Scenario: WHEN a slice has a PASS row, a later ISSUES row and a verdict.md saying ISSUES c539697 THEN it shows ISSUES c539697.
// Scenario: WHEN lane rows for GT1 and DF1 cite lanes/batch1/verdict.md saying PASS 20e70fb THEN GT1 and DF1 each show PASS 20e70fb.
// Relied on: BOARD-3 one plate per slice: its verdict file, else its newest lane row, trouble first
//
// Requirement: BOARD-8 Cooks and plates are named in plain words, codes after
// Each cook and each plate SHALL be named by its slice brief's title (line 1 of `<briefs>/<slice>.md`, with the
// code that leads it taken off, the slice's or its card's); a plate with no brief by its newest lane row's words.
// Only a cook or plate with neither MAY have no title, and the panel then says so in words. Its slice code and
// commit come after, never on its first line.
// Scenario: WHEN KB1.md starts "# KB1: the kanban board" THEN cook KB1 reads "The kanban board".
// Scenario: WHEN KT1.md starts "# KT-1: The kitchen display" THEN cook KT1 reads "The kitchen display".
// Relied on: BOARD-8 names each cook and plate by its brief's title, else its lane row's words, else its code
//
// Requirement: BOARD-4 Today's numbers count today only, and say when they cannot
// The board SHALL count the trail's decisions made today, the faults logged today that name a kitchen change,
// and show each hypothesis number before and after (measure.ts's first and last wave). With one wave the
// hypotheses MUST read not measured; a source it cannot read MUST show as Missing, never as zero.
// Relied on: BOARD-4 counts today's decisions and changed faults, and hypotheses before and after
import type { SharedPaths } from "../../core/config";
import type { CommandSpec, Ran, Read, SourceSpec } from "../../core/contract";
import { age, findJson, found, parseTodos, type TodoList } from "../agents";
import { faults, type Faults } from "../faults";
import { trail, type Trail } from "../trail";

export type LineOptions = {
  /** kitchen.config's [paths.shared]: trail, faults and todos. */
  shared: Read<SharedPaths>;
  /** Where cooks' pass events land, one `<slice>.json` each. */
  events: string;
  /** Where lane cooks write `<slice>/verdict.md`. */
  lanes: string;
  /** Where slice briefs live, `<slice>.md`, line 1 the brief's title: the cooks' and plates' plain words. */
  briefs: string;
  /** The command that prints measure.ts's JSON, run from the repo root; null when the kitchen has none. */
  measure: readonly string[] | null;
};

/** Missing, or still reading. */
export type Gap = { ok: false; pending: boolean; file: string; why: string };
export type Part<T> = { ok: true; value: T } | Gap;

export type CookState = "working" | "idle" | "stuck" | "done" | "ended" | "failed";
/** `since`: the list's or event's last change, ms; `doing`: the task in progress; `title`: its brief's, in words. */
export type Cook = { name: string; title: string | null; state: CookState; since: number | null; doing: string | null; done: number; total: number; note?: string };
export type Verdict = "PASS" | "ISSUES" | "BLOCKED";
/** `at`: the trail row's time, null for a verdict file with no row. `from`: the file it came from. `title`: what the
 *  plate is, in words. */
export type Plate = { slice: string; title: string | null; verdict: Verdict; commit: string | null; at: string | null; from: string };
export type Measure = { label: string; before: string; after: string };
export type Hypotheses = { measured: boolean; from: string; to: string; rows: Measure[] };

export type Line = {
  cooks: Part<Cook[]>;
  plates: Part<Plate[]>;
  decisions: Part<number>;
  faults: Part<{ changed: number; logged: number }>;
  hypotheses: Part<Hypotheses>;
};

const QUIET = 10 * 60_000;
// omp rewrites a cook's list on every task it starts or finishes, so an hour with no change is a session that
// has gone, not one that is stuck on a task.
const ENDED = 60 * 60_000;
/** A slice ID as the trail writes it first in a decision: V4, TR1, L-TR1, DB1b. */
const SLICE = /^([A-Z][A-Z0-9-]*\d[A-Za-z0-9]*)(?=[\s:(]|$)/;
/** A short or full commit hash: hex with a letter and a digit, so a number or a word is not one. */
const COMMIT = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;
const TROUBLE: Record<Verdict, number> = { BLOCKED: 0, ISSUES: 0, PASS: 1 };
const COOK_RANK: Record<CookState, number> = { failed: 0, stuck: 0, working: 1, idle: 2, done: 3, ended: 4 };

export const gap = (file: string, why: string, pending = false): Gap => ({ ok: false, pending, file, why });
const time = (ts: string | null) => (ts && Date.parse(ts)) || -Infinity;
/** Local midnight of `now`, and its date as the fault log writes it. */
function today(now: number) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return { from: d.getTime(), date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` };
}

export type Event = { key: string; at: number; result: string | null };

/** The events command's output: one JSON object per line. */
export function parseEvents(stdout: string): Event[] {
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Event);
}

/** Each to-do list as a cook, named by its brief's title when `titles` has one. Pure. */
export function cooksOf(lists: readonly TodoList[], events: readonly Event[], now: number, titles: ReadonlyMap<string, string> = new Map()): Cook[] {
  const ev = new Map(events.map((e) => [e.key, e]));
  const cooks = lists.map((l): Cook => {
    const e = ev.get(l.name);
    const since = Math.max(l.at ?? -Infinity, e?.at ?? -Infinity);
    const last = Number.isFinite(since) ? since : null;
    const live = l.tasks.filter((t) => t.status !== "abandoned");
    const done = live.filter((t) => t.status === "completed").length;
    const base = { name: l.name, title: titles.get(l.name) ?? null, since: last, doing: l.tasks.find((t) => t.status === "in_progress")?.content ?? null, done, total: live.length };
    if (l.problem) return { ...base, state: "failed", note: l.problem };
    if (e?.result === "pass" || (live.length > 0 && done === live.length)) return { ...base, state: "done" };
    const quiet = last === null ? Infinity : now - last;
    // A stuck event is stale once the list is written after it: a fresh cook has taken the station over.
    const stuck = e?.result === "stuck" && e.at >= (l.at ?? -Infinity);
    if (!stuck && quiet <= QUIET) return { ...base, state: "working" };
    if (!/\d/.test(l.name)) return { ...base, state: "idle" };
    // An hour with no change ends a cook even after a stuck event: a retired cook never reads as stuck.
    return { ...base, state: quiet > ENDED ? "ended" : "stuck" };
  });
  return cooks.sort((a, b) => COOK_RANK[a.state] - COOK_RANK[b.state] || a.name.localeCompare(b.name));
}

/** Words with a capital first letter. */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The briefs command's output, `<dir>/<slice>.md\0<line 1>` per line, as each slice's title in words: the heading
 *  marks and a leading code taken off, "<code>:" or "Slice <code>:", where a code is one word with a digit in it.
 *  So "KB1: ", and "KT-1: " in KT1.md or phone-push.md, as a card's slice brief starts with the card's id. Pure. */
export function parseBriefs(stdout: string): Map<string, string> {
  const titles = new Map<string, string>();
  for (const out of stdout.split("\n")) {
    const at = out.indexOf("\0");
    if (at < 0) continue;
    const slice = out.slice(0, at).split("/").at(-1)!.replace(/\.md$/, "");
    const words = out.slice(at + 1).replace(/^#+\s*/, "").replace(/^(?:Slice\s+)?(?=[\w-]*\d)[A-Za-z][\w-]*:/, "").trim();
    if (words) titles.set(slice, sentence(words));
  }
  return titles;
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
    else plates.push({ slice: file.split("/").at(-2)!, title: null, verdict: m[1] as Verdict, commit: m[2] ?? null, at: null, from: file });
  }
  return { plates, problems };
}

/** One plate per slice: its verdict file, else its newest lane row. A verdict file that lane rows cite is the
 *  verdict of the slices they name. Each named by its brief's title, else its newest row's words. Trouble first,
 *  then newest. Pure. */
export function platesOf(t: Extract<Trail, { ok: true }>, files: readonly Plate[], titles: ReadonlyMap<string, string> = new Map()): Plate[] {
  const by = new Map<string, Plate>();
  const lane = t.orders.flatMap((o) => o.rows.filter((r) => r.phase === "lane").map((r) => ({ o, r, slice: r.slice || SLICE.exec(r.decision)?.[1] })));
  for (const { o, r, slice } of lane) {
    if (!slice || !Object.hasOwn(TROUBLE, r.result)) continue;
    const had = by.get(slice);
    if (had && time(had.at) >= time(r.ts)) continue;
    const commit = COMMIT.exec(r.decision)?.[0] ?? COMMIT.exec(r.evidence)?.[0] ?? null;
    // An older row writes its slice first in the decision; its words are the rest.
    const words = r.slice ? r.decision : r.decision.slice(slice.length).replace(/^[\s:]+/, "");
    by.set(slice, { slice, title: words ? sentence(words) : null, verdict: r.result as Verdict, commit, at: r.ts, from: `${o.file}:${r.line}` });
  }
  for (const f of files) {
    const cited = [...new Set(lane.filter((x) => x.slice && x.r.evidence.includes(f.from)).map((x) => x.slice!))];
    for (const slice of cited.length ? cited : [f.slice]) by.set(slice, { ...f, slice, title: by.get(slice)?.title ?? null, at: by.get(slice)?.at ?? null });
  }
  return [...by.values()]
    .map((p) => ({ ...p, title: titles.get(p.slice) ?? p.title }))
    .sort((a, b) => TROUBLE[a.verdict] - TROUBLE[b.verdict] || time(b.at) - time(a.at) || a.slice.localeCompare(b.slice));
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
  if (!/^[\w.][\w./-]*$/.test(d) || d.split("/").includes("..")) throw new Error(`board: the ${what} folder must be inside the repo, got ${dir}`);
  return d;
}

// Prints each event file's name, modified time and result as a JSON line. find cannot print a modified time the
// same way on macOS and Linux, and node is the display's own runtime.
const EVENTS_JS = `const fs=require("node:fs"),d=process.argv[1];for(const f of fs.readdirSync(d).sort())if(f.endsWith(".json")){const p=d+"/"+f;let r=null;try{r=JSON.parse(fs.readFileSync(p,"utf8")).result??null}catch{}console.log(JSON.stringify({key:f.slice(0,-5),at:fs.statSync(p).mtimeMs,result:r}))}`;

/** The line's commands, sources and derive. Register the commands in run's allowlist. */
export function line(o: LineOptions) {
  const t = trail(o.shared, null);
  const f = faults(o.shared);
  const todos = inside((o.shared.ok && o.shared.value.todos) || "work/todos", "to-do");
  const events = inside(o.events, "events");
  const lanes = inside(o.lanes, "lanes");
  const briefs = inside(o.briefs, "briefs");
  const commands: Record<string, CommandSpec> = {
    ...t.commands,
    "agents-todos": findJson(todos),
    "board-events": { argv: ["node", "-e", EVENTS_JS, events], ttl: 5_000 },
    "board-lanes": { argv: ["find", lanes, "-mindepth", "2", "-maxdepth", "2", "-name", "verdict.md", "-exec", "grep", "-H", "--null", "-m", "1", "", "{}", "+"], ttl: 5_000 },
    "board-briefs": { argv: ["find", briefs, "-maxdepth", "1", "-name", "*.md", "-exec", "grep", "-H", "--null", "-m", "1", "", "{}", "+"], ttl: 30_000 },
    ...(o.measure && { "board-measure": { argv: o.measure, ttl: 60_000 } }),
  };
  const sources: Record<string, SourceSpec> = {
    ...t.module.sources,
    ...f.sources,
    todos: { kind: "command", name: "agents-todos" },
    events: { kind: "command", name: "board-events" },
    lanes: { kind: "command", name: "board-lanes" },
    briefs: { kind: "command", name: "board-briefs" },
    ...(o.measure && { measure: { kind: "command", name: "board-measure" } }),
  };
  const measureFile = o.measure ? o.measure.join(" ") : "dash.config.ts";

  const derive = (s: Record<string, unknown>, at: number): Line => {
    const day = today(at);
    const tr = t.module.derive({ trail: s.trail } as never);
    const fl: Faults = f.derive({ log: s.log } as never);
    const td = found(s.todos as Ran, todos);
    const ev = found(s.events as Ran, events);
    const ln = found(s.lanes as Ran, lanes);
    const br = found(s.briefs as Ran, briefs);
    const titles = parseBriefs(br.stdout);
    const verdicts = parseVerdicts(ln.stdout);
    const missing = [...td.missing, ...ev.missing, ...br.missing][0];
    const unread = ln.missing[0] ?? br.missing[0] ?? verdicts.problems[0];
    return {
      cooks: td.pending || ev.pending || br.pending ? gap(`${todos}/`, "Reading…", true) : missing ? gap(missing.file, missing.why) : { ok: true, value: cooksOf(parseTodos(td.stdout, todos), parseEvents(ev.stdout), at, titles) },
      plates: !tr.ok
        ? gap(tr.file, tr.why, tr.pending)
        : ln.pending || br.pending
          ? gap(`${lanes}/`, "Reading…", true)
          : unread
            ? gap(unread.file, unread.why)
            : { ok: true, value: platesOf(tr, verdicts.plates, titles) },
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
  return { commands, sources, derive };
}

/** The CLI's rows for the line: one per cook, plate and number. */
export function lineText(l: Line, at: number): string[][] {
  const gapRow = (what: string, g: Gap) => [[what, g.pending ? "reading" : "missing", g.file, g.why]];
  return [
    ...(l.cooks.ok ? l.cooks.value.map((c) => ["cook", c.name, c.title ?? "", c.state, c.since === null ? "" : `${age(at - c.since)} ago`, c.doing ?? ""]) : gapRow("cooks", l.cooks)),
    ...(l.plates.ok ? l.plates.value.map((p) => ["plate", p.slice, p.title ?? "", p.verdict, p.commit ?? "", p.from]) : gapRow("plates", l.plates)),
    l.decisions.ok ? ["today", "decisions", String(l.decisions.value)] : ["today", "decisions", "missing", l.decisions.file],
    l.faults.ok ? ["today", "faults changed", `${l.faults.value.changed} of ${l.faults.value.logged}`] : ["today", "faults changed", "missing", l.faults.file],
    ...(l.hypotheses.ok
      ? l.hypotheses.value.measured
        ? l.hypotheses.value.rows.map((h) => ["hypothesis", h.label, h.before, h.after])
        : [["hypotheses", "not measured"]]
      : gapRow("hypotheses", l.hypotheses)),
  ];
}
