#!/usr/bin/env node
// Measures the kitchen wave by wave, from its own records: the order's trail, the fault log, the cooks' pass and
// stuck events, and git. It tests the coordinator's hypotheses (plans/kitchen-and-team-order.md, "The coordinator
// as an experiment"), so every number carries how it was counted and what it can't see.
//
//   node jstack/executive-chef/measure.ts [--order NAME] [--events DIR] [--json]
//
// Run from the kitchen's root. The trail and fault log come from kitchen.config [paths.shared] (`trail`, `faults`);
// --order picks <trail>/<NAME>.tsv when the trail folder holds more than one. Events default to $COOK_ORCH/events,
// the main checkout's, so a run from a station counts the kitchen's events, not the station's empty folder; with
// no COOK_ORCH, to .scratch/orchestration/events. Plain Node 24, no dependencies: measure() is pure over parsed
// records, and load() is the only part that reads files or runs git.
//
// Requirement: MEASURE-1 The report names all six hypotheses, each with its number and the records it read
// `measure.ts --json` SHALL hold one entry for each of the plan's six hypotheses, H1 to H6, in order: its claim, its
// metric, what refutes it, its number overall and per wave, and each record it counted (trail, events, fault log,
// git) with how many it read and where from. A number MAY be null only when the records cannot give one, and its
// text then says why (a range of commits, no event answered yet).
// Scenario: WHEN measure.ts --json runs on a kitchen THEN H1 to H6 each carry a number or a reason, and the files they read.
// Relied on: MEASURE-1 --json reports all six hypotheses, each with its number and the records it read
//
// Requirement: MEASURE-2 A hypothesis counts only causes the fault log may hold
// A fault metric SHALL count causes on the faults module's list (CAUSES), so it can move: a cause off that list is
// never filed, and a metric on it reads 0 whatever happens. Shared-checkout faults (H5) are filed as
// two-on-one-thing; verified-in-dirty-checkout, the cause before that list, still counts for older logs. Approval
// prompts (H2) are filed as cost-the-chef-attention.
// Scenario: WHEN the log files a shared checkout as two-on-one-thing and a prompt as cost-the-chef-attention THEN H5 and H2 count them.
// Relied on: MEASURE-2 shared-checkout and chef-attention faults count the causes the fault log files them under
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { isMain } from "../cli/entry.ts";
import { readRows } from "../trail/trail.ts";

/** `slice` is the trail's slice column, "" when the decision is about none; a row written before that column has none. */
export type Row = { ts: string; phase: string; decision: string; why: string; evidence: string; result: string; slice?: string };
/** A cook's last pass or stuck event: the file's key, its result, and the file's modified time in ms. */
export type Event = { key: string; result: string; at: number };
export type Fault = { id: string; source: string; cause: string };
export type Commit = { sha: string; at: number; subject: string; files: string[] };
/** `ledgers`: repo-relative paths of the order's trail folder and fault log, which only the executive chef writes. */
export type Records = { rows: Row[]; events: Event[]; faults: Fault[]; commits: Commit[]; ledgers: string[] };

export type Metrics = {
  lane_escapes: { escapes: number; plates: number; escaped: string[]; unlaned: string[]; no_event: string[]; unnamed: number };
  wake_minutes: { median: number | null; max: number | null; answered: number; unanswered: string[] };
  /** count is null while any commit is unattributed: the coordinator made between at_least and at_most. */
  coordinator_commits: { count: number | null; at_least: number; at_most: number; shas: string[]; cook: number; unattributed: number };
  /** H5: causes in SHARED. The field keeps its first name, which the display reads. */
  dirty_checkout_faults: { count: number; ids: string[] };
  /** H2: faults filed as cost-the-chef-attention, the only record of a prompt the chef saw. */
  chef_attention_faults: { count: number; ids: string[] };
  chef_corrections: { count: number; ids: string[] };
  faults_by_cause: Record<string, number>;
  faults_by_source: Record<string, number>;
};
export type Explain = Record<"lane_escapes" | "wake_minutes" | "coordinator_commits" | "faults", { how: string; cannot_see: string[] }>;
/** A record measure.ts reads: the order's trail, the cooks' event files, the fault log, git's commits. */
export type Kind = "trail" | "events" | "faults" | "git";
/** One of the plan's hypotheses. `number` is null only when the records give none; `text` then says why. */
export type Hypothesis = {
  id: string;
  claim: string;
  metric: string;
  refuted_by: string;
  number: number | null;
  text: string;
  by_wave: { wave: number; number: number | null; text: string }[];
  read: { record: Kind; count: number }[];
};
export type Report = {
  counts: { rows: number; events: number; faults: number; commits: number };
  waves: { wave: number; label: string; from: string | null; metrics: Metrics }[];
  metrics: Metrics;
  hypotheses: Hypothesis[];
  explain: Explain;
};

// Fault causes, from the faults module's CAUSES (FAULTS-4). A shared checkout is two actors on one thing; the
// older log's own cause for it still counts.
const SHARED: Record<string, true> = { "two-on-one-thing": true, "verified-in-dirty-checkout": true };
const ATTENTION = "cost-the-chef-attention";

const BAD: Record<string, true> = { ISSUES: true, FAIL: true };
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
// A lane cook, L-<slice>, runs the lane on another cook's plate; it builds nothing, so it is never a plate.
const isLaneCook = (key: string) => key.startsWith("L-");
const plateKeys = (text: string) => [...new Set(keys(text).filter((k) => !isLaneCook(k)))];
// The plates a row names: its slice column, a lane cook's plate for L-<slice>. An older row without the column names
// them in its decision.
const named = (r: Row) => (r.slice === undefined ? plateKeys(r.decision) : r.slice ? [r.slice.replace(/^L-/, "")] : []);

// The plan's six hypotheses ("The coordinator as an experiment"), each read from one wave's metrics.
type Measured = { number: number | null; text: string };
const faultText = (f: { count: number; ids: string[] }): Measured => ({ number: f.count, text: f.count ? `${f.count}: ${list(f.ids)}` : "none" });
const HYPOTHESES: (Omit<Hypothesis, "number" | "text" | "by_wave" | "read"> & { read: Kind[]; of: (m: Metrics) => Measured })[] = [
  {
    id: "H1",
    claim: 'A neutral check plus the pass stops "done but not done"',
    metric: "lane escapes: plates whose own check passed but a clean lane failed",
    refuted_by: "any escape once stations and installed-checkout lanes exist",
    read: ["events", "trail"],
    of: ({ lane_escapes: e }) => ({ number: e.escapes, text: `${e.escapes} of ${e.plates} laned plates escaped` }),
  },
  {
    id: "H2",
    claim: "The cook overlay ends approval prompts",
    metric: `prompts and questions the chef saw: faults filed as ${ATTENTION}`,
    refuted_by: "any prompt from a cook under cook.yml",
    read: ["faults", "trail"],
    of: (m) => faultText(m.chef_attention_faults),
  },
  {
    id: "H3",
    claim: "Events wake the coordinator faster than timers",
    metric: "minutes from a cook's pass or stuck event to its lane row, median",
    refuted_by: "a median over 10 minutes",
    read: ["events", "trail"],
    of: ({ wake_minutes: w }) =>
      w.answered ? { number: w.median, text: `median ${w.median} min (max ${w.max}, n ${w.answered})` } : { number: null, text: "no event answered by a lane row yet" },
  },
  {
    id: "H4",
    claim: "Delegating lanes keeps the coordinator responsive",
    metric: "the coordinator's commits outside plans/, work/ and .scratch/",
    refuted_by: "any",
    read: ["git", "trail"],
    of: ({ coordinator_commits: c }) =>
      c.count === null
        ? { number: null, text: `${c.at_least} to ${c.at_most} of ${c.at_most + c.cook}: ${c.unattributed} commits no record attributes` }
        : { number: c.count, text: `${c.count} of ${c.count + c.cook} commits` },
  },
  {
    id: "H5",
    claim: "Stations end shared-checkout faults",
    metric: `faults filed as ${Object.keys(SHARED).join(" or ")}`,
    refuted_by: "any after ST1 lands",
    read: ["faults", "trail"],
    of: (m) => faultText(m.dirty_checkout_faults),
  },
  {
    id: "H6",
    claim: "The method makes the chef a chef, not a meat proxy",
    metric: "chef corrections: faults whose source is the chef",
    refuted_by: "not falling wave over wave",
    read: ["faults", "trail"],
    of: (m) => faultText(m.chef_corrections),
  },
];

/**
 * Wave 1 starts at the trail's first row: the plan's baseline is the order's first wave, work before the first
 * "wave N" row included. Wave N > 1 starts at the first `open` row whose decision or why says "wave N".
 */
export function waves(rows: Row[]): { wave: number; from: string | null }[] {
  const starts = new Map<number, string>();
  for (const r of rows) {
    const m = r.phase === "open" ? WAVE.exec(`${r.decision} ${r.why}`) : null;
    const n = m ? Number(m[1]) : 0;
    if (n > 1 && !starts.has(n)) starts.set(n, r.ts);
  }
  const named = [...starts].map(([wave, from]) => ({ wave, from })).sort((a, b) => ms(a.from) - ms(b.from));
  return [{ wave: 1, from: rows[0]?.ts ?? null }, ...named];
}

type Facts = {
  plates: { key: string; at: number; laned: boolean; escaped: boolean }[];
  noEvent: { key: string; at: number }[];
  unnamed: { at: number }[];
  tied: string[];
  waits: { key: string; at: number; minutes: number | null }[];
  commits: { sha: string; at: number; owner: "coordinator" | "cook" | null }[];
  faults: { id: string; source: string; cause: string; at: number; after: string | null; named: boolean }[];
};

function gather(rows: Row[], rec: Records): Facts {
  // Trail times are to the second, so a row written in the same second as an event counts as after it.
  const after = (r: Row, at: number) => ms(r.ts) >= Math.floor(at / 1000) * 1000;

  // The plates a lane row is about: those it names. An older row naming none is about the plate named by the other
  // lane rows of the same second, when that is exactly one: the coordinator wrote them in one call. A row with the
  // slice column left blank is about no plate.
  const lanes = rows.filter((r) => r.phase === "lane");
  const about = new Map<Row, string[]>();
  const tied: string[] = [];
  for (const r of lanes) {
    const own = named(r);
    if (own.length || r.slice !== undefined) {
      about.set(r, own);
      continue;
    }
    const peers = [...new Set(lanes.filter((p) => p !== r && ms(p.ts) === ms(r.ts)).flatMap(named))];
    about.set(r, peers.length === 1 ? peers : []);
    if (peers.length === 1 && BAD[r.result]) tied.push(peers[0]);
  }
  const laneOf = (r: Row, plate: string) => about.get(r)?.includes(plate) ?? false;

  const passed = rec.events.filter((e) => e.result === "pass");
  const passKeys = new Set(passed.map((e) => e.key));
  const plates = passed
    .filter((e) => !isLaneCook(e.key))
    .map((e) => {
      const found = lanes.filter((r) => after(r, e.at) && laneOf(r, e.key));
      return { key: e.key, at: e.at, laned: found.length > 0, escaped: found.some((r) => BAD[r.result]) };
    });
  const noEvent = new Map<string, number>();
  for (const r of lanes) for (const k of about.get(r)!) if (!passKeys.has(k) && !noEvent.has(k)) noEvent.set(k, ms(r.ts));
  const unnamed = lanes.filter((r) => BAD[r.result] && !about.get(r)!.length).map((r) => ({ at: ms(r.ts) }));

  // A slice's lane row answers its event; so does opening its lane cook. A lane cook's own event waits for its plate's lane row.
  const waits = rec.events.map((e) => {
    const plate = e.key.replace(/^L-/, "");
    const r = rows.find(
      (r) =>
        after(r, e.at) &&
        ((r.phase === "lane" && laneOf(r, plate)) ||
          (r.phase === "open" && (r.slice === undefined ? keys(r.decision).includes(`L-${plate}`) : r.slice === `L-${plate}`))),
    );
    return { key: e.key, at: e.at, minutes: r ? round1(Math.max(0, ms(r.ts) - e.at) / 60000) : null };
  });

  const first = rows.length ? ms(rows[0].ts) : Infinity;
  const inScope = rec.commits.filter((c) => c.at >= first && c.files.some((f) => !OWN_PATHS.test(f)));
  const namedBy = new Map<string, Set<"coordinator" | "cook">>();
  const mark = (sha: string, who: "coordinator" | "cook") => namedBy.set(sha, (namedBy.get(sha) ?? new Set()).add(who));
  for (const c of inScope) if (c.files.some((f) => rec.ledgers.some((p) => f === p || f.startsWith(`${p}/`)))) mark(c.sha, "coordinator");
  for (const r of rows) {
    for (const h of `${r.decision}\n${r.evidence}`.match(HASH) ?? []) {
      const c = inScope.find((c) => c.sha.startsWith(h));
      if (c) mark(c.sha, COOK_PHASES[r.phase] ? "cook" : "coordinator");
    }
  }
  const commits = inScope.map((c) => {
    const by = [...(namedBy.get(c.sha) ?? [])];
    return { sha: c.sha.slice(0, 7), at: c.at, owner: by.length === 1 ? by[0] : null };
  });

  // The fault log is append-only and dated, not timed: a fault the trail never names goes with the last one
  // logged before it that the trail does name, or into the first wave.
  const firstNamed = new Map<string, number>();
  for (const r of rows) for (const k of keys(`${r.decision}\n${r.why}\n${r.evidence}`)) if (!firstNamed.has(k)) firstNamed.set(k, ms(r.ts));
  let prev: { id: string | null; at: number } = { id: null, at: -Infinity };
  const faults = rec.faults.map((f) => {
    const at = firstNamed.get(f.id);
    if (at === undefined) return { ...f, at: prev.at, after: prev.id, named: false };
    prev = { id: f.id, at };
    return { ...f, at, after: null, named: true };
  });

  return { plates, noEvent: [...noEvent].map(([key, at]) => ({ key, at })), unnamed, tied, waits, commits, faults };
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

function summarise(f: Facts, inWave: (at: number) => boolean): Metrics {
  const plates = f.plates.filter((p) => inWave(p.at));
  const laned = plates.filter((p) => p.laned);
  const waits = f.waits.filter((w) => inWave(w.at));
  const minutes = waits.flatMap((w) => (w.minutes === null ? [] : [w.minutes])).sort((a, b) => a - b);
  const commits = f.commits.filter((c) => inWave(c.at));
  const own = commits.filter((c) => c.owner === "coordinator");
  const unknown = commits.filter((c) => c.owner === null).length;
  const faults = f.faults.filter((x) => inWave(x.at));
  const dirty = faults.filter((x) => SHARED[x.cause]);
  const attention = faults.filter((x) => x.cause === ATTENTION);
  const chef = faults.filter((x) => x.source === "chef");
  return {
    lane_escapes: {
      escapes: laned.filter((p) => p.escaped).length,
      plates: laned.length,
      escaped: laned.filter((p) => p.escaped).map((p) => p.key),
      unlaned: plates.filter((p) => !p.laned).map((p) => p.key),
      no_event: f.noEvent.filter((n) => inWave(n.at)).map((n) => n.key),
      unnamed: f.unnamed.filter((u) => inWave(u.at)).length,
    },
    wake_minutes: {
      median: median(minutes),
      max: minutes.length ? minutes[minutes.length - 1] : null,
      answered: minutes.length,
      unanswered: waits.filter((w) => w.minutes === null).map((w) => w.key),
    },
    coordinator_commits: {
      count: unknown ? null : own.length,
      at_least: own.length,
      at_most: own.length + unknown,
      shas: own.map((c) => c.sha),
      cook: commits.filter((c) => c.owner === "cook").length,
      unattributed: unknown,
    },
    dirty_checkout_faults: { count: dirty.length, ids: dirty.map((x) => x.id) },
    chef_attention_faults: { count: attention.length, ids: attention.map((x) => x.id) },
    chef_corrections: { count: chef.length, ids: chef.map((x) => x.id) },
    faults_by_cause: tally(faults.map((x) => x.cause)),
    faults_by_source: tally(faults.map((x) => x.source)),
  };
}

function explain(f: Facts, all: Metrics): Explain {
  const esc = all.lane_escapes;
  const wake = all.wake_minutes;
  const cc = all.coordinator_commits;
  const unknownShas = f.commits.filter((c) => c.owner === null).map((c) => c.sha);
  const unplaced = f.faults.filter((x) => !x.named).map((x) => `${x.id} (${x.after ? `with ${x.after}` : "first wave"})`);
  return {
    lane_escapes: {
      how: "A plate is a build slice whose event file says pass; a lane cook (L-*) builds nothing and is not one. Its lane is the lane rows at or after that event about it: rows whose slice column is it (L-<slice> counts as <slice>). An older row, written before the slice column, is about the slices its decision names, or, naming none, the one slice named by the lane rows of its second. It escaped when one of them says ISSUES or FAIL. Counted over plates with a lane; placed in the wave of the event.",
      cannot_see: [
        "An event file holds a slice's last event only, so an earlier pass that escaped and was redone is gone.",
        ...(esc.unlaned.length ? [`${list(esc.unlaned)}: passed, but no lane row yet. Not counted until one lands.`] : []),
        ...(f.tied.length ? [`${list(f.tied)}: an older ISSUES or FAIL lane row that names no slice, tied by its second; a row written in that second about another plate would tie wrongly.`] : []),
        ...(esc.no_event.length ? [`${list(esc.no_event)}: lane rows but no pass event, so whether the cook's own check passed is not in the records. Not counted.`] : []),
        ...(esc.unnamed ? [`${esc.unnamed} ISSUES or FAIL lane row(s) name no slice and tie to no single plate. Not counted.`] : []),
      ],
    },
    wake_minutes: {
      how: "For each event file (pass or stuck), minutes from its modified time to that slice's lane row: the first row at or after it that is a lane row about the slice (as for lane_escapes) or opens its lane cook L-<slice> (slice column L-<slice>, or in an older row, a decision naming it). A lane cook's own event waits for its plate's lane row. Median and max over the events with such a row; placed in the event's wave.",
      cannot_see: [
        "The modified time is the last write: a slice's later event replaces its earlier one, and copying or touching the folder moves it.",
        "Trail times are to the second. Rows about the slice that are not its lane (a reclaim, a research note) do not count as waking for it.",
        ...(wake.unanswered.length ? [`${list(wake.unanswered)}: no lane row yet, so the wait so far is left out of the median and max.`] : []),
      ],
    },
    coordinator_commits: {
      how: "Commits since the trail's first row, not merges, that touch a path outside plans/, work/ and .scratch/, in the wave of their commit time. A commit is the coordinator's when it writes the order's trail or fault log (the executive chef's own files), or when only rows outside the lane and open phases name it by hash; a cook's when only lane or open rows name it. A hash after \"main \" or \"at \" is the base a lane ran on and names nothing. While any commit is unknown the count is the range from the attributed floor to floor plus unknown, never a number.",
      cannot_see: [
        "The coordinator and the cooks commit as the same git author with no trailer, and a row names a commit only when its writer typed the hash.",
        "A cook that committed a trail row or fault log entry would count as the coordinator.",
        ...(cc.unattributed ? [`${list(unknownShas)}: named by no row and writing no ledger, or claimed by both sides, so whose they are is unknown. The coordinator made ${cc.at_least} to ${cc.at_most} of ${f.commits.length}.`] : []),
      ],
    },
    faults: {
      how: `Rows of the fault log. dirty_checkout_faults (H5): cause ${Object.keys(SHARED).join(" or ")}. chef_attention_faults (H2): cause ${ATTENTION}. chef_corrections (H6): source chef. Overall counts every row; a wave counts the faults whose id the trail first names in it, and a fault it never names goes with the last fault logged before it that it does name (the log is append-only).`,
      cannot_see: [
        "The log is written by the coordinator: a fault nobody logged is not here, and one correction may be logged as several rows or several as one.",
        "No record counts approval prompts: H2 sees a prompt only when it was logged as a fault.",
        "two-on-one-thing also files two cooks on one station or file, not only a shared checkout, so H5 counts those too.",
        "Fault ids share the shape of slice names, so a row naming a slice called F1 places fault F1.",
        ...(unplaced.length ? [`${list(unplaced)}: named by no trail row, and the log has a date, not a time, so each may belong to a later wave than the one it is counted in.`] : []),
      ],
    },
  };
}

export function measure(rec: Records): Report {
  const rows = [...rec.rows].sort((a, b) => ms(a.ts) - ms(b.ts));
  const facts = gather(rows, rec);
  const ws = waves(rows);
  const per = ws.map((w, i) => {
    const lo = i === 0 ? -Infinity : ms(w.from!);
    const next = ws[i + 1]?.from;
    const hi = next ? ms(next) : Infinity;
    return { wave: w.wave, label: `wave ${w.wave}`, from: w.from, metrics: summarise(facts, (at) => at >= lo && at < hi) };
  });
  const metrics = summarise(facts, () => true);
  const counts = { rows: rows.length, events: rec.events.length, faults: rec.faults.length, commits: facts.commits.length };
  const read: Record<Kind, number> = { trail: counts.rows, events: counts.events, faults: counts.faults, git: counts.commits };
  const hypotheses = HYPOTHESES.map(({ of, read: kinds, ...h }) => ({
    ...h,
    ...of(metrics),
    by_wave: per.map((w) => ({ wave: w.wave, ...of(w.metrics) })),
    read: kinds.map((record) => ({ record, count: read[record] })),
  }));
  return { counts, waves: per, metrics, hypotheses, explain: explain(facts, metrics) };
}

export function render(r: Report, source: string): string {
  const cells = (label: string, from: string | null, m: Metrics) => {
    const w = m.wake_minutes;
    const c = m.coordinator_commits;
    return [
      label,
      from ? from.slice(0, 16).replace("T", " ") : "-",
      `${m.lane_escapes.escapes} of ${m.lane_escapes.plates}`,
      String(m.chef_attention_faults.count),
      w.answered ? `${w.median} / ${w.max} (${w.answered})` : "-",
      c.count === null ? `${c.at_least} to ${c.at_most} (${c.unattributed} unknown)` : String(c.count),
      String(m.dirty_checkout_faults.count),
      String(m.chef_corrections.count),
    ];
  };
  const table = [
    ["wave", "from (UTC)", "H1 lane escapes", "H2 attention faults", "H3 wake min median / max (n)", "H4 coordinator commits", "H5 shared-checkout faults", "H6 chef corrections"],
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
    ...r.hypotheses.map((h) => `${h.id}: ${h.claim}. Refuted by ${h.refuted_by}.`),
    "",
    `faults by cause: ${pairs(r.metrics.faults_by_cause)}`,
    `faults by source: ${pairs(r.metrics.faults_by_source)}`,
  ];
  for (const [name, e] of Object.entries(r.explain)) out.push("", `${name}: ${e.how}`, ...e.cannot_see.map((s) => `  can't see: ${s}`));
  return `${out.join("\n")}\n`;
}

// ---- Parsing: text in, records out. Pure.

/** One kitchen.config table of `key = "value"` and `key = ["value", ...]` lines only, such as [paths.shared] or
 *  [display]; a list comes back as its text, which JSON.parse reads. Anything else in that table fails, naming the line. */
export function configTable(text: string, name: string): Record<string, string> {
  const out: Record<string, string> = {};
  const head = new RegExp(`^\\[\\s*${name.replace(/\./g, "\\.")}\\s*\\]\\s*(#.*)?$`);
  let inside = false;
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      inside = head.test(line);
      continue;
    }
    if (!inside) continue;
    const m = /^([A-Za-z0-9_-]+)\s*=\s*("([^"\\]*)"|\[(?:\s*"[^"\\]*"\s*(?:,\s*"[^"\\]*"\s*)*)?\])\s*(#.*)?$/.exec(line);
    if (!m) throw new Error(`kitchen.config line ${i + 1}: [${name}] holds only key = "value" or key = ["value", ...] lines`);
    out[m[1]] = m[3] ?? m[2];
  }
  return out;
}

/** kitchen.config's [paths.shared]: where the trail, the fault log and the to-dos live. */
export const sharedPaths = (text: string) => configTable(text, "paths.shared");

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

/** `from`: where each record was read, as the report names it. */
export type Loaded = { records: Records; source: string; from: Record<Kind, string> };

export function load(root: string, opts: { order?: string; events: string }): Loaded {
  const config = path.join(root, "kitchen.config");
  if (!fs.existsSync(config)) throw new Error(`no kitchen.config in ${root}: run from the kitchen's root`);
  const shared = sharedPaths(fs.readFileSync(config, "utf8"));
  for (const k of ["trail", "faults"]) if (!shared[k]) throw new Error(`kitchen.config [paths.shared] names no ${k}`);

  const source = trailFile(path.join(root, shared.trail), opts.order);
  if (!fs.existsSync(source)) throw new Error(`no trail at ${source}`);
  const rows = readRows(source) as Row[];
  const faults = parseFaults(fs.readFileSync(path.join(root, shared.faults), "utf8"), shared.faults);

  const dir = path.resolve(root, opts.events);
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

  const first = rows.length ? rows.reduce((a, r) => (ms(r.ts) < ms(a) ? r.ts : a), rows[0].ts) : null;
  const since = first ? [`--since=${first}`] : [];
  const log = rows.length
    ? execFileSync("git", ["-c", "core.quotePath=false", "log", "--no-merges", ...since, "--format=%x1e%H%x09%cI%x09%s", "--name-only"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      })
    : "";
  // Git names files from the repo root, the kitchen's root.
  const ledgers = [shared.trail, shared.faults].map((p) => path.relative(root, path.resolve(root, p)));
  // A record inside the kitchen is named from its root; one outside it ($COOK_ORCH's events) by its full path.
  const rel = (p: string) => (path.relative(root, p).startsWith("..") ? p : path.relative(root, p));
  return {
    records: { rows, events, faults, commits: parseLog(log), ledgers },
    source: rel(source),
    from: { trail: rel(source), events: rel(dir), faults: shared.faults, git: `git log --no-merges${first ? ` --since=${first}` : ""}` },
  };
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
    // The main checkout's events, through COOK_ORCH (open-cook sets it), so a run from a station counts the kitchen's.
    const events = values.events ?? (process.env.COOK_ORCH ? path.join(process.env.COOK_ORCH, "events") : ".scratch/orchestration/events");
    loaded = load(process.cwd(), { order: values.order, events });
  } catch (e) {
    console.error(`measure: ${(e as Error).message}`);
    process.exit(1);
  }
  const report = measure(loaded.records);
  const hypotheses = report.hypotheses.map((h) => ({ ...h, read: h.read.map((r) => ({ ...r, from: loaded.from[r.record] })) }));
  process.stdout.write(values.json ? `${JSON.stringify({ source: loaded.source, ...report, hypotheses }, null, 2)}\n` : render(report, loaded.source));
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
