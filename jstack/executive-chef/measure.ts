#!/usr/bin/env node
// Measures the kitchen wave by wave, from its own records: the order's trail, the fault log, the cooks' pass and
// stuck events, git, the cards' logs and omp's sessions. It scores the executive chef on the chef's five measures
// (start to finish, autonomy, cost, rework, useless tests) and tests its hypotheses (plans/kitchen-and-team-order.md,
// "The coordinator as an experiment"), so every number carries how it was counted and what it can't see.
//
//   node jstack/executive-chef/measure.ts [--order NAME] [--events DIR] [--json]
//
// Run from the kitchen's root, or a station's root, which measures the main checkout's: no station holds the
// kitchen's private records. The trail and fault log come from kitchen.config [paths.shared] (`trail`, `faults`);
// --order picks <trail>/<NAME>.tsv when the trail folder holds more than one. Events default to $COOK_ORCH/events,
// the main checkout's, so a run from a station counts the kitchen's events, not the station's empty folder; with
// no COOK_ORCH, to .scratch/orchestration/events. Plain Node 24, no dependencies: measure() is pure over parsed
// records and the time it is given, and load() is the only part that reads files or runs git.
//
// Requirement: MEASURE-1 The report names all six hypotheses, each with its number and the records it read
// `measure.ts --json` SHALL hold one entry for each of the plan's six hypotheses, H1 to H6, in order: its claim, its
// metric, what refutes it, its number overall and per wave, and each record it counted (trail, events, fault log,
// git) with how many it read and where from. A number MAY be null only when the records cannot give one, and its
// text then says why (a range of commits, no event answered yet). Each wave's number SHALL be read from that wave's
// records alone.
// Scenario: WHEN measure.ts --json runs on a kitchen THEN H1 to H6 each carry a number or a reason, and the files they read.
// Relied on: MEASURE-1 --json reports all six hypotheses, each with its number and the records it read
// Relied on: MEASURE-1 on a two-wave kitchen each hypothesis's by_wave is that wave's own, H6 falling from 2 to 1
//
// Requirement: MEASURE-2 A hypothesis counts only causes the fault log may hold
// A fault metric SHALL count causes on the faults module's list (CAUSES), so it can move: a cause off that list is
// never filed, and a metric on it reads 0 whatever happens. Shared-checkout faults (H5) are filed as
// two-on-one-thing, approval prompts (H2) as cost-the-chef-attention.
// Scenario: WHEN the log files one fault under each cause on CAUSES THEN H2 and H5 count 1 each.
// Relied on: MEASURE-2 H2 and H5 each count one cause on the faults module's CAUSES list
//
// Requirement: MEASURE-3 The plain report answers the chef's question first
// `measure.ts` with no --json SHALL open by naming what it is in the chef's words (is his executive chef getting
// better), then start to finish wave over wave (MEASURE-7), then chef corrections wave over wave (H6), then how many
// hypotheses hold, are refuted or can't be judged yet, then whether anything needs the chef: the refuted ones, or
// "Nothing needs you". Autonomy, cost, rework and useless tests SHALL follow, then each of H1 to H6 with its verdict
// and why. Tables come after; IDs and how each number is counted stay in --json.
// Scenario: WHEN a kitchen's records refute H1, H4 and H6 THEN the fifth line says they need the chef.
// Relied on: MEASURE-3 the plain report opens with what it is, a verdict per hypothesis and whether anything needs the chef
//
// Requirement: MEASURE-4 A fault row measure can't read is named, never counted
// A fault log row whose columns are not the header's SHALL count as no fault, and the report SHALL name it by file
// and line (`broken` in --json, "Not counted:" in the plain report).
// Scenario: WHEN line 3 of the fault log holds no tabs THEN the faults read are the other rows and line 3 is named.
// Relied on: MEASURE-4 a fault row with too few columns is named by file and line, not counted
//
// Requirement: MEASURE-5 A kitchen with no fault log yet is measured
// No file at kitchen.config's fault log path SHALL read as no faults logged, never an error: nothing creates the log
// before the first fault, and the kitchen with nothing wrong is one worth measuring.
// Scenario: WHEN the fault log does not exist THEN H2, H5 and H6 read 0 and the report says no faults are logged.
// Relied on: MEASURE-5 a kitchen with no fault log reports H2, H5 and H6 as 0 and says no faults are logged
//
// Requirement: MEASURE-6 A wave under a day old gives no verdict on the trend
// H6 SHALL be "can't judge yet" while the newest wave is under a day old, and SHALL say from when, and in how many
// hours, it can judge. A wave younger than that holds too little to compare: seconds into wave 2, its 0 corrections
// read as a fall from 16. A day, not a count of rows, because cooks opened from cards write no open row, so a row
// count may never fill.
// Scenario: WHEN wave 2 opened a minute ago THEN the report's third line says too soon, and when it can judge.
// Relied on: MEASURE-6 a wave opened a minute ago is too soon to say, not Yes or No
// Relied on: MEASURE-6 two full waves still give a Yes or No
//
// Requirement: MEASURE-7 The verdict opens with start to finish, per landed card
// Each landing (integrate's `landed` row) SHALL be in --json `landings` with its card's hours from its first move to
// ready (the card's log) to landed, its cooks' spend, and the relaunches or reworks it took: the slice's earlier
// landings and the taster ISSUES rows naming it before it landed. The `efficiency` score SHALL be their medians per
// wave, and the plain report's second line SHALL say whether the hours moved the right way, wave over wave.
// Scenario: WHEN cards land faster in wave 2 than in wave 1 THEN the second line says start to finish moved the right way.
// Relied on: MEASURE-7 efficiency is each landed card's hours from ready to landed, spend and relaunches or reworks, its median per wave
// Relied on: MEASURE-7 the plain report's verdict opens with start to finish, wave over wave
//
// Requirement: MEASURE-8 Autonomy is the times the chef had to act, per landing
// The `autonomy` score SHALL count faults whose source is the chef and trail rows in phase `chef`, over the wave's
// landings. The kitchen kept no record of the prompts the chef answered or the Run-me terminals he ran, so the
// executive chef writes one `chef` row for each, and the report says so where it names the score's source.
// Relied on: MEASURE-8 autonomy counts the chef's prompts, Run-me terminals and corrections per landing, per wave
//
// Requirement: MEASURE-9 Cost is the cooks' spend per landed card
// The `cost` score SHALL be the omp sessions' spend on each landing's station since the slice last landed, as the
// line check sums it, over the wave's landings with a session.
// Relied on: MEASURE-9 cost is the cooks' spend per landed card, per wave
//
// Requirement: MEASURE-10 Rework is the share of landings sent back within their wave
// The `rework` score SHALL be the per cent of a wave's landings followed, in that wave, by a fix commit saying it
// restores a requirement their commits name, their slice opened or landed again, or a lane row naming them that
// says ISSUES.
// Relied on: MEASURE-10 rework counts landings followed by a restoring fix, a relaunch or a taster ISSUES
//
// Requirement: MEASURE-11 Useless tests are tests removed or rewritten for pinning words
// The `useless_tests` score SHALL count commits whose subject says tests pinned words, and test files other commits
// removed. Every score SHALL say, overall and per wave, its number and source, and whether it moved the right way:
// lower is better for all five, judged as H6 is (MEASURE-6).
// Relied on: MEASURE-11 useless tests counts tests removed or rewritten for pinning words
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { toml } from "../cli/commit.ts";
import { isMain } from "../cli/entry.ts";
import { readRows } from "../trail/trail.ts";
import { type Session, sessions, sessionStart } from "./line-check.ts";

/** `slice` is the trail's slice column, "" when the decision is about none; a row written before that column has none. */
export type Row = { ts: string; phase: string; decision: string; why: string; evidence: string; result: string; slice?: string };
/** A cook's last pass or stuck event: the file's key, its result, and the file's modified time in ms. */
export type Event = { key: string; result: string; at: number };
export type Fault = { id: string; source: string; cause: string };
/** `removed`: the files the commit deleted. */
export type Commit = { sha: string; at: number; subject: string; files: string[]; removed: string[] };
/** `ledgers`: repo-relative paths of the order's trail folder and fault log, which only the executive chef writes.
 *  `ranges`: each landing's range as integrate's row names it (base..head), its commits and the requirement IDs its
 *  commit messages and changed lines name.
 *  `ready`: by slice, when its card's log first says moved to ready. `sessions`: by slice, omp's sessions on its station. */
export type Records = {
  rows: Row[];
  events: Event[];
  faults: Fault[];
  commits: Commit[];
  ledgers: string[];
  ranges: Record<string, { shas: string[]; requirements: string[] }>;
  ready: Record<string, string>;
  sessions: Record<string, Session[]>;
};

export type Metrics = {
  lane_escapes: { escapes: number; plates: number; escaped: string[]; unlaned: string[]; no_event: string[]; unnamed: number };
  wake_minutes: { median: number | null; max: number | null; answered: number; unanswered: string[] };
  /** count is null while any commit is unattributed: the coordinator made between at_least and at_most. */
  coordinator_commits: { count: number | null; at_least: number; at_most: number; shas: string[]; cook: number; unattributed: number };
  /** H5: faults filed as SHARED. The field keeps its first name, which the display reads. */
  dirty_checkout_faults: { count: number; ids: string[] };
  /** H2: faults filed as cost-the-chef-attention, the only record of a prompt the chef saw. */
  chef_attention_faults: { count: number; ids: string[] };
  chef_corrections: { count: number; ids: string[] };
  faults_by_cause: Record<string, number>;
  faults_by_source: Record<string, number>;
  /** Start to finish: medians over the wave's landings, hours over those with a card, spend over those with a session. */
  efficiency: { landed: number; hours: number | null; spend: number | null; redo: number | null };
  /** Times the chef had to act: trail rows in phase chef (prompts, Run-me terminals) and faults whose source is the chef. */
  autonomy: { per_landing: number | null; prompts: number; corrections: number; landed: number };
  cost: { per_landing: number | null; spend: number; priced: number; unpriced: string[] };
  /** `share`: per cent of the wave's landings reworked. `reworked`: "<slice>: <why>". */
  rework: { share: number | null; reworked: string[]; landed: number };
  useless_tests: { count: number; what: string[] };
};
export type Explain = Record<"lane_escapes" | "wake_minutes" | "coordinator_commits" | "faults", { how: string; cannot_see: string[] }>;
/** A record measure.ts reads: the order's trail, the cooks' event files, the fault log, git's commits, the cards' logs, omp's sessions. */
export type Kind = "trail" | "events" | "faults" | "git" | "cards" | "sessions";
/** What the records say of a hypothesis against its bar. */
export type Verdict = "holds" | "refuted" | "can't judge yet";
/** One of the plan's hypotheses. `number` is null only when the records give none; `text` then says why. */
export type Hypothesis = {
  id: string;
  claim: string;
  metric: string;
  refuted_by: string;
  number: number | null;
  text: string;
  verdict: Verdict;
  /** The verdict's reason, as a sentence without IDs. */
  why: string;
  by_wave: { wave: number; number: number | null; text: string }[];
  read: { record: Kind; count: number }[];
};
/** Whether a score moved from the wave before the newest to the newest. Lower is better for all five. */
export type Moved = "right way" | "wrong way" | "no change" | "can't tell";
/** One of the chef's measures of a good executive chef. `number` is null when the records give none; `text` says why. */
export type Score = {
  id: "efficiency" | "autonomy" | "cost" | "rework" | "useless_tests";
  name: string;
  /** What the number is, as the plain report names it. */
  unit: string;
  /** The records it reads, in words. */
  source: string;
  how: string;
  number: number | null;
  text: string;
  moved: Moved;
  /** Why it can't tell, or null. */
  why: string | null;
  by_wave: { wave: number; number: number | null; text: string }[];
  read: { record: Kind; count: number }[];
};
/** A landing, oldest first: its slice, when and in which wave it landed, and what start to finish counts of it. */
export type Landing = { slice: string; at: string; wave: number; hours: number | null; spend: number | null; redo: number; reworked: string[] };
export type Report = {
  counts: { rows: number; events: number; faults: number; commits: number; cards: number; sessions: number };
  waves: { wave: number; label: string; from: string | null; metrics: Metrics }[];
  metrics: Metrics;
  /** The chef's five measures, start to finish first. */
  scores: Score[];
  landings: Landing[];
  hypotheses: Hypothesis[];
  explain: Explain;
};

// Fault causes, from the faults module's CAUSES (FAULTS-4). A shared checkout is two actors on one thing.
const SHARED = "two-on-one-thing";
const ATTENTION = "cost-the-chef-attention";

const BAD: Record<string, true> = { ISSUES: true, FAIL: true };
// Lane and open rows are about plates. A commit they name is a cook's; one named only by other phases is the coordinator's.
const COOK_PHASES: Record<string, true> = { lane: true, open: true };
const OWN_PATHS = /^(plans|work|\.scratch)\//;
const WAVE = /\bwave (\d+)\b/i;
// A slice or fault key as a whole word: V4, TR1, L-TR1, F15. "L-TR1" does not name TR1; "TR1's" does.
const KEY = /(?<![\w-])[A-Z][A-Z-]*\d+(?![\w-])/g;
// An abbreviated hash. One after "main " or "at " is the base a lane ran on, and a landing's base..head holds its
// commits, not its ends: neither names a commit the row is about.
const HASH = /(?<!(?:main|at) |\.\.)\b[0-9a-f]{7,40}\b(?!\.\.)/g;
// integrate's landed row names the range it landed, base..head.
const RANGE = /\b[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}\b/;
const isLanding = (r: Row) => r.phase === "integrate" && r.decision === "landed" && !!r.slice;
// A fix naming the requirement it restores (worker.md rule 9: `fix: restores CARD-3`).
const RESTORES = /^fix\b.*\brestor/i;
const REQUIREMENT = /\b[A-Z][A-Z0-9]*-\d+\b/g;
// A commit saying tests pinned words, not behaviour.
const PINNED = /\bpin(?:s|ned|ning)?\b.*\b(?:words?|wording|text|prose|strings?)\b|\buseless tests?\b/i;
const TEST_FILE = /\.test\.\w+$/;
// A card log entry: its time, who, and what happened.
const READY = /- at: "?([^"\n]+)"?\n\s+by: [^\n]*\n\s+text: [^\n]*moved to ready/;

const ms = (ts: string) => Date.parse(ts);
const round1 = (n: number) => Math.round(n * 10) / 10;
const cents = (n: number) => Math.round(n * 100) / 100;
const HOUR = 3_600_000;
const keys = (text: string): string[] => text.match(KEY) ?? [];
const list = (xs: string[]) => xs.join(", ");
// A lane cook, L-<slice>, runs the lane on another cook's plate; it builds nothing, so it is never a plate.
const isLaneCook = (key: string) => key.startsWith("L-");
const plateKeys = (text: string) => [...new Set(keys(text).filter((k) => !isLaneCook(k)))];
// The plates a row names: its slice column, a lane cook's plate for L-<slice>. An older row without the column names
// them in its decision.
const named = (r: Row) => (r.slice === undefined ? plateKeys(r.decision) : r.slice ? [r.slice.replace(/^L-/, "")] : []);

// The plan's six hypotheses ("The coordinator as an experiment"), each read from one wave's metrics and judged on
// the overall metrics and every wave's.
type Measured = { number: number | null; text: string };
const faultText = (f: { count: number; ids: string[] }): Measured => ({ number: f.count, text: f.count ? `${f.count}: ${list(f.ids)}` : "none" });
type Judge = (m: Metrics, waves: Report["waves"], now: number) => [Verdict, string];
const ONE_WAVE = 'Only one wave so far: no open row says "wave 2"';
const HYPOTHESES: (Omit<Hypothesis, "number" | "text" | "verdict" | "why" | "by_wave" | "read"> & { read: Kind[]; of: (m: Metrics) => Measured; judge: Judge })[] = [
  {
    id: "H1",
    claim: 'A neutral check plus the pass stops "done but not done"',
    metric: "lane escapes: plates whose own check passed but a clean lane failed",
    refuted_by: "any escape once stations and installed-checkout lanes exist",
    read: ["events", "trail"],
    of: ({ lane_escapes: e }) => ({ number: e.escapes, text: `${e.escapes} of ${e.plates} laned plates escaped` }),
    judge: ({ lane_escapes: e }) =>
      !e.plates
        ? ["can't judge yet", "No plate has a lane row yet"]
        : e.escapes
          ? ["refuted", `${e.escapes} of ${e.plates} laned plates escaped`]
          : ["holds", `None of ${e.plates} laned plates escaped`],
  },
  {
    id: "H2",
    claim: "The cook overlay ends approval prompts",
    metric: `prompts and questions the chef saw: faults filed as ${ATTENTION}`,
    refuted_by: "any prompt from a cook under cook.yml",
    read: ["faults", "trail"],
    of: (m) => faultText(m.chef_attention_faults),
    judge: ({ chef_attention_faults: { count } }) =>
      count
        ? ["can't judge yet", `${count} filed as ${ATTENTION}, and the log doesn't say which were a cook's prompt`]
        : ["holds", `No fault is filed as ${ATTENTION}`],
  },
  {
    id: "H3",
    claim: "Events wake the coordinator faster than timers",
    metric: "minutes from a cook's pass or stuck event to its lane row, median",
    refuted_by: "a median over 10 minutes",
    read: ["events", "trail"],
    of: ({ wake_minutes: w }) =>
      w.answered ? { number: w.median, text: `median ${w.median} min (max ${w.max}, n ${w.answered})` } : { number: null, text: "no event answered by a lane row yet" },
    judge: ({ wake_minutes: w }) =>
      w.median === null ? ["can't judge yet", "No event answered by a lane row yet"] : [w.median > 10 ? "refuted" : "holds", `Median ${w.median} min (max ${w.max}, n ${w.answered})`],
  },
  {
    id: "H4",
    claim: "Delegating lanes keeps the coordinator responsive",
    metric: "the coordinator's commits outside plans/, work/ and .scratch/",
    refuted_by: "any",
    read: ["git", "trail"],
    of: ({ coordinator_commits: c }) =>
      c.count === null
        ? { number: null, text: `at least ${c.at_least} of ${c.at_most + c.cook}; ${c.unattributed} the log can't attribute: one git author, no trailer, in no landing's range` }
        : { number: c.count, text: `${c.count} of ${c.count + c.cook} commits` },
    judge: ({ coordinator_commits: c }) => {
      const unknown = `the log can't show whose ${c.unattributed} ${c.at_least ? "more " : ""}are: it and the cooks commit as one git author with no trailer`;
      return c.at_least
        ? ["refuted", `Its own commits: at least ${c.at_least} of ${c.at_most + c.cook}${c.unattributed ? `; ${unknown}` : ""}`]
        : c.count === 0
          ? ["holds", `None of ${c.cook} commits are its own`]
          : ["can't judge yet", `None known of ${c.at_most + c.cook} commits, but ${unknown}`];
    },
  },
  {
    id: "H5",
    claim: "Stations end shared-checkout faults",
    metric: `faults filed as ${SHARED}`,
    refuted_by: "any after ST1 lands",
    read: ["faults", "trail"],
    of: (m) => faultText(m.dirty_checkout_faults),
    judge: ({ dirty_checkout_faults: { count } }) =>
      count
        ? ["can't judge yet", `${count} filed as ${SHARED}, and the log doesn't say which were a shared checkout after ST1 landed`]
        : ["holds", `No fault is filed as ${SHARED}`],
  },
  {
    id: "H6",
    claim: "The method makes the chef a chef, not a meat proxy",
    metric: "chef corrections: faults whose source is the chef",
    refuted_by: "not falling wave over wave",
    read: ["faults", "trail"],
    of: (m) => faultText(m.chef_corrections),
    judge: (_, waves, now) => {
      if (waves.length < 2) return ["can't judge yet", ONE_WAVE];
      const soon = tooSoon(waves, now, "chef corrections");
      if (soon) return ["can't judge yet", soon];
      const n = waves.map((w) => w.metrics.chef_corrections.count);
      return n.every((x, i) => !i || x < n[i - 1])
        ? ["holds", `Chef corrections fell wave over wave: ${n.join(", ")}`]
        : ["refuted", `Chef corrections did not fall wave over wave: ${n.join(", ")}`];
    },
  },
];

/** Why the newest wave is too young to compare wave over wave (MEASURE-6), or null once it is a day old. */
function tooSoon(waves: Report["waves"], now: number, what: string): string | null {
  const newest = waves[waves.length - 1];
  const ready = ms(newest.from!) + 24 * HOUR;
  if (now >= ready) return null;
  const hours = Math.ceil((ready - now) / HOUR);
  return `Wave ${newest.wave} is under a day old: ${what} can be compared wave over wave from ${new Date(ready).toISOString().slice(0, 16).replace("T", " ")} UTC, in ${hours} hour${hours === 1 ? "" : "s"}`;
}

// The chef's five measures of a good executive chef, start to finish first, each read from one wave's metrics.
const NOTHING: Measured = { number: null, text: "nothing landed" };
const SCORES: (Omit<Score, "number" | "text" | "moved" | "why" | "by_wave" | "read"> & { read: Kind[]; of: (m: Metrics) => Measured })[] = [
  {
    id: "efficiency",
    name: "Start to finish",
    unit: "median hours from ready to landed per card",
    source: "the cards' logs, the trail's landed rows and each station's omp sessions",
    how: "A landing is integrate's landed row. Its hours run from the first time its card's log says moved to ready; its spend is its station's omp sessions begun since the slice last landed, as the line check sums them; its relaunches or reworks are the slice's earlier landings and the lane rows naming it that said ISSUES before it landed. Medians over the wave's landings. A slice with no card, or a cook's spend outside its station, is not seen.",
    read: ["cards", "trail", "sessions"],
    of: ({ efficiency: e }) =>
      e.hours === null
        ? e.landed
          ? { number: null, text: "no landed card has a ready time in its log" }
          : NOTHING
        : { number: e.hours, text: `${e.hours} h, ${e.spend === null ? "no spend" : `$${e.spend.toFixed(2)}`} and ${e.redo} relaunches or reworks per card, medians of ${e.landed} landings` },
  },
  {
    id: "autonomy",
    name: "Autonomy",
    unit: "times you had to act per landing",
    source: "your corrections in the fault log, and the trail's chef rows: new, one per prompt you answered or Run-me terminal you ran, which the executive chef writes from now",
    how: "Faults whose source is the chef, placed as for H6, plus trail rows in phase chef, over the wave's landings. The kitchen kept no record of prompts the chef answered or Run-me terminals he ran, so the executive chef writes a row for each: trail.ts append <trail> --phase chef --decision <what he did>. Acts before those rows began are not seen.",
    read: ["faults", "trail"],
    of: ({ autonomy: a }) =>
      a.per_landing === null ? NOTHING : { number: a.per_landing, text: `${a.per_landing}: ${a.prompts} prompts or Run-me terminals and ${a.corrections} corrections over ${a.landed} landings` },
  },
  {
    id: "cost",
    name: "Cost",
    unit: "cooks' dollars per landed card",
    source: "each station's omp sessions, as the line check reads them, and the trail's landed rows",
    how: "Each landing's spend, as for start to finish, summed over the wave's landings with a session and divided by how many. Spend on work that never landed, and the executive chef's own, are not counted.",
    read: ["sessions", "trail"],
    of: ({ cost: c }) =>
      c.per_landing === null
        ? c.unpriced.length
          ? { number: null, text: "no landing has an omp session" }
          : NOTHING
        : { number: c.per_landing, text: `$${c.per_landing.toFixed(2)} per landed card: $${c.spend.toFixed(2)} over ${c.priced} landings` },
  },
  {
    id: "rework",
    name: "Rework",
    unit: "per cent of landings reworked within their wave",
    source: "the trail's landed, open and lane rows, and git's fix commits and each landing's commits",
    how: "A landing is reworked when, later in its wave, a fix commit says it restores a requirement that the landing's commit messages or changed lines name, its slice is opened or landed again, or a lane row naming it says ISSUES. A fix that names no requirement is not seen.",
    read: ["trail", "git"],
    of: ({ rework: r }) => (r.share === null ? NOTHING : { number: r.share, text: `${r.share}%: ${r.reworked.length} of ${r.landed} landings` }),
  },
  {
    id: "useless_tests",
    name: "Useless tests",
    unit: "tests removed or rewritten for pinning words",
    source: "git's commit subjects and the test files commits removed",
    how: "Commits since the trail's first row whose subject says tests pinned words or were useless, plus each test file (*.test.*) another commit removed, in the wave of the commit. A test file removed with the code it tested counts too.",
    read: ["git"],
    of: ({ useless_tests: u }) => ({ number: u.count, text: u.count ? `${u.count}: ${list(u.what)}` : "none" }),
  },
];

/** Whether the newest wave's number is lower than the one before it, judged as H6 is. */
function direction(nums: (number | null)[], waves: Report["waves"], now: number, name: string): [Moved, string | null] {
  if (waves.length < 2) return ["can't tell", ONE_WAVE];
  const soon = tooSoon(waves, now, name.toLowerCase());
  if (soon) return ["can't tell", soon];
  const [a, b] = nums.slice(-2);
  if (a === null || b === null) return ["can't tell", `Wave ${waves[waves.length - (a === null ? 2 : 1)].wave} has no number`];
  return [b < a ? "right way" : b > a ? "wrong way" : "no change", null];
}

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
  landings: { slice: string; at: number; hours: number | null; spend: number | null; redo: number; reworked: string[] }[];
  /** When the trail's chef rows were written. */
  chef: number[];
  useless: { at: number; what: string }[];
};

/** `end`: when the wave holding a time ends. */
function gather(rows: Row[], rec: Records, end: (at: number) => number): Facts {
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
  // integrate lands a cook's commits as base..head.
  const landed = rows.filter(isLanding);
  const range = (r: Row) => rec.ranges[RANGE.exec(r.evidence)?.[0] ?? ""];
  const cooks = new Set(landed.flatMap((r) => range(r)?.shas ?? []));
  for (const c of inScope) if (cooks.has(c.sha)) mark(c.sha, "cook");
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

  const opens = (r: Row, s: string) => r.phase === "open" && (r.slice === undefined ? plateKeys(r.decision).includes(s) : r.slice === s);
  const tasted = (r: Row, s: string) => r.phase === "lane" && r.result === "ISSUES" && named(r).includes(s);
  const landings = landed.map((r, i) => {
    const s = r.slice!;
    const at = ms(r.ts);
    const until = end(at);
    const own = range(r);
    const touched = new Set(own?.requirements);
    const earlier = landed.slice(0, i).filter((p) => p.slice === s);
    const since = earlier.length ? ms(earlier[earlier.length - 1].ts) : -Infinity;
    const later = rows.filter((x) => ms(x.ts) > at && ms(x.ts) < until);
    const fixes = rec.commits.filter((c) => c.at > at && c.at < until && RESTORES.test(c.subject) && !own?.shas.includes(c.sha) && (c.subject.match(REQUIREMENT) ?? []).some((q) => touched.has(q)));
    const ready = rec.ready[s] ? ms(rec.ready[s]) : NaN;
    const spent = (rec.sessions[s] ?? []).filter((x) => sessionStart(x.name) >= since && sessionStart(x.name) < at);
    return {
      slice: s,
      at,
      hours: ready <= at ? round1((at - ready) / HOUR) : null,
      spend: spent.length ? cents(spent.reduce((n, x) => n + x.cost, 0)) : null,
      redo: earlier.length + rows.filter((x) => ms(x.ts) < at && tasted(x, s)).length,
      reworked: [
        ...(later.some((x) => tasted(x, s)) ? ["taster ISSUES"] : []),
        ...(later.some((x) => opens(x, s) || (isLanding(x) && x.slice === s)) ? ["relaunched"] : []),
        ...fixes.map((c) => `fix ${c.sha.slice(0, 7)}`),
      ],
    };
  });

  const useless = rec.commits
    .filter((c) => c.at >= first)
    .flatMap((c) =>
      PINNED.test(c.subject)
        ? [{ at: c.at, what: `${c.sha.slice(0, 7)} ${c.subject}` }]
        : c.removed.filter((f) => TEST_FILE.test(f)).map((f) => ({ at: c.at, what: `${c.sha.slice(0, 7)} removed ${f}` })),
    );
  const chef = rows.filter((r) => r.phase === "chef").map((r) => ms(r.ts));

  return { plates, noEvent: [...noEvent].map(([key, at]) => ({ key, at })), unnamed, tied, waits, commits, faults, landings, chef, useless };
}

function tally(xs: string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
}

function median(sorted: number[], round = round1): number | null {
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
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
  const dirty = faults.filter((x) => x.cause === SHARED);
  const attention = faults.filter((x) => x.cause === ATTENTION);
  const chef = faults.filter((x) => x.source === "chef");
  const landed = f.landings.filter((l) => inWave(l.at));
  const known = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null).sort((a, b) => a - b);
  const prompts = f.chef.filter((at) => inWave(at)).length;
  const priced = known(landed.map((l) => l.spend));
  const spent = priced.reduce((a, b) => a + b, 0);
  const reworked = landed.filter((l) => l.reworked.length);
  const useless = f.useless.filter((u) => inWave(u.at));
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
    efficiency: { landed: landed.length, hours: median(known(landed.map((l) => l.hours))), spend: median(priced, cents), redo: median(known(landed.map((l) => l.redo))) },
    autonomy: { per_landing: landed.length ? round1((prompts + chef.length) / landed.length) : null, prompts, corrections: chef.length, landed: landed.length },
    cost: { per_landing: priced.length ? cents(spent / priced.length) : null, spend: cents(spent), priced: priced.length, unpriced: landed.filter((l) => l.spend === null).map((l) => l.slice) },
    rework: { share: landed.length ? Math.round((100 * reworked.length) / landed.length) : null, reworked: reworked.map((l) => `${l.slice}: ${l.reworked.join(", ")}`), landed: landed.length },
    useless_tests: { count: useless.length, what: useless.map((u) => u.what) },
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
      how: "Commits since the trail's first row, not merges, that touch a path outside plans/, work/ and .scratch/, in the wave of their commit time. A commit is the coordinator's when it writes the order's trail or fault log (the executive chef's own files), or when only rows outside the lane and open phases name it by hash; a cook's when only lane or open rows name it, or when it is in the range an integrate landed row names. A hash after \"main \" or \"at \" is the base a lane ran on and names nothing. While any commit is unknown the count is the range from the attributed floor to floor plus unknown, never a number.",
      cannot_see: [
        "The coordinator and the cooks commit as the same git author with no trailer, and a row names a commit only when its writer typed the hash: a commit outside every landing's range that no row names can't be attributed.",
        "A cook that committed a trail row or fault log entry would count as the coordinator.",
        ...(cc.unattributed ? [`${list(unknownShas)}: named by no row and writing no ledger, or claimed by both sides, so whose they are is unknown. The coordinator made ${cc.at_least} to ${cc.at_most} of ${f.commits.length}.`] : []),
      ],
    },
    faults: {
      how: `Rows of the fault log. dirty_checkout_faults (H5): cause ${SHARED}. chef_attention_faults (H2): cause ${ATTENTION}. chef_corrections (H6): source chef. Overall counts every row; a wave counts the faults whose id the trail first names in it, and a fault it never names goes with the last fault logged before it that it does name (the log is append-only).`,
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

/** `now`: the time to judge at, in ms, so a wave's age is the caller's to give. */
export function measure(rec: Records, now: number): Report {
  const rows = [...rec.rows].sort((a, b) => ms(a.ts) - ms(b.ts));
  const ws = waves(rows);
  const starts = ws.map((w, i) => (i ? ms(w.from!) : -Infinity));
  const index = (at: number) => starts.findLastIndex((s) => s <= at);
  const facts = gather(rows, rec, (at) => starts[index(at) + 1] ?? Infinity);
  const per = ws.map((w, i) => ({ wave: w.wave, label: `wave ${w.wave}`, from: w.from, metrics: summarise(facts, (at) => index(at) === i) }));
  const metrics = summarise(facts, () => true);
  const counts = {
    rows: rows.length,
    events: rec.events.length,
    faults: rec.faults.length,
    commits: facts.commits.length,
    cards: Object.keys(rec.ready).length,
    sessions: Object.values(rec.sessions).reduce((n, s) => n + s.length, 0),
  };
  const read: Record<Kind, number> = { trail: counts.rows, events: counts.events, faults: counts.faults, git: counts.commits, cards: counts.cards, sessions: counts.sessions };
  const hypotheses = HYPOTHESES.map(({ of, judge, read: kinds, ...h }) => {
    const [verdict, why] = judge(metrics, per, now);
    return {
      ...h,
      ...of(metrics),
      verdict,
      why,
      by_wave: per.map((w) => ({ wave: w.wave, ...of(w.metrics) })),
      read: kinds.map((record) => ({ record, count: read[record] })),
    };
  });
  const scores = SCORES.map(({ of, read: kinds, ...s }) => {
    const by_wave = per.map((w) => ({ wave: w.wave, ...of(w.metrics) }));
    const [moved, why] = direction(by_wave.map((w) => w.number), per, now, s.name);
    return { ...s, ...of(metrics), moved, why, by_wave, read: kinds.map((record) => ({ record, count: read[record] })) };
  });
  const landings = facts.landings.map((l) => ({ ...l, at: new Date(l.at).toISOString(), wave: ws[index(l.at)].wave }));
  return { counts, waves: per, metrics, scores, landings, hypotheses, explain: explain(facts, metrics) };
}

/** The plain report: the chef's question and its answer first, then each hypothesis's verdict, then the waves.
 *  `broken`: fault log lines not counted. */
export function render(r: Report, source: string, broken: string[] = []): string {
  const cells = (label: string, from: string | null, m: Metrics) => {
    const w = m.wake_minutes;
    const c = m.coordinator_commits;
    return [
      label,
      from ? from.slice(0, 16).replace("T", " ") : "-",
      `${m.lane_escapes.escapes} of ${m.lane_escapes.plates}`,
      String(m.chef_attention_faults.count),
      w.answered ? `${w.median} / ${w.max} (${w.answered})` : "-",
      c.count === null ? `${c.at_least} + ${c.unattributed} can't tell` : String(c.count),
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
  const ids = (v: Verdict) => r.hypotheses.filter((h) => h.verdict === v).map((h) => h.id);
  const refuted = ids("refuted");
  const h6 = r.hypotheses.find((h) => h.id === "H6")!;
  const n = r.waves.length;
  const MOVED: Record<Moved, string> = { "right way": "moved the right way", "wrong way": "moved the wrong way", "no change": "did not move", "can't tell": "can't tell yet" };
  const score = (s: Score) =>
    `${s.name} ${MOVED[s.moved]}. ${s.why ? `${s.why}. ` : ""}${s.unit[0].toUpperCase()}${s.unit.slice(1)}: ${s.by_wave.map((w) => w.number ?? "none").join(", ")} wave over wave. Overall ${s.text}. From ${s.source}.`;
  const [first, ...rest] = r.scores;
  const out = [
    `Is your executive chef getting better? Your five measures and its six hypotheses, from ${source} over ${n} wave${n === 1 ? "" : "s"}.`,
    score(first),
    `${{ holds: "Yes", refuted: "No", "can't judge yet": "Too soon to say" }[h6.verdict]}. ${h6.why}.`,
    `${ids("holds").length} hold, ${refuted.length} refuted, ${ids("can't judge yet").length} can't be judged yet.`,
    refuted.length
      ? `Needs you: the records refute ${list(refuted)}, so it's your call whether to keep or change what ${refuted.length === 1 ? "it tests" : "they test"}.`
      : "Nothing needs you: the records refute no hypothesis.",
    "",
    ...rest.map(score),
    "",
    ...r.hypotheses.map((h) => `${h.id} ${h.verdict}: ${h.claim}. ${h.why}.`),
    "",
    ...table.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()),
    "",
    ...broken.map((b) => `Not counted: ${b}.`),
    ...(r.counts.faults || broken.length ? [] : ["No faults are logged yet, so H2, H5 and H6 read 0."]),
    `Read ${r.counts.rows} trail rows, ${r.counts.events} events, ${r.counts.faults} faults, ${r.counts.commits} commits outside plans/, work/ and .scratch/, ${r.counts.cards} cards and ${r.counts.sessions} omp sessions.`,
    "How each number is counted, what it can't see and every ID: node jstack/executive-chef/measure.ts --json",
  ];
  return `${out.join("\n")}\n`;
}

// ---- Parsing: text in, records out. Pure.

type Strings = Record<string, string>;
/** The kitchen.config settings jstack's tools read. */
export type KitchenConfig = {
  paths: { shared: Strings; local: Strings; private: string[] };
  display: { rebuild?: string };
  tests: { command?: string };
  lanes: { active: string[]; when: Record<string, string[]> };
  team: { cook?: string };
};

// The one kitchen.config reader, dashboard/core/config.ts, loaded once so every reader of the settings stays synchronous.
const parse = await toml();

/** kitchen.config's whole text, read by the one TOML reader. Text it can't read, or a setting of the wrong kind, fails naming the file. */
export function kitchenConfig(text: string): KitchenConfig {
  let doc: Record<string, any>;
  try {
    doc = parse(text);
  } catch (e) {
    throw new Error(`kitchen.config ${(e as Error).message}`);
  }
  const fail = (why: string): never => {
    throw new Error(`kitchen.config: ${why}`);
  };
  const str = (table: string, key: string): string | undefined => {
    const v = doc[table]?.[key];
    return v === undefined || typeof v === "string" ? v : fail(`[${table}] ${key} is not a string`);
  };
  const strings = (name: string): Strings => {
    const t = doc.paths?.[name] ?? {};
    if (typeof t !== "object" || Array.isArray(t)) fail(`[paths.${name}] is not a table`);
    for (const [k, v] of Object.entries(t)) if (typeof v !== "string") fail(`[paths.${name}] ${k} is not a string`);
    return { ...t };
  };
  const list = doc.paths?.private ?? [];
  if (!Array.isArray(list) || list.some((p) => typeof p !== "string")) fail("[paths] private is not a list of paths");
  if (doc.lanes !== undefined && (typeof doc.lanes !== "object" || Array.isArray(doc.lanes))) fail("[lanes] is not a table");
  const active = doc.lanes?.active ?? [];
  if (!Array.isArray(active) || active.some((lane) => typeof lane !== "string" || !/^[A-Za-z0-9][\w.-]*$/.test(lane)))
    fail("[lanes] active must list lane names using letters, digits, dots, underscores or hyphens");
  const when = doc.lanes?.when ?? {};
  if (typeof when !== "object" || Array.isArray(when)) fail("[lanes.when] is not a table");
  for (const [lane, globs] of Object.entries(when))
    if (!Array.isArray(globs) || globs.some((glob) => typeof glob !== "string")) fail(`[lanes.when] ${lane} is not a list of path globs`);
  return {
    paths: { shared: strings("shared"), local: strings("local"), private: list },
    display: { rebuild: str("display", "rebuild") },
    tests: { command: str("tests", "command") },
    lanes: { active, when },
    team: { cook: str("team", "cook") },
  };
}

/** The fault log: a TSV whose header names at least id, source and cause. A row whose columns are not the header's
 *  is no fault: `broken` names it by file and line. */
export function parseFaults(text: string, file: string): { faults: Fault[]; broken: string[] } {
  const [head, ...lines] = text.split("\n");
  const cols = (head ?? "").split("\t");
  const at = (name: string) => {
    const i = cols.indexOf(name);
    if (i < 0) throw new Error(`${file}: the header has no ${name} column`);
    return i;
  };
  const [id, source, cause] = [at("id"), at("source"), at("cause")];
  const faults: Fault[] = [];
  const broken: string[] = [];
  for (const [i, l] of lines.entries()) {
    if (!l) continue;
    const v = l.split("\t");
    if (v.length === cols.length) faults.push({ id: v[id], source: v[source], cause: v[cause] });
    else broken.push(`${file}:${i + 2} has ${v.length} column${v.length === 1 ? "" : "s"}, not ${cols.length}`);
  }
  return { faults, broken };
}

/** `git log --format=%x1e%H%x09%cI%x09%s --name-status` output: each file line is a status, a tab and the path; a
 *  rename's or copy's last path is its new one. */
export function parseLog(text: string): Commit[] {
  return text
    .split("\x1e")
    .filter((chunk) => chunk.trim())
    .map((chunk) => {
      const [head, ...lines] = chunk.split("\n");
      const [sha, date, ...subject] = head.split("\t");
      const changes = lines.filter(Boolean).map((l) => l.split("\t"));
      return { sha, at: ms(date), subject: subject.join("\t"), files: changes.map((c) => c[c.length - 1]), removed: changes.filter((c) => c[0] === "D").map((c) => c[1]) };
    });
}

// ---- The edge: files and git.

function trailFile(dir: string, order: string | undefined): string {
  if (order) return path.join(dir, `${order}.tsv`);
  const tsvs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".tsv")).sort() : [];
  if (tsvs.length === 1) return path.join(dir, tsvs[0]);
  throw new Error(tsvs.length ? `${dir} holds ${tsvs.length} orders; name one with --order (${tsvs.map((f) => f.slice(0, -4)).join(", ")})` : `${dir} holds no trail .tsv`);
}

/** The kitchen a run from `cwd` measures: the main checkout when `cwd` is a station's root, else `cwd`. */
function kitchenAt(cwd: string): string {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, encoding: "utf8" });
  if (r.status !== 0) return cwd;
  const [tree, common] = r.stdout.trim().split("\n");
  // A submodule's common dir is under .git/modules: only a worktree of a main checkout shares its .git.
  return path.basename(common) === ".git" && tree === fs.realpathSync(cwd) ? path.dirname(common) : cwd;
}

/** `from`: where each record was read, as the report names it. `broken`: fault log lines not counted. */
export type Loaded = { records: Records; source: string; from: Record<Kind, string>; broken: string[] };

export function load(root: string, opts: { order?: string; events: string }): Loaded {
  const config = path.join(root, "kitchen.config");
  if (!fs.existsSync(config)) throw new Error(`no kitchen.config in ${root}: run from the kitchen's root`);
  const shared = kitchenConfig(fs.readFileSync(config, "utf8")).paths.shared;
  for (const k of ["trail", "faults"]) if (!shared[k]) throw new Error(`kitchen.config [paths.shared] names no ${k}`);

  const source = trailFile(path.join(root, shared.trail), opts.order);
  if (!fs.existsSync(source)) throw new Error(`no trail at ${source}`);
  const rows = readRows(source) as Row[];
  // Nothing writes the fault log before the first fault, so a kitchen without one has logged none.
  const faultLog = path.join(root, shared.faults);
  const { faults, broken } = fs.existsSync(faultLog) ? parseFaults(fs.readFileSync(faultLog, "utf8"), shared.faults) : { faults: [], broken: [] };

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
    ? execFileSync("git", ["-c", "core.quotePath=false", "log", "--no-merges", ...since, "--format=%x1e%H%x09%cI%x09%s", "--name-status"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      })
    : "";

  // Each landing's commits and the requirements its messages and changed lines name, its card's first move to ready
  // and its station's omp sessions.
  const landed = rows.filter(isLanding);
  const ranges: Records["ranges"] = {};
  for (const r of landed) {
    const span = RANGE.exec(r.evidence)?.[0];
    if (!span || ranges[span]) continue;
    const got = spawnSync("git", ["log", "--no-merges", "-p", "-U0", "--format=%x1e%H%n%B", span], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (got.status !== 0) {
      broken.push(`${r.slice}'s landing ${span}, which git can't read`);
      continue;
    }
    const commits = got.stdout.split("\x1e").filter((c) => c.trim());
    ranges[span] = { shas: commits.map((c) => c.slice(0, c.indexOf("\n"))), requirements: [...new Set(got.stdout.match(REQUIREMENT))] };
  }
  const plans = path.join(root, ".plans");
  const areas = fs.existsSync(plans) ? fs.readdirSync(plans) : [];
  const ready: Records["ready"] = {};
  const spent: Records["sessions"] = {};
  for (const s of new Set(landed.map((r) => r.slice!))) {
    // A slice is its card's id without the dash: KT28 cooks KT-28.
    const card = areas.map((a) => path.join(plans, a, "cards", `${s.replace(/^([A-Z]+)(\d+)$/, "$1-$2")}.md`)).find((f) => fs.existsSync(f));
    const at = card && READY.exec(fs.readFileSync(card, "utf8"))?.[1];
    if (at) ready[s] = at;
    spent[s] = sessions(path.join(root, ".stations", s), 0);
  }

  // Git names files from the repo root, the kitchen's root.
  const ledgers = [shared.trail, shared.faults].map((p) => path.relative(root, path.resolve(root, p)));
  // A record inside the kitchen is named from its root; one outside it ($COOK_ORCH's events) by its full path.
  const rel = (p: string) => (path.relative(root, p).startsWith("..") ? p : path.relative(root, p));
  return {
    records: { rows, events, faults, commits: parseLog(log), ledgers, ranges, ready, sessions: spent },
    source: rel(source),
    from: {
      trail: rel(source),
      events: rel(dir),
      faults: shared.faults,
      git: `git log --no-merges${first ? ` --since=${first}` : ""}`,
      cards: ".plans/<area>/cards/<card>.md",
      sessions: "omp's sessions for each landed slice's station",
    },
    broken,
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
    loaded = load(kitchenAt(process.cwd()), { order: values.order, events });
  } catch (e) {
    console.error(`measure: ${(e as Error).message}`);
    process.exit(1);
  }
  const report = measure(loaded.records, Date.now());
  const hypotheses = report.hypotheses.map((h) => ({ ...h, read: h.read.map((r) => ({ ...r, from: loaded.from[r.record] })) }));
  process.stdout.write(
    values.json ? `${JSON.stringify({ source: loaded.source, ...report, hypotheses, broken: loaded.broken }, null, 2)}\n` : render(report, loaded.source, loaded.broken),
  );
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
