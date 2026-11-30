// The generic `agents` module: agent health, whatever runs the agents. An adapter (`AgentSource`)
// turns its own sources into sessions; this module counts them, marks the quiet ones stuck, puts the
// ones that need the chef first (longest waiting first), and reads the day's utilisation from history.
// `leases(dir)` is the built-in adapter for station lease files.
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
};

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

/** Pure: the adapter's read, the clock and the history in, the section out. */
export function derive(o: AgentsOptions, read: Read, now: number, history?: Record<string, Point[]>): Agents {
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
  };
}

/** Refuses a folder that find would take as an option or that leaves the repo. */
function folder(dir: string): string {
  const d = dir.replace(/\/+$/, "");
  if (!/^[\w.][\w./-]*$/.test(d) || d.split("/").includes("..")) throw new Error(`agents: the lease folder must be inside the repo, got ${dir}`);
  return d;
}

const time = (v: unknown) => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** `find <dir> -print -exec cat {} ;` over lease files: each path line, then the file's JSON. A held
 *  lease is a working cook (its heartbeat is its activity), a free one an idle station, a done one is
 *  gone. A file that is not a lease is a failed session, never a quiet one. */
export function parseLeases(stdout: string, dir: string): AgentSession[] {
  const parts = stdout.split(new RegExp(`${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^/\\n]+)\\.json\\n`));
  const out: AgentSession[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const id = parts[i]!;
    let l;
    try {
      l = JSON.parse(parts[i + 1]!);
    } catch {
      l = null;
    }
    const base = { id, name: id, kind: typeof l?.harness === "string" && l.harness ? l.harness : "cook" };
    if (!["free", "held", "done"].includes(l?.state)) {
      out.push({ ...base, state: "failed", since: null, lastActivity: null, note: l ? "Lease unreadable: no state free, held or done" : "Lease unreadable: not JSON" });
      continue;
    }
    if (l.state === "done") continue;
    const beat = time(l.heartbeat);
    const busy = typeof l.busy?.verb === "string" ? `running ${l.busy.verb}` : undefined;
    out.push(l.state === "held"
      ? { ...base, state: "working", since: time(l.taken), lastActivity: beat, ...(busy && { note: busy }) }
      : { ...base, state: "idle", since: beat, lastActivity: beat });
  }
  return out;
}

/** The built-in adapter: station lease files, one `<slice>.json` each, in a folder inside the repo. */
export function leases(dir: string): AgentSource {
  const d = folder(dir);
  return {
    from: `${d}/*.json`,
    sources: { leases: { kind: "command", name: "agents-leases" } },
    commands: { "agents-leases": { argv: ["find", d, "-maxdepth", "1", "-name", "*.json", "-print", "-exec", "cat", "{}", ";"], ttl: 10_000 } },
    read: ({ leases: r }) => {
      const ran = r as Ran;
      if (!ran.done) return { sessions: [], missing: [], pending: true };
      // No folder yet means no agents yet: quiet, not a failure.
      if (ran.code !== 0 && /no such file/i.test(ran.stderr)) return { sessions: [], missing: [], pending: false };
      if (ran.code !== 0) return { sessions: [], missing: [{ file: `${d}/*.json`, why: `find exited ${ran.code}: ${(ran.stderr || ran.stdout).trim().split("\n")[0]!.slice(0, 200)}` }], pending: false };
      return { sessions: parseLeases(ran.stdout, d), missing: [], pending: false };
    },
  };
}

/** The module and its adapter's commands. Register the commands in run's allowlist. */
export function agents(o: AgentsOptions) {
  if (!(o.stuckAfterSeconds > 0)) throw new Error("agents: stuckAfterSeconds must be above zero");
  for (const name of ["now", "history"]) if (name in o.source.sources) throw new Error(`agents: an adapter source may not be called ${name}`);
  const history = { kind: "history" as const, keys: KEYS.map((k) => `agents.${k}`), days: 1 };

  const module = defineModule({
    id: "agents",
    title: "Agents",
    icon: Bot,
    summary: "Agent health: who works, who waits on the chef, who is stuck or failed, longest waiting first, and the day's utilisation.",
    sources: { ...o.source.sources, now: { kind: "clock" } as const, history },
    tick: 5_000,
    derive: (s) => {
      const all = s as Record<string, unknown>;
      return derive(o, o.source.read(all, all.now as number), all.now as number, all.history as Record<string, Point[]> | undefined);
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
    ],
    View: lazy(() => import("./view")),
  });
  return { module, commands: o.source.commands ?? {} };
}
