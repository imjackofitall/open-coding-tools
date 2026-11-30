#!/usr/bin/env node
// Measures the kitchen wave by wave, from its own records: the order's trail, the fault log, the cooks' pass and
// stuck events, and git. It tests the coordinator's hypotheses (plans/kitchen-and-team-order.md, "The coordinator
// as an experiment"), so every number carries how it was counted and what it can't see.
//
//   node jstack/executive-chef/measure.ts [--order NAME] [--events DIR] [--json]
//
// Run from the kitchen's root. The trail and fault log come from kitchen.config [paths.shared] (`trail`, `faults`);
// --order picks <trail>/<NAME>.tsv when the trail folder holds more than one. Events default to
// .scratch/orchestration/events. Plain Node 24, no dependencies: measure() is pure over parsed records, and
// load() is the only part that reads files or runs git.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readRows } from "../trail/trail.ts";

export type Row = { ts: string; phase: string; decision: string; why: string; evidence: string; result: string };
/** A cook's last pass or stuck event: the file's key, its result, and the file's modified time in ms. */
export type Event = { key: string; result: string; at: number };
export type Fault = { id: string; source: string; cause: string };
export type Commit = { sha: string; at: number; subject: string; files: string[] };
export type Records = { rows: Row[]; events: Event[]; faults: Fault[]; commits: Commit[] };

export type Metrics = {
  lane_escapes: { escapes: number; plates: number; escaped: string[]; no_event: string[]; unnamed: number };
  wake_minutes: { median: number | null; max: number | null; answered: number; unanswered: string[] };
  coordinator_commits: { count: number; shas: string[]; cook: number; unattributed: number };
  dirty_checkout_faults: { count: number; ids: string[] };
  chef_corrections: { count: number; ids: string[] };
  faults_by_cause: Record<string, number>;
  faults_by_source: Record<string, number>;
};
export type Explain = Record<"lane_escapes" | "wake_minutes" | "coordinator_commits" | "faults", { how: string; cannot_see: string[] }>;
export type Report = {
  counts: { rows: number; events: number; faults: number; commits: number };
  waves: { wave: number; label: string; from: string | null; metrics: Metrics }[];
  metrics: Metrics;
  explain: Explain;
};

const DIRTY = "verified-in-dirty-checkout";
// Lane and open rows are about plates. A commit they name is a cook's; one named only by other phases is the coordinator's.
const COOK_PHASES: Record<string, true> = { lane: true, open: true };
const OWN_PATHS = /^(plans|work|\.scratch)\//;
const WAVE = /\bwave (\d+)\b/i;
// A slice or fault key as a whole word: V4, TR1, L-TR1, F15. "L-TR1" does not name TR1; "TR1's" does.
const KEY = /(?<![\w-])[A-Z][A-Z-]*\d+(?![\w-])/g;
// An abbreviated hash. One after "main " or "at " is the base a lane ran on, not a commit the row is about.
const HASH = /(?<!(?:main|at) )\b[0-9a-f]{7,40}\b/g;

const ms = (ts: string) => Date.parse(ts);
const round1 = (n: number) => Math.round(n * 10) / 10;
const keys = (text: string): string[] => text.match(KEY) ?? [];
const list = (xs: string[]) => xs.join(", ");

/** Waves start at the first `open` row whose decision or why says "wave N"; rows before the first are wave 0. */
export function waves(rows: Row[]): { wave: number; from: string | null }[] {
  const starts = new Map<number, string>();
  for (const r of rows) {
    const m = r.phase === "open" ? WAVE.exec(`${r.decision} ${r.why}`) : null;
    const n = m ? Number(m[1]) : 0;
    if (n > 0 && !starts.has(n)) starts.set(n, r.ts);
  }
  const named = [...starts].map(([wave, from]) => ({ wave, from })).sort((a, b) => ms(a.from) - ms(b.from));
  return [{ wave: 0, from: null }, ...named];
}

type Facts = {
  plates: { key: string; at: number; escaped: boolean }[];
  noEvent: { key: string; at: number }[];
  unnamed: { at: number }[];
  waits: { key: string; at: number; minutes: number | null }[];
  commits: { sha: string; at: number; owner: "coordinator" | "cook" | null }[];
  faults: { id: string; source: string; cause: string; at: number | null }[];
};

function gather(rows: Row[], rec: Records): Facts {
  // Trail times are to the second, so a row written in the same second as an event counts as after it.
  const after = (r: Row, at: number) => ms(r.ts) >= Math.floor(at / 1000) * 1000;
  const bad = rows.filter((r) => r.phase === "lane" && (r.result === "ISSUES" || r.result === "FAIL"));
  const passed = rec.events.filter((e) => e.result === "pass");
  const passKeys = new Set(passed.map((e) => e.key));

  const plates = passed.map((e) => ({ key: e.key, at: e.at, escaped: bad.some((r) => after(r, e.at) && keys(r.decision).includes(e.key)) }));
  const noEvent = bad.flatMap((r) => keys(r.decision).filter((k) => !passKeys.has(k)).map((key) => ({ key, at: ms(r.ts) })));
  const unnamed = bad.filter((r) => keys(r.decision).length === 0).map((r) => ({ at: ms(r.ts) }));
  const waits = rec.events.map((e) => {
    const r = rows.find((r) => after(r, e.at) && keys(`${r.decision}\n${r.why}`).includes(e.key));
    return { key: e.key, at: e.at, minutes: r ? round1(Math.max(0, ms(r.ts) - e.at) / 60000) : null };
  });

  const first = rows.length ? ms(rows[0].ts) : Infinity;
  const inScope = rec.commits.filter((c) => c.at >= first && c.files.some((f) => !OWN_PATHS.test(f)));
  const namedBy = new Map<string, Set<"coordinator" | "cook">>();
  for (const r of rows) {
    for (const h of `${r.decision}\n${r.evidence}`.match(HASH) ?? []) {
      const c = inScope.find((c) => c.sha.startsWith(h));
      if (!c) continue;
      const set = namedBy.get(c.sha) ?? new Set();
      set.add(COOK_PHASES[r.phase] ? "cook" : "coordinator");
      namedBy.set(c.sha, set);
    }
  }
  const commits = inScope.map((c) => {
    const by = [...(namedBy.get(c.sha) ?? [])];
    return { sha: c.sha.slice(0, 7), at: c.at, owner: by.length === 1 ? by[0] : null };
  });

  const firstNamed = new Map<string, number>();
  for (const r of rows) for (const k of keys(`${r.decision}\n${r.why}\n${r.evidence}`)) if (!firstNamed.has(k)) firstNamed.set(k, ms(r.ts));
  const faults = rec.faults.map((f) => ({ ...f, at: firstNamed.get(f.id) ?? null }));

  return { plates, noEvent, unnamed, waits, commits, faults };
}

function tally(xs: string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
}

function median(sorted: number[]): number | null {
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return round1(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
}

function summarise(f: Facts, inWave: (at: number | null) => boolean): Metrics {
  const plates = f.plates.filter((p) => inWave(p.at));
  const waits = f.waits.filter((w) => inWave(w.at));
  const minutes = waits.flatMap((w) => (w.minutes === null ? [] : [w.minutes])).sort((a, b) => a - b);
  const commits = f.commits.filter((c) => inWave(c.at));
  const own = commits.filter((c) => c.owner === "coordinator");
  const faults = f.faults.filter((x) => inWave(x.at));
  const dirty = faults.filter((x) => x.cause === DIRTY);
  const chef = faults.filter((x) => x.source === "chef");
  return {
    lane_escapes: {
      escapes: plates.filter((p) => p.escaped).length,
      plates: plates.length,
      escaped: plates.filter((p) => p.escaped).map((p) => p.key),
      no_event: [...new Set(f.noEvent.filter((n) => inWave(n.at)).map((n) => n.key))],
      unnamed: f.unnamed.filter((u) => inWave(u.at)).length,
    },
    wake_minutes: {
      median: median(minutes),
      max: minutes.length ? minutes[minutes.length - 1] : null,
      answered: minutes.length,
      unanswered: waits.filter((w) => w.minutes === null).map((w) => w.key),
    },
    coordinator_commits: {
      count: own.length,
      shas: own.map((c) => c.sha),
      cook: commits.filter((c) => c.owner === "cook").length,
      unattributed: commits.filter((c) => c.owner === null).length,
    },
    dirty_checkout_faults: { count: dirty.length, ids: dirty.map((x) => x.id) },
    chef_corrections: { count: chef.length, ids: chef.map((x) => x.id) },
    faults_by_cause: tally(faults.map((x) => x.cause)),
    faults_by_source: tally(faults.map((x) => x.source)),
  };
}

function explain(f: Facts, all: Metrics): Explain {
  const esc = all.lane_escapes;
  const wake = all.wake_minutes;
  const cc = all.coordinator_commits;
  const unplaced = f.faults.filter((x) => x.at === null).map((x) => x.id);
  return {
    lane_escapes: {
      how: "A plate is a slice whose event file says pass. It escaped when a lane row at or after that event names the slice in its decision with result ISSUES or FAIL. Placed in the wave of its event.",
      cannot_see: [
        "An event file holds a slice's last event only, so an earlier pass that escaped and was redone is gone.",
        "A plate no lane ever ran on counts as clean.",
        ...(esc.no_event.length ? [`${list(esc.no_event)}: ISSUES or FAIL lane rows with no pass event, so whether the cook's own check passed is not in the records. Not counted.`] : []),
        ...(esc.unnamed ? [`${esc.unnamed} ISSUES or FAIL lane row(s) name no slice in their decision, so they tie to no plate. Not counted.`] : []),
      ],
    },
    wake_minutes: {
      how: "For each event file (pass or stuck), minutes from its modified time to the first trail row at or after it whose decision or why names the slice. Median and max over the events with such a row; placed in the event's wave.",
      cannot_see: [
        "The modified time is the last write: a slice's later event replaces its earlier one, and copying or touching the folder moves it.",
        "Trail times are to the second. The row may be any decision about the slice (opening its lane cook, a lane result), not only its lane row.",
        ...(wake.unanswered.length ? [`${list(wake.unanswered)}: no row names the slice after its event yet, so the wait so far is left out of the median and max.`] : []),
      ],
    },
    coordinator_commits: {
      how: "Commits since the trail's first row, not merges, that touch a path outside plans/, work/ and .scratch/, in the wave of their commit time. One is the coordinator's when only rows outside the lane and open phases name it by hash, in decision or evidence; a hash after \"main \" or \"at \" is the base a lane ran on and names nothing.",
      cannot_see: [
        "The coordinator and the cooks commit as the same git author, and a row names a commit only when its writer typed the hash.",
        ...(cc.unattributed ? [`${cc.unattributed} of ${f.commits.length} such commits are named by no row, or by both a lane or open row and another, so whose they are can't be told apart. They are counted as neither; the coordinator's count is a floor.`] : []),
      ],
    },
    faults: {
      how: `Rows of the fault log. dirty_checkout_faults: cause ${DIRTY}. chef_corrections: source chef. Overall counts every row; a wave counts the faults whose id the trail first names in that wave.`,
      cannot_see: [
        "The log is written by the coordinator: a fault nobody logged is not here, and one correction may be logged as several rows or several as one.",
        "Fault ids share the shape of slice names, so a row naming a slice called F1 places fault F1.",
        ...(unplaced.length ? [`${list(unplaced)}: named by no trail row, and the log has a date, not a time, so they count overall but in no wave.`] : []),
      ],
    },
  };
}

export function measure(rec: Records): Report {
  const rows = [...rec.rows].sort((a, b) => ms(a.ts) - ms(b.ts));
  const facts = gather(rows, rec);
  const ws = waves(rows);
  const first = ws[1]?.wave;
  const per = ws.map((w, i) => {
    const lo = w.from === null ? -Infinity : ms(w.from);
    const next = ws[i + 1]?.from;
    const hi = next ? ms(next) : Infinity;
    const label = w.wave ? `wave ${w.wave}` : first ? `before wave ${first}` : "whole trail";
    return { wave: w.wave, label, from: w.from, metrics: summarise(facts, (at) => at !== null && at >= lo && at < hi) };
  });
  const metrics = summarise(facts, () => true);
  return {
    counts: { rows: rows.length, events: rec.events.length, faults: rec.faults.length, commits: facts.commits.length },
    waves: per,
    metrics,
    explain: explain(facts, metrics),
  };
}

export function render(r: Report, source: string): string {
  const cells = (label: string, from: string | null, m: Metrics) => {
    const w = m.wake_minutes;
    const c = m.coordinator_commits;
    return [
      label,
      from ? from.slice(0, 16).replace("T", " ") : "-",
      `${m.lane_escapes.escapes} of ${m.lane_escapes.plates}`,
      w.answered ? `${w.median} / ${w.max} (${w.answered})` : "-",
      `${c.count} (${c.unattributed} unknown)`,
      String(m.dirty_checkout_faults.count),
      String(m.chef_corrections.count),
    ];
  };
  const table = [
    ["wave", "from (UTC)", "lane escapes", "wake min median / max (n)", "coordinator commits", "dirty-checkout faults", "chef corrections"],
    ...r.waves.map((w) => cells(w.label, w.from, w.metrics)),
    cells("overall", null, r.metrics),
  ];
  const widths = table[0].map((_, i) => Math.max(...table.map((row) => row[i].length)));
  const pairs = (o: Record<string, number>) => Object.entries(o).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  const out = [
    `${source}: ${r.counts.rows} trail rows, ${r.counts.events} events, ${r.counts.faults} faults, ${r.counts.commits} commits outside plans/, work/ and .scratch/`,
    "",
    ...table.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()),
    "",
    `faults by cause: ${pairs(r.metrics.faults_by_cause)}`,
    `faults by source: ${pairs(r.metrics.faults_by_source)}`,
  ];
  for (const [name, e] of Object.entries(r.explain)) out.push("", `${name}: ${e.how}`, ...e.cannot_see.map((s) => `  can't see: ${s}`));
  return `${out.join("\n")}\n`;
}

// ---- Parsing: text in, records out. Pure.

/** kitchen.config's [paths.shared]: `key = "path"` lines only. Anything else in that table fails, naming the line. */
export function sharedPaths(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let shared = false;
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      shared = /^\[\s*paths\.shared\s*\]\s*(#.*)?$/.test(line);
      continue;
    }
    if (!shared) continue;
    const m = /^([A-Za-z0-9_-]+)\s*=\s*"([^"\\]*)"\s*(#.*)?$/.exec(line);
    if (!m) throw new Error(`kitchen.config line ${i + 1}: [paths.shared] holds only key = "path" lines`);
    out[m[1]] = m[2];
  }
  return out;
}

/** The fault log: a TSV whose header names at least id, source and cause. */
export function parseFaults(text: string, file: string): Fault[] {
  const [head, ...lines] = text.split("\n").filter(Boolean);
  const cols = (head ?? "").split("\t");
  const at = (name: string) => {
    const i = cols.indexOf(name);
    if (i < 0) throw new Error(`${file}: the header has no ${name} column`);
    return i;
  };
  const [id, source, cause] = [at("id"), at("source"), at("cause")];
  return lines.map((l) => {
    const v = l.split("\t");
    return { id: v[id] ?? "", source: v[source] ?? "", cause: v[cause] ?? "" };
  });
}

/** `git log --format=%x1e%H%x09%cI%x09%s --name-only` output. */
export function parseLog(text: string): Commit[] {
  return text
    .split("\x1e")
    .filter((chunk) => chunk.trim())
    .map((chunk) => {
      const [head, ...files] = chunk.split("\n");
      const [sha, date, ...subject] = head.split("\t");
      return { sha, at: ms(date), subject: subject.join("\t"), files: files.filter(Boolean) };
    });
}

// ---- The edge: files and git.

function trailFile(dir: string, order: string | undefined): string {
  if (order) return path.join(dir, `${order}.tsv`);
  const tsvs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".tsv")).sort() : [];
  if (tsvs.length === 1) return path.join(dir, tsvs[0]);
  throw new Error(tsvs.length ? `${dir} holds ${tsvs.length} orders; name one with --order (${tsvs.map((f) => f.slice(0, -4)).join(", ")})` : `${dir} holds no trail .tsv`);
}

export type Loaded = { records: Records; source: string };

export function load(root: string, opts: { order?: string; events: string }): Loaded {
  const config = path.join(root, "kitchen.config");
  if (!fs.existsSync(config)) throw new Error(`no kitchen.config in ${root}: run from the kitchen's root`);
  const shared = sharedPaths(fs.readFileSync(config, "utf8"));
  for (const k of ["trail", "faults"]) if (!shared[k]) throw new Error(`kitchen.config [paths.shared] names no ${k}`);

  const source = trailFile(path.join(root, shared.trail), opts.order);
  if (!fs.existsSync(source)) throw new Error(`no trail at ${source}`);
  const rows = readRows(source) as Row[];
  const faults = parseFaults(fs.readFileSync(path.join(root, shared.faults), "utf8"), shared.faults);

  const dir = path.join(root, opts.events);
  const events = (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : []).map((f) => {
    const file = path.join(dir, f);
    let json: { key?: unknown; result?: unknown };
    try {
      json = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`${file} is not JSON: ${(e as Error).message}`);
    }
    return { key: typeof json.key === "string" ? json.key : f.slice(0, -5), result: String(json.result), at: fs.statSync(file).mtimeMs };
  });

  const since = rows.length ? [`--since=${rows.reduce((a, r) => (ms(r.ts) < ms(a) ? r.ts : a), rows[0].ts)}`] : [];
  const log = rows.length
    ? execFileSync("git", ["-c", "core.quotePath=false", "log", "--no-merges", ...since, "--format=%x1e%H%x09%cI%x09%s", "--name-only"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      })
    : "";
  return { records: { rows, events, faults, commits: parseLog(log) }, source: path.relative(root, source) };
}

function main(argv: string[]) {
  let values: { order?: string; events?: string; json?: boolean };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { order: { type: "string" }, events: { type: "string" }, json: { type: "boolean" } },
      strict: true,
    }));
  } catch (e) {
    console.error(`usage: measure.ts [--order NAME] [--events DIR] [--json]\nmeasure.ts: error: ${(e as Error).message}`);
    process.exit(2);
  }
  let loaded: Loaded;
  try {
    loaded = load(process.cwd(), { order: values.order, events: values.events ?? ".scratch/orchestration/events" });
  } catch (e) {
    console.error(`measure: ${(e as Error).message}`);
    process.exit(1);
  }
  const report = measure(loaded.records);
  process.stdout.write(values.json ? `${JSON.stringify({ source: loaded.source, ...report }, null, 2)}\n` : render(report, loaded.source));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
