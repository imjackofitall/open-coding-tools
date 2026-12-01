// The line check in one table: every station, its cook, its commits, its to-dos and its spend, each read from a
// side effect (the process list, git, the published to-do list, omp's session files), never from the cook's
// account of itself. It flags a cook alive over 30 minutes that has committed nothing, and a station whose cook
// is gone without a finish event: retired without a plate.
//
// The readers and `flags` are pure; `lineCheck` is the shell.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Result } from "../cli/commit.ts";
import type { Envelope, StationArgs } from "../cli/jstack.ts";
import { cookOf, EVENTS, git, mainRoot, processes } from "./kitchen.ts";
import { sharedPaths } from "./measure.ts";

export const QUIET_MIN = 30;

export type Row = {
  slice: string;
  holder: string | null;
  /** The cook's process, or null when none runs on the slice's brief. */
  cook: { pid: number; since: string; minutes: number } | null;
  ahead: number | null;
  uncommitted: number;
  /** The station head's commit time, and its age in minutes. */
  lastCommit: { at: string; minutes: number } | null;
  todos: { done: number; total: number } | null;
  /** Dollars, from omp's session files for the station; null when omp recorded no session there. */
  spend: number | null;
  /** A finish event (the pass extension's, pass or stuck) written since the station was made. */
  finished: boolean;
  flags: string[];
};

type Task = { status?: string };
/** Done of total in a published to-do list (.omp/extensions/todos.ts); an abandoned task counts for neither. */
export function progress(list: { phases?: { tasks?: Task[] }[] }): { done: number; total: number } {
  const tasks = (list.phases ?? []).flatMap((p) => p.tasks ?? []).filter((t) => t.status !== "abandoned");
  return { done: tasks.filter((t) => t.status === "completed").length, total: tasks.length };
}

/** omp's session folder name for a working directory (omp's docs/session.md): `-<path under home>` with every
 *  `/` as `-`, or `--<absolute path>--` outside home. */
export function sessionBucket(home: string, dir: string): string {
  const rel = path.relative(home, dir);
  const under = rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  return under ? `-${rel.split(path.sep).join("-")}` : `--${dir.replace(/^\/+/, "").split(path.sep).join("-")}--`;
}

/** When a session began, from its file name: `2026-12-01T02-28-44-435Z_<id>.jsonl`. */
export function sessionStart(name: string): number {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z_/.exec(name);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
}

/** What a session file spent, in dollars: each reply's cost, and each side call's (`model_usage`). */
export function sessionCost(text: string): number {
  let sum = 0;
  for (const line of text.split("\n")) {
    if (!line.includes('"cost"')) continue;
    let e: { type?: string; message?: { usage?: Usage }; usage?: Usage };
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the line a live session is still writing
    }
    const usage = e.type === "message" ? e.message?.usage : e.type === "model_usage" ? e.usage : undefined;
    sum += usage?.cost?.total ?? 0;
  }
  return sum;
}
type Usage = { cost?: { total?: number } };

/** The row's flags: a cook alive over 30 minutes with no commit since it started, or no cook and no finish event. */
export function flags(r: Omit<Row, "flags">): string[] {
  if (r.cook) {
    const committed = r.lastCommit && Date.parse(r.lastCommit.at) >= Date.parse(r.cook.since);
    return r.cook.minutes > QUIET_MIN && !committed ? [`quiet: cook alive ${r.cook.minutes}m, no commit`] : [];
  }
  return r.finished ? [] : ["retired without a plate"];
}

const age = (m: number) => (m < 120 ? `${m}m` : `${Math.round(m / 60)}h`);

/** The table the chef reads. */
export function table(rows: readonly Row[]): string {
  const head = ["station", "cook", "ahead", "uncommitted", "last commit", "to-dos", "spend", "flag"];
  const cells = rows.map((r) => [
    r.slice,
    r.cook ? `alive ${age(r.cook.minutes)} (pid ${r.cook.pid})` : "gone",
    r.ahead === null ? "?" : String(r.ahead),
    String(r.uncommitted),
    r.lastCommit ? `${age(r.lastCommit.minutes)} ago` : "none",
    r.todos ? `${r.todos.done}/${r.todos.total}` : "none",
    r.spend === null ? "none" : `$${r.spend.toFixed(2)}`,
    r.flags.join("; "),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (c: string[]) => c.map((x, i) => x.padEnd(widths[i])).join("  ").trimEnd();
  const flagged = rows.filter((r) => r.flags.length).length;
  const summary = !rows.length ? "no stations" : flagged ? `${flagged} of ${rows.length} stations need you` : `${rows.length} stations, nothing needs you`;
  return [summary, "", line(head), ...cells.map(line), "", "spend: omp's session files for each station, since the station was made"].join("\n");
}

// --- the shell -------------------------------------------------------------------------------------------

type Station = (verb: string, a: StationArgs) => Envelope;

/** Sessions omp keeps for `dir` since `since`, each with its subagents' (`<session>/<agent>.jsonl`). */
function spend(dir: string, since: number): number | null {
  const agent = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".omp", "agent");
  const bucket = path.join(agent, "sessions", sessionBucket(os.homedir(), dir));
  if (!fs.existsSync(bucket)) return null;
  const files: string[] = [];
  for (const f of fs.readdirSync(bucket)) {
    if (!f.endsWith(".jsonl") || !(sessionStart(f) >= since)) continue;
    files.push(path.join(bucket, f));
    const sub = path.join(bucket, f.slice(0, -".jsonl".length));
    if (fs.existsSync(sub)) for (const s of fs.readdirSync(sub)) if (s.endsWith(".jsonl") && s !== "changes.jsonl") files.push(path.join(sub, s));
  }
  return files.length ? files.reduce((sum, f) => sum + sessionCost(fs.readFileSync(f, "utf8")), 0) : null;
}

export function lineCheck(station: Station, cwd = "."): Result {
  const root = mainRoot(path.resolve(cwd));
  const listed = station("list", { cwd: root });
  if (!listed.data) return { exit: listed.exit, data: null, errors: listed.errors, sources: listed.sources };
  const now = Date.now();
  const readAt = new Date(now).toISOString().replace(/\.\d+Z$/, "+00:00");
  const procs = processes();
  const todoDir = sharedPaths(fs.readFileSync(path.join(root, "kitchen.config"), "utf8")).todos ?? "work/todos";
  const minutes = (ms: number) => Math.max(0, Math.round((now - ms) / 60_000));
  const rows: Row[] = listed.data.stations.map((s: Record<string, any>) => {
    const dir = path.join(root, s.path);
    // A worktree's .git file is written once, when station new makes it.
    const made = fs.statSync(path.join(dir, ".git")).birthtimeMs;
    const cook = cookOf(procs, s.slice);
    const ct = Number(git(root, "log", "-1", "--format=%ct", s.head).stdout.trim()) * 1000;
    const todoFile = path.join(root, todoDir, `${s.slice}.json`);
    const event = fs.statSync(path.join(root, EVENTS, `${s.slice}.json`), { throwIfNoEntry: false })?.mtimeMs ?? null;
    const row = {
      slice: s.slice,
      holder: s.holder,
      cook: cook && { pid: cook.pid, since: new Date(cook.start).toISOString(), minutes: minutes(cook.start) },
      ahead: s.ahead,
      uncommitted: s.dirty,
      lastCommit: ct ? { at: new Date(ct).toISOString(), minutes: minutes(ct) } : null,
      todos: fs.existsSync(todoFile) ? progress(JSON.parse(fs.readFileSync(todoFile, "utf8"))) : null,
      spend: spend(dir, made),
      finished: event !== null && event >= made,
    };
    return { ...row, flags: flags(row) };
  });
  const sources = [
    ...listed.sources,
    { source: "ps -ww -axo pid=,lstart=,args=", readAt },
    { source: `${todoDir}/<slice>.json, ${EVENTS}/<slice>.json, omp's sessions for each station`, readAt },
  ];
  return { exit: rows.some((r) => r.flags.length) ? 1 : 0, data: { stations: rows }, errors: [], sources };
}
