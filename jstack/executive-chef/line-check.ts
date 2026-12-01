// The line check in one table: every station, its cook, its commits, its to-dos and its spend, each read from a
// side effect (the process list, git, the published to-do list, omp's session files), never from the cook's
// account of itself. It flags a cook alive over 30 minutes that has committed nothing, a live cook at 80 per cent
// of its cap, and a station whose cook is gone without a finish event: retired without a plate. Under the table,
// every landing no taster has passed yet, oldest first (TASTE-1): done means tasted.
//
// The readers, `flags` and `table` are pure; `lineCheck` is the shell.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Result } from "../cli/commit.ts";
import type { Envelope, StationArgs } from "../cli/jstack.ts";
import { repointed } from "../cli/submodule.ts";
import { cookOf, EVENTS, git, LANDINGS, LANES, type Landing, landings, mainRoot, passes, processes, untasted } from "./kitchen.ts";
import { kitchenConfig } from "./measure.ts";

export const QUIET_MIN = 30;
/** The share of its cap at which a cook is flagged, as a fraction n/d so 2.40 of 3 is not missed by rounding. */
const NEAR_CAP = { n: 4, d: 5 };

export type Row = {
  slice: string;
  holder: string | null;
  /** The cook's process, or null when none runs on the slice's brief. `spend` is its own session's dollars (null
   *  when omp has recorded none yet), `cap` its `--max-cost` (null when launched without one). */
  cook: { pid: number; since: string; minutes: number; spend: number | null; cap: number | null } | null;
  ahead: number | null;
  uncommitted: number;
  /** The station head's commit time, and its age in minutes. */
  lastCommit: { at: string; minutes: number } | null;
  todos: { done: number; total: number } | null;
  /** Dollars across every session omp kept for the station since it was made, every cook's summed; null when omp
   *  recorded none there. Not any one cook's spend: that is `cook.spend`. */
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

/** A cook's cap: the `--max-cost N` on its command line, or null when it has none. */
export function maxCost(args: string): number | null {
  const m = /(?:^|\s)--max-cost(?:=|\s+)(\d+(?:\.\d+)?)(?=\s|$)/.exec(args);
  return m ? Number(m[1]) : null;
}

/** One session file in a station's folder: its name and what it and its subagents spent. */
export type Session = { name: string; cost: number };

/** Every cook's spend on the station since `since`, summed. */
export function stationSpend(sessions: readonly Session[], since: number): number | null {
  const own = sessions.filter((s) => sessionStart(s.name) >= since);
  return own.length ? own.reduce((sum, s) => sum + s.cost, 0) : null;
}

/** A live cook's own spend: the first session begun at or after its process started, the one that process opened.
 *  An earlier cook's sessions on the same station began before it, so they never count here. */
export function cookSpend(sessions: readonly Session[], start: number): number | null {
  const mine = sessions.filter((s) => sessionStart(s.name) >= start).sort((a, b) => sessionStart(a.name) - sessionStart(b.name));
  return mine[0]?.cost ?? null;
}

/** The row's flags: a cook alive over 30 minutes with no commit since it started, a cook at 80 per cent of its cap,
 *  or no cook and no finish event. */
export function flags(r: Omit<Row, "flags">): string[] {
  if (r.cook) {
    const { spend, cap, minutes, since } = r.cook;
    const committed = r.lastCommit && Date.parse(r.lastCommit.at) >= Date.parse(since);
    const out = minutes > QUIET_MIN && !committed ? [`quiet: cook alive ${minutes}m, no commit`] : [];
    if (spend !== null && cap && spend * NEAR_CAP.d >= cap * NEAR_CAP.n) out.push(`near cap: ${cookCost(r.cook)}`);
    return out;
  }
  return r.finished ? [] : ["retired without a plate"];
}

/** A live cook's spend against its cap, `$8.10 of $10`, as the table and the near-cap flag both show it. */
const cookCost = (c: { spend: number | null; cap: number | null }) =>
  `${c.spend === null ? "none" : `$${c.spend.toFixed(2)}`} ${c.cap === null ? "(no cap)" : `of $${c.cap}`}`;

const age = (m: number) => (m < 120 ? `${m}m` : `${Math.round(m / 60)}h`);

/** A landing no taster has passed, and how many minutes ago it landed. */
export type Untasted = Landing & { minutes: number };

/** The table the chef reads, then the landings waiting on a taster. */
export function table(rows: readonly Row[], waiting: readonly Untasted[] = []): string {
  const head = ["station", "cook", "ahead", "uncommitted", "last commit", "to-dos", "spend", "flag"];
  const cells = rows.map((r) => [
    r.slice,
    r.cook ? `alive ${age(r.cook.minutes)} (pid ${r.cook.pid})` : "gone",
    r.ahead === null ? "?" : String(r.ahead),
    String(r.uncommitted),
    r.lastCommit ? `${age(r.lastCommit.minutes)} ago` : "none",
    r.todos ? `${r.todos.done}/${r.todos.total}` : "none",
    r.cook ? cookCost(r.cook) : r.spend === null ? "none" : `$${r.spend.toFixed(2)} all cooks`,
    r.flags.join("; "),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (c: string[]) => c.map((x, i) => x.padEnd(widths[i])).join("  ").trimEnd();
  const flagged = rows.filter((r) => r.flags.length).length;
  const stations = !rows.length ? "no stations" : flagged ? `${flagged} of ${rows.length} stations need you` : `${rows.length} stations${waiting.length ? "" : ", nothing needs you"}`;
  const summary = waiting.length ? `${stations}; ${waiting.length} landing${waiting.length === 1 ? "" : "s"} untasted, the oldest ${age(waiting[0].minutes)} ago` : stations;
  const foot = "spend: a live cook's own session against its --max-cost; with no live cook, every cook's since the station was made";
  const tasting = waiting.length
    ? ["", "untasted landings, oldest first: each waits on a taster's PASS for its commit", ...waiting.map((l) => `  ${l.slice}  landed ${age(l.minutes)} ago  main ${l.to.slice(0, 12)}, the cook's head ${l.head.slice(0, 12)}`)]
    : [];
  return [summary, "", line(head), ...cells.map(line), ...tasting, "", foot].join("\n");
}

// --- the shell -------------------------------------------------------------------------------------------

type Station = (verb: string, a: StationArgs) => Envelope;

/** Each session omp kept for `dir` since `since`, its cost with its subagents' (`<session>/<agent>.jsonl`). */
export function sessions(dir: string, since: number): Session[] {
  const agent = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".omp", "agent");
  const bucket = path.join(agent, "sessions", sessionBucket(os.homedir(), dir));
  if (!fs.existsSync(bucket)) return [];
  const cost = (f: string) => sessionCost(fs.readFileSync(f, "utf8"));
  const out: Session[] = [];
  for (const name of fs.readdirSync(bucket)) {
    if (!name.endsWith(".jsonl") || !(sessionStart(name) >= since)) continue;
    const sub = path.join(bucket, name.slice(0, -".jsonl".length));
    const subs = fs.existsSync(sub) ? fs.readdirSync(sub).filter((s) => s.endsWith(".jsonl") && s !== "changes.jsonl") : [];
    out.push({ name, cost: subs.reduce((sum, s) => sum + cost(path.join(sub, s)), cost(path.join(bucket, name))) });
  }
  return out;
}

export function lineCheck(station: Station, cwd = "."): Result {
  const root = mainRoot(path.resolve(cwd));
  const listed = station("list", { cwd: root });
  if (!listed.data) return { exit: listed.exit, data: null, errors: listed.errors, sources: listed.sources };
  const now = Date.now();
  const readAt = new Date(now).toISOString().replace(/\.\d+Z$/, "+00:00");
  const procs = processes();
  const todoDir = kitchenConfig(fs.readFileSync(path.join(root, "kitchen.config"), "utf8")).paths.shared.todos ?? "work/todos";
  const minutes = (ms: number) => Math.max(0, Math.round((now - ms) / 60_000));
  const rows: Row[] = listed.data.stations.map((s: Record<string, any>) => {
    const dir = path.join(root, s.path);
    // A worktree's .git file is written once, when station new makes it.
    const made = fs.statSync(path.join(dir, ".git")).birthtimeMs;
    const cook = cookOf(procs, s.slice);
    const ct = Number(git(root, "log", "-1", "--format=%ct", s.head).stdout.trim()) * 1000;
    const todoFile = path.join(root, todoDir, `${s.slice}.json`);
    const event = fs.statSync(path.join(root, EVENTS, `${s.slice}.json`), { throwIfNoEntry: false })?.mtimeMs ?? null;
    const spent = sessions(dir, made);
    const row = {
      slice: s.slice,
      holder: s.holder,
      cook: cook && {
        pid: cook.pid,
        since: new Date(cook.start).toISOString(),
        minutes: minutes(cook.start),
        spend: cookSpend(spent, cook.start),
        cap: maxCost(cook.args),
      },
      ahead: s.ahead,
      uncommitted: s.dirty,
      lastCommit: ct ? { at: new Date(ct).toISOString(), minutes: minutes(ct) } : null,
      todos: fs.existsSync(todoFile) ? progress(JSON.parse(fs.readFileSync(todoFile, "utf8"))) : null,
      spend: stationSpend(spent, made),
      finished: event !== null && event >= made,
    };
    return { ...row, flags: flags(row) };
  });
  const sources = [
    ...listed.sources,
    { source: "ps -ww -axo pid=,lstart=,args=", readAt },
    { source: `${todoDir}/<slice>.json, ${EVENTS}/<slice>.json, omp's sessions for each station`, readAt },
    { source: `${LANDINGS}, ${LANES}/<lane>/verdict.md`, readAt },
  ];
  const waiting = untasted(landings(root), passes(root)).map((l) => ({ ...l, minutes: minutes(Date.parse(l.at)) }));
  // A submodule repointed into a station breaks the main checkout for every cook: an error, not a flag.
  const broken = repointed(root);
  const exit = broken.length || rows.some((r) => r.flags.length) || waiting.length ? 1 : 0;
  return { exit, data: { stations: rows, untasted: waiting }, errors: broken, sources };
}
