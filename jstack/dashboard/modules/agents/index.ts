// The generic `agents` module: agent health, whatever runs the agents. An adapter (`AgentSource`)
// turns its own sources into sessions; this module counts them, marks the quiet ones stuck, puts the
// ones that need the chef first (longest waiting first), and reads the day's utilisation from history.
// `leases(dir)` is the built-in adapter for station lease files. Each agent's to-do list comes from
// its own folder, one `<agent>.json` each, as omp's kitchen-todos backend (.omp/extensions/todos.ts)
// writes them.
import { Bot } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, Ran, Sources } from "../../core/contract";
import { defineModule } from "../../core/contract";
import type { Point } from "../../core/history";

export type AgentState = "working" | "idle" | "needs-you" | "stuck" | "failed";

/** One agent session as an adapter reports it. Times are ms since the epoch; null when unknown. */
export type AgentSession = {
  id: string;
  name: string;
  /** What the agent is, in the adapter's words: its harness or role. */
  kind: string;
  state: AgentState;
  /** When it entered this state. */
  since: number | null;
  lastActivity: number | null;
  cwd?: string;
  note?: string;
};

export type Missing = { file: string; why: string };
export type Read = { sessions: AgentSession[]; missing: Missing[]; pending: boolean };

/** How a kitchen's orchestrator reaches the module. `read` is pure: its sources (by the names it
 *  declared) and the clock in. Source names `now` and `history` are the module's own. */
export type AgentSource = {
  /** Where the sessions come from, in a few words: shown under the table and in the CLI. */
  from: string;
  sources: Sources;
  commands?: Record<string, CommandSpec>;
  read: (sources: Record<string, unknown>, now: number) => Read;
};

export type AgentsOptions = {
  source: AgentSource;
  /** A working session with no activity for this long is stuck. */
  stuckAfterSeconds: number;
  /** The folder of to-do lists, one `<agent>.json` each: kitchen.config's [paths.shared] todos. */
  todos?: string;
};

export type TodoStatus = "in_progress" | "pending" | "completed" | "abandoned";
export type TodoTask = { content: string; status: TodoStatus; phase: string };
/** One agent's to-do list: in progress first, then pending, then done, each in its list's order.
 *  `at` is when it was written; `problem` says why the file could not be read. */
export type TodoList = { name: string; at: number | null; tasks: TodoTask[]; problem?: string };

export type Row = AgentSession & { waiting: number | null };
export type Counts = { working: number; idle: number; needsYou: number; stuck: number; failed: number };

export type Agents = {
  at: number;
  from: string;
  /** Seconds without activity before a working session counts as stuck. */
  stuckAfter: number;
  pending: boolean;
  missing: Missing[];
  /** Needing the chef first, longest waiting first; then working, then idle. */
  rows: Row[];
  counts: Counts;
  /** Sessions that need the chef now: waiting on the chef, stuck or failed. */
  needs: number;
  /** Failed sessions that failed in the last hour. */
  errorsLastHour: number;
  /** Share of live sessions working over the last 24 h, time-weighted, in percent; null with none. */
  utilisation: number | null;
  /** Utilisation in percent at each recorded change, ending now. */
  utilisationTrend: Point[];
  /** Sessions needing the chef at each recorded change, ending now. */
  needsTrend: Point[];
  /** Every agent's to-do list, by name. */
  todos: TodoList[];
  /** Where the to-do lists come from. */
  todosFrom: string;
};

const KEYS = ["working", "idle", "needsYou", "stuck", "failed"] as const;
const STATE_KEY: Record<AgentState, keyof Counts> = { working: "working", idle: "idle", "needs-you": "needsYou", stuck: "stuck", failed: "failed" };
const DAY = 86_400_000;

/** A duration as people say it: "12 min", "5 h", "29 days". */
export const age = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};

/** History is a step series per key: a value holds until the next point. Walks every key's points in
 *  time order and ends with the live counts at `now`. */
function steps(history: Record<string, Point[]> | undefined, live: Counts, now: number): { t: number; c: Counts }[] {
  const all = KEYS.flatMap((k) => (history?.[`agents.${k}`] ?? []).filter((p) => p.t > now - DAY && p.t < now).map((p) => ({ k, ...p })));
  all.sort((a, b) => a.t - b.t);
  const out: { t: number; c: Counts }[] = [];
  const c: Counts = { working: 0, idle: 0, needsYou: 0, stuck: 0, failed: 0 };
  for (const p of all) {
    c[p.k] = p.v;
    if (out.at(-1)?.t === p.t) out.at(-1)!.c = { ...c };
    else out.push({ t: p.t, c: { ...c } });
  }
  out.push({ t: now, c: live });
  return out;
}

const liveOf = (c: Counts) => c.working + c.idle + c.needsYou + c.stuck;
const needsOf = (c: Counts) => c.needsYou + c.stuck + c.failed;

/** Pure: the adapter's read, the clock, the history and the to-do lists in, the section out. */
export function derive(o: AgentsOptions, read: Read, now: number, history?: Record<string, Point[]>, todos: TodoList[] = []): Agents {
  const limit = o.stuckAfterSeconds * 1000;
  const rows = read.sessions.map((s): Row => {
    if (s.state === "working" && (s.lastActivity === null || now - s.lastActivity > limit)) {
      const quiet = s.lastActivity === null ? "No activity recorded" : `No activity for ${age(now - s.lastActivity)}`;
      return { ...s, state: "stuck", since: s.lastActivity, note: s.note ? `${quiet} (${s.note})` : quiet, waiting: s.lastActivity };
    }
    return { ...s, waiting: s.state === "stuck" ? (s.lastActivity ?? s.since) : s.since };
  });
  const rank = (r: Row) => (r.state === "working" ? 1 : r.state === "idle" ? 2 : 0);
  // Unknown start sorts first: it has waited at least as long as anything known.
  rows.sort((a, b) => rank(a) - rank(b) || (a.waiting ?? -Infinity) - (b.waiting ?? -Infinity) || a.name.localeCompare(b.name));
  const counts: Counts = { working: 0, idle: 0, needsYou: 0, stuck: 0, failed: 0 };
  for (const r of rows) counts[STATE_KEY[r.state]]++;

  const series = steps(history, counts, now);
  let busy = 0;
  let present = 0;
  for (let i = 0; i + 1 < series.length; i++) {
    const dt = series[i + 1]!.t - series[i]!.t;
    busy += series[i]!.c.working * dt;
    present += liveOf(series[i]!.c) * dt;
  }
  return {
    at: now,
    from: o.source.from,
    stuckAfter: o.stuckAfterSeconds,
    pending: read.pending,
    missing: read.missing,
    rows,
    counts,
    needs: needsOf(counts),
    errorsLastHour: rows.filter((r) => r.state === "failed" && r.since !== null && now - r.since <= 3_600_000).length,
    utilisation: present ? Math.round((100 * busy) / present) : null,
    utilisationTrend: series.filter((p) => liveOf(p.c)).map((p) => ({ t: p.t, v: Math.round((100 * p.c.working) / liveOf(p.c)) })),
    needsTrend: series.map((p) => ({ t: p.t, v: needsOf(p.c) })),
    todos,
    todosFrom: `${o.todos ?? TODOS}/*.json`,
  };
}

/** Refuses a folder that find would take as an option or that leaves the repo. */
function folder(dir: string, what: string): string {
  const d = dir.replace(/\/+$/, "");
  if (!/^[\w.][\w./-]*$/.test(d) || d.split("/").includes("..")) throw new Error(`agents: the ${what} folder must be inside the repo, got ${dir}`);
  return d;
}

const time = (v: unknown) => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null;

/** Lists every `<name>.json` in a folder: `find <dir> -print -exec cat {} ;` prints each path line, then the file. */
export const findJson = (d: string): CommandSpec => ({ argv: ["find", d, "-maxdepth", "1", "-name", "*.json", "-print", "-exec", "cat", "{}", ";"], ttl: 10_000 });

/** A find over a folder: pending until it has run, no folder as no files (quiet, not a failure), any
 *  other failure as missing. */
export function found(ran: Ran, d: string): { stdout: string; missing: Missing[]; pending: boolean } {
  if (!ran.done) return { stdout: "", missing: [], pending: true };
  if (ran.code !== 0 && /no such file/i.test(ran.stderr)) return { stdout: "", missing: [], pending: false };
  if (ran.code !== 0) return { stdout: "", missing: [{ file: `${d}/*.json`, why: `find exited ${ran.code}: ${(ran.stderr || ran.stdout).trim().split("\n")[0]!.slice(0, 200)}` }], pending: false };
  return { stdout: ran.stdout, missing: [], pending: false };
}

/** Splits findJson's output into each file's name and JSON object; `json` is undefined when the file
 *  is not JSON, null when it is JSON but not an object. */
export function jsonFiles(stdout: string, dir: string): { id: string; json: Json | null | undefined }[] {
  const parts = stdout.split(new RegExp(`${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^/\\n]+)\\.json\\n`));
  const out: { id: string; json: Json | null | undefined }[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    let json: unknown;
    try {
      json = JSON.parse(parts[i + 1]!);
    } catch {
      json = undefined;
    }
    out.push({ id: parts[i]!, json: json === undefined || isObj(json) ? json : null });
  }
  return out;
}

/** Lease files: a held lease is a working cook (its heartbeat is its activity), a free one an idle
 *  station, a done one is gone. A file that is not a lease is a failed session, never a quiet one. */
export function parseLeases(stdout: string, dir: string): AgentSession[] {
  const out: AgentSession[] = [];
  for (const { id, json: l } of jsonFiles(stdout, dir)) {
    const base = { id, name: id, kind: typeof l?.harness === "string" && l.harness ? l.harness : "cook" };
    const state = l?.state;
    if (!l || (state !== "free" && state !== "held" && state !== "done")) {
      out.push({ ...base, state: "failed", since: null, lastActivity: null, note: l === undefined ? "Lease unreadable: not JSON" : "Lease unreadable: no state free, held or done" });
      continue;
    }
    if (state === "done") continue;
    const beat = time(l.heartbeat);
    const busy = isObj(l.busy) && typeof l.busy.verb === "string" ? `running ${l.busy.verb}` : undefined;
    out.push(state === "held"
      ? { ...base, state: "working", since: time(l.taken), lastActivity: beat, ...(busy && { note: busy }) }
      : { ...base, state: "idle", since: beat, lastActivity: beat });
  }
  return out;
}

const TODOS = "work/todos";
const TODO_RANK: Record<TodoStatus, number> = { in_progress: 0, pending: 1, completed: 2, abandoned: 3 };
/** A task's status as the page and CLI say it. */
export const TODO_WORD: Record<TodoStatus, string> = { in_progress: "in progress", pending: "pending", completed: "done", abandoned: "dropped" };
const isTask = (t: unknown): t is { content: string; status: TodoStatus } =>
  isObj(t) && typeof t.content === "string" && typeof t.status === "string" && Object.hasOwn(TODO_RANK, t.status);
/** A phase's tasks. omp's own to-do tool writes them as `items`, so a list a coordinator wrote by hand from it
 *  reads the same as one the kitchen-todos backend published as `tasks`. */
const tasksOf = (p: unknown) => (isObj(p) ? (p.tasks ?? p.items) : undefined);
const isPhase = (p: unknown): p is { name: string } =>
  isObj(p) && typeof p.name === "string" && Array.isArray(tasksOf(p)) && (tasksOf(p) as unknown[]).every(isTask);

/** To-do files, `{ name, at, phases }` each, by file name. Tasks are flattened with their phase and
 *  ordered in progress, pending, done, keeping the list's order within each. A file that is not a list
 *  says so, never shows as an empty one. */
export function parseTodos(stdout: string, dir: string): TodoList[] {
  const lists = jsonFiles(stdout, dir).map(({ id, json: f }): TodoList => {
    const base = { name: id, at: time(f?.at) };
    const phases = f?.phases;
    if (f === undefined) return { ...base, tasks: [], problem: "To-do list unreadable: not JSON" };
    if (!Array.isArray(phases) || !phases.every(isPhase)) return { ...base, tasks: [], problem: "To-do list unreadable: no phases of tasks with content and status" };
    const tasks = phases.flatMap((p) => (tasksOf(p) as { content: string; status: TodoStatus }[]).map((t) => ({ content: t.content, status: t.status, phase: p.name })));
    return { ...base, tasks: tasks.sort((a, b) => TODO_RANK[a.status] - TODO_RANK[b.status]) };
  });
  return lists.sort((a, b) => a.name.localeCompare(b.name));
}

/** The built-in adapter: station lease files, one `<slice>.json` each, in a folder inside the repo. */
export function leases(dir: string): AgentSource {
  const d = folder(dir, "lease");
  return {
    from: `${d}/*.json`,
    sources: { leases: { kind: "command", name: "agents-leases" } },
    commands: { "agents-leases": findJson(d) },
    read: ({ leases: r }) => {
      const { stdout, ...rest } = found(r as Ran, d);
      return { sessions: parseLeases(stdout, d), ...rest };
    },
  };
}

/** The module and its commands: the adapter's and the to-do lists'. Register them in run's allowlist. */
export function agents(o: AgentsOptions) {
  if (!(o.stuckAfterSeconds > 0)) throw new Error("agents: stuckAfterSeconds must be above zero");
  for (const name of ["now", "history", "todos"]) if (name in o.source.sources) throw new Error(`agents: an adapter source may not be called ${name}`);
  const history = { kind: "history" as const, keys: KEYS.map((k) => `agents.${k}`), days: 1 };
  const td = folder(o.todos ?? TODOS, "to-do");
  const opts = { ...o, todos: td };

  const module = defineModule({
    id: "agents",
    title: "Agents",
    icon: Bot,
    summary: "Agent health: who works, who waits on the chef, who is stuck or failed, longest waiting first, the day's utilisation, and each agent's to-do list.",
    sources: { ...o.source.sources, now: { kind: "clock" } as const, history, todos: { kind: "command", name: "agents-todos" } as const },
    tick: 5_000,
    derive: (s) => {
      const all = s as Record<string, unknown>;
      const now = all.now as number;
      const r = o.source.read(all, now);
      const t = found(all.todos as Ran, td);
      return derive(opts, { ...r, missing: [...r.missing, ...t.missing] }, now, all.history as Record<string, Point[]> | undefined, parseTodos(t.stdout, td));
    },
    record: (s) => Object.fromEntries(KEYS.map((k) => [`agents.${k}`, s.counts[k]])),
    badge: (s) => (s.missing.length && !s.rows.length ? "failed" : s.needs || null),
    tile: (s) => {
      const metric = { value: s.needs, unit: "need you", trend: s.needsTrend, good: "down" as const };
      if (s.missing.length && !s.rows.length) return { label: "Agents", value: "failed", tone: "bad", metric };
      if (s.pending) return { label: "Agents", value: "…", tone: "run" };
      const total = s.rows.length;
      const value = s.needs ? `${s.needs} need you` : total ? `${s.counts.working} of ${total} working` : "none running";
      const tone = s.counts.stuck || s.counts.failed ? "bad" : s.counts.needsYou ? "warn" : total ? "ok" : "";
      return { label: "Agents", value, tone, metric };
    },
    text: (s) => [
      ...s.missing.map((m) => ["missing", m.file, m.why]),
      ["working", String(s.counts.working), "idle", String(s.counts.idle), "need you", String(s.counts.needsYou), "stuck", String(s.counts.stuck), "failed", String(s.counts.failed)],
      ["utilisation, 24 h", s.utilisation === null ? "no data" : `${s.utilisation}%`, "errors, last hour", String(s.errorsLastHour)],
      ["agent", "kind", "state", "for", "last activity", "note"],
      ...s.rows.map((r) => [r.name, r.kind, r.state, r.waiting === null ? "" : age(s.at - r.waiting), r.lastActivity === null ? "" : `${age(s.at - r.lastActivity)} ago`, r.note ?? ""]),
      ...s.todos.flatMap((l) => [
        ["to-dos", l.name, l.problem ?? (l.at === null ? "" : `updated ${age(s.at - l.at)} ago`)],
        ...l.tasks.map((t) => ["", TODO_WORD[t.status], t.content, t.phase]),
      ]),
    ],
    View: lazy(() => import("./view")),
  });
  return { module, commands: { ...o.source.commands, "agents-todos": findJson(td) } };
}
