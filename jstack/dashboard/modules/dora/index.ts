// The generic `dora` module: the four DORA keys from the kitchen's git history, and from its CI runs
// when the kitchen names a CI command. `derive` is pure; the clock is a source.
//
// Requirement: DORA-1 The four keys are computed as the README says
// The module SHALL show deploys a week over 12 weeks, the median lead time from commit to the deploy
// that shipped it, the change failure rate over decided deploys, and the median time to restore when
// a CI command is named. A key it cannot measure MUST say so in words, never as zero. A command that
// fails or prints something else MUST show as failed and name the command.
// Relied on: DORA-1 computes each key from tags, and from merges to main
// Relied on: DORA-1 measures time to restore from CI runs, and says when it is not measured
// Relied on: DORA-1 shows a failed or odd git read as failed, naming the command, never as zero deploys
import { Rocket } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, Ran, Sources, Tone } from "../../core/contract";
import { defineModule } from "../../core/contract";
import type { Point } from "../../core/history";
import { type Commit, type DeployMode, gitCommands, Odd, parseGraph, parseMerges, parseTags, type Ref } from "./git";

export type DoraAdapter = {
  /** What a deploy is. Default "tags". */
  deploys?: DeployMode;
  /** Tags mode: the pattern a deploy tag's name matches. Default `^v\d`. */
  tags?: string;
  /** The main branch: merges mode counts its merges; both modes read fixes and reverts on it. Default "main". */
  branch?: string;
  failure?: {
    /** A deploy failed when a revert or fix follows it within this many days. Default 2. */
    days?: number;
    /** A commit subject that reverts. Default `^Revert\b`. */
    revert?: string;
    /** A commit subject that fixes. Default `^(fix|hotfix)(\(.*\))?!?:`. */
    fix?: string;
    /** A tag name that fixes. Default `hotfix`. */
    fixTag?: string;
  };
  /** A command the kitchen registers that prints CI runs on the main branch as JSON, the shape
   *  `gh run list --json conclusion,updatedAt` prints. Without it, time to restore is not measured. */
  ci?: string;
};

export const WEEKS = 12;
/** Time to restore without a CI command, on the page and in text: these words and nothing else. */
export const NO_CI = "Not measured: no CI";
const WEEK = 7 * 86_400_000;
const HOUR = 3_600_000;
const SHOWN = 12;

export type Failed = { ok: false; pending: boolean; why: string; command: string };
export type Part<T> = { ok: true; value: T } | Failed;

/** `failed`: null while its window is open and nothing has followed it yet. `cause`: what failed it. */
export type Deploy = { name: string; sha: string; at: number; changes: number; leadHours: number | null; failed: boolean | null; cause: string | null };
export type Keys = {
  /** One point a week, oldest first; `t` is the week's start. */
  weeks: Point[];
  perWeek: number;
  /** Median over every change the window's deploys shipped; null when they shipped none. */
  leadHours: number | null;
  failed: number;
  decided: number;
  /** failed / decided, 0 to 1; null with no decided deploy. */
  failureRate: number | null;
  /** The window's deploys, newest first, at most 12. */
  deploys: Deploy[];
};
/** `open`: when the current failing streak started, or null when the last run passed. */
export type Restore = { hours: number | null; incidents: number; open: number | null };
export type Dora = { mode: DeployMode; what: string; days: number; keys: Part<Keys>; restore: Part<Restore> | null };

/** What `derive` gets. `ci` only when the kitchen names a CI command. */
export type Inputs = { deploys: Ran; graph: Ran; now: number; ci?: Ran };

/** A command as the chef would type it, for a Missing state. */
const shown = (spec: CommandSpec) => spec.argv.filter((a) => a !== "--no-optional-locks").join(" ");

function part<T>(command: string, r: Ran, parse: (stdout: string) => T): Part<T> {
  if (!r.done) return { ok: false, pending: true, why: "Reading…", command };
  const failed = (why: string): Failed => ({ ok: false, pending: false, why: `${why}: ${(r.stderr || r.stdout).trim().slice(0, 200)}`, command });
  if (r.code !== 0) return failed(`exited ${r.code}`);
  try {
    return { ok: true, value: parse(r.stdout) };
  } catch (e) {
    if (e instanceof Odd || e instanceof SyntaxError) return failed(`printed something else (${e.message})`);
    throw e;
  }
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
const tenth = (n: number) => Math.round(n * 10) / 10;

type Rules = { days: number; revert: RegExp; fix: RegExp; fixTag: RegExp };

/** The four git keys. `deploys`: every deploy git lists, any age. `tags`: every tag (for fix tags). */
export function keys(deploys: Ref[], tags: Ref[], graph: Commit[], now: number, rules: Rules): Keys {
  const commits = new Map(graph.map((c) => [c.sha, c]));
  const shipped = new Set<string>();
  const start = now - WEEKS * WEEK;
  const span = rules.days * 86_400_000;
  // What follows a deploy and says it failed: reverts and fixes on the branch, and fix tags.
  const failures = [
    ...graph.filter((c) => rules.revert.test(c.subject) || rules.fix.test(c.subject)).map((c) => ({ at: c.at, cause: c.subject })),
    ...tags.filter((t) => rules.fixTag.test(t.name)).map((t) => ({ at: t.at, cause: `tag ${t.name}` })),
  ].sort((a, b) => a.at - b.at);

  const leads: number[] = [];
  const out: Deploy[] = [];
  // Oldest first, so each change is credited to the first deploy that shipped it.
  for (const d of [...deploys].sort((a, b) => a.at - b.at || a.name.localeCompare(b.name))) {
    const mine: number[] = [];
    const stack = [d.sha];
    while (stack.length) {
      const sha = stack.pop()!;
      const c = commits.get(sha);
      if (!c || shipped.has(sha)) continue;
      shipped.add(sha);
      // A merge commit is how changes arrive, not a change of its own.
      if (c.parents.length < 2) mine.push(Math.max(0, d.at - c.at) / HOUR);
      stack.push(...c.parents);
    }
    if (d.at <= start) continue;
    leads.push(...mine);
    const hit = failures.find((f) => f.at > d.at && f.at <= d.at + span);
    out.push({
      name: d.name,
      sha: d.sha,
      at: d.at,
      changes: mine.length,
      leadHours: mine.length ? tenth(median(mine)!) : null,
      failed: hit ? true : d.at + span <= now ? false : null,
      cause: hit?.cause ?? null,
    });
  }

  const weeks: Point[] = Array.from({ length: WEEKS }, (_, i) => ({ t: start + i * WEEK, v: 0 }));
  for (const d of out) weeks[Math.min(WEEKS - 1, Math.floor((d.at - start) / WEEK))]!.v++;
  const decided = out.filter((d) => d.failed !== null);
  const failed = decided.filter((d) => d.failed).length;
  const lead = median(leads);
  return {
    weeks,
    perWeek: tenth(out.length / WEEKS),
    leadHours: lead === null ? null : tenth(lead),
    failed,
    decided: decided.length,
    failureRate: decided.length ? failed / decided.length : null,
    deploys: out.reverse().slice(0, SHOWN),
  };
}

type GhRun = { conclusion?: string; updatedAt?: string };
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

/** Time to restore from CI runs on the main branch: from the first failing run of a streak to the
 *  next passing run, by when each finished. Runs still going, cancelled or skipped are left out. */
export function restore(runs: GhRun[], now: number): Restore {
  const start = now - WEEKS * WEEK;
  const done = runs
    .map((r) => ({ at: Date.parse(r.updatedAt ?? ""), c: r.conclusion ?? "" }))
    .filter((r) => Number.isFinite(r.at) && (r.c === "success" || FAILED.has(r.c)))
    .sort((a, b) => a.at - b.at);
  const spans: number[] = [];
  let open: number | null = null;
  for (const r of done) {
    if (r.c !== "success") open ??= r.at;
    else if (open !== null) {
      if (open > start) spans.push((r.at - open) / HOUR);
      open = null;
    }
  }
  const m = median(spans);
  return { hours: m === null ? null : tenth(m), incidents: spans.length, open };
}

function parseRuns(stdout: string): GhRun[] {
  const v: unknown = JSON.parse(stdout);
  if (!Array.isArray(v)) throw new Odd("not a JSON array");
  return v as GhRun[];
}

/** Hours in words: minutes under an hour, hours under two days, else days. */
export function duration(hours: number): { value: number; unit: string } {
  if (hours < 1) return { value: Math.round(hours * 60), unit: "min" };
  if (hours < 48) return { value: tenth(hours), unit: "h" };
  return { value: tenth(hours / 24), unit: "days" };
}
const words = (hours: number) => {
  const d = duration(hours);
  return `${d.value} ${d.unit}`;
};
const pct = (rate: number) => Math.round(rate * 100);

function tile(s: Dora): { value: string; tone: Tone } {
  const k = s.keys;
  if (!k.ok) return { value: k.pending ? "…" : "failed", tone: k.pending ? "run" : "bad" };
  const v = k.value;
  if (!v.deploys.length) return { value: `no deploys in ${WEEKS} weeks`, tone: "" };
  const parts = [
    `${v.perWeek} deploys a week`,
    v.leadHours !== null && `lead ${words(v.leadHours)}`,
    v.failureRate !== null && `${pct(v.failureRate)}% failed`,
  ].filter(Boolean);
  const failing = s.restore?.ok && s.restore.value.open !== null;
  return { value: parts.join(", "), tone: (v.failureRate ?? 0) > 0.15 || failing ? "warn" : "ok" };
}

const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
const failedRow = (what: string, p: Failed) => [what, p.pending ? "reading" : "failed", `${p.command}: ${p.why}`];

/** The module for one kitchen, and its commands for the allowlist. */
export function dora(adapter: DoraAdapter = {}) {
  const mode = adapter.deploys ?? "tags";
  const branch = adapter.branch ?? "main";
  const tagPattern = new RegExp(adapter.tags ?? "^v\\d");
  const f = adapter.failure ?? {};
  const rules: Rules = {
    days: f.days ?? 2,
    revert: new RegExp(f.revert ?? "^Revert\\b"),
    fix: new RegExp(f.fix ?? "^(fix|hotfix)(\\(.*\\))?!?:"),
    fixTag: new RegExp(f.fixTag ?? "hotfix"),
  };
  if (!(rules.days > 0)) throw new Error("dora: failure.days must be above zero");
  const commands = gitCommands(mode, branch);
  const what = mode === "tags" ? `tags matching ${tagPattern.source}` : `merges to ${branch}`;
  const sources: Sources = {
    deploys: { kind: "command", name: "dora-deploys" },
    graph: { kind: "command", name: "dora-graph" },
    now: { kind: "clock" },
    ...(adapter.ci ? { ci: { kind: "command", name: adapter.ci } } : {}),
  };
  const deploysCmd = shown(commands["dora-deploys"]);
  const graphCmd = shown(commands["dora-graph"]);

  const module = defineModule({
    id: "dora",
    title: "DORA",
    icon: Rocket,
    summary: "Deploys a week, lead time, change failure rate and time to restore, from git and CI.",
    sources,
    tick: 60_000,
    // The sources above resolve to exactly these: two command results, the clock and maybe CI's.
    derive: (resolved): Dora => {
      const s = resolved as unknown as Inputs;
      const graph = part(graphCmd, s.graph, parseGraph);
      const refs = part(deploysCmd, s.deploys, mode === "tags" ? parseTags : parseMerges);
      const tags = mode === "tags" && refs.ok ? refs.value : [];
      const deploys = refs.ok ? (mode === "tags" ? tags.filter((t) => tagPattern.test(t.name)) : refs.value) : [];
      const k: Part<Keys> = !refs.ok ? refs : !graph.ok ? graph : { ok: true, value: keys(deploys, tags, graph.value, s.now, rules) };
      return {
        mode,
        what,
        days: rules.days,
        keys: k,
        restore: adapter.ci && s.ci ? part(adapter.ci, s.ci, (out) => restore(parseRuns(out), s.now)) : null,
      };
    },
    badge: (s) => (!s.keys.ok && !s.keys.pending ? "failed" : null),
    tile: (s) => ({
      label: "DORA",
      ...tile(s),
      ...(s.keys.ok && { metric: { value: s.keys.value.perWeek, unit: "deploys a week", trend: s.keys.value.weeks, good: "up" as const } }),
    }),
    // Keys the Overview reads; a key not measured is left out, never written as zero.
    record: (s) => {
      const r: Record<string, number> = {};
      if (s.keys.ok) {
        const v = s.keys.value;
        r["dora.deploysPerWeek"] = v.perWeek;
        if (v.leadHours !== null) r["dora.leadTimeHours"] = v.leadHours;
        if (v.failureRate !== null) r["dora.changeFailurePct"] = pct(v.failureRate);
      }
      if (s.restore?.ok && s.restore.value.hours !== null) r["dora.restoreHours"] = s.restore.value.hours;
      return r;
    },
    text: (s) => {
      const k = s.keys;
      const rows: string[][] = [["deploys", s.what]];
      if (!k.ok) rows.push(failedRow("keys", k));
      else {
        const v = k.value;
        rows.push(
          ["deployment frequency", `${v.perWeek} a week`, v.weeks.map((w) => w.v).join(" ")],
          ["lead time", v.leadHours === null ? "no changes shipped" : `median ${words(v.leadHours)}`],
          ["change failure rate", v.failureRate === null ? "no deploy decided yet" : `${pct(v.failureRate)}%`, `${v.failed} of ${v.decided} decided`],
        );
      }
      const r = s.restore;
      if (!r) rows.push(["time to restore", NO_CI]);
      else if (!r.ok) rows.push(failedRow("time to restore", r));
      else rows.push(["time to restore", r.value.hours === null ? "no failure restored" : `median ${words(r.value.hours)}`, `${r.value.incidents} restored`, r.value.open === null ? "" : `failing since ${iso(r.value.open)}`]);
      if (k.ok) for (const d of k.value.deploys) rows.push(["deploy", d.name, iso(d.at), `${d.changes} changes`, d.leadHours === null ? "" : `lead ${words(d.leadHours)}`, d.failed === null ? "open" : d.failed ? `failed: ${d.cause}` : "ok"]);
      return rows;
    },
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
