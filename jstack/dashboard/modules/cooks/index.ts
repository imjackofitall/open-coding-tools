// The generic `cooks` module: who is working where. One row per station worktree, with its branch,
// last commit, uncommitted changes and lease. Git is read through three allowlisted commands, each
// run with execFile and never a shell. The kitchen's adapter names its stations folder, its lease
// folder and when a held lease counts as stuck.
import { Users } from "lucide-react";
import { lazy } from "react";
import { z } from "zod";
import type { CommandSpec, Ran } from "../../core/contract";
import { defineModule } from "../../core/contract";

export type CooksAdapter = {
  /** The folder of station worktrees, relative to the repo root: one worktree per subfolder. */
  stations: string;
  /** The folder of lease files, one `<station>.json` each; null when the kitchen keeps none. */
  leases: string | null;
  /** A held lease whose heartbeat is older than this is stuck. */
  staleSeconds: number;
};

type Missing = { file: string; why: string };

export type Lease =
  | { state: "free" | "held" | "done"; holder: string; harness: string; heartbeat: number | null; busy: { verb: string; since: number | null } | null }
  | { unreadable: string };

export type Cook = {
  name: string;
  path: string;
  /** Null when detached or when git does not list it. */
  branch: string | null;
  head: string | null;
  /** When HEAD was committed, ms since the epoch. */
  committed: number | null;
  /** Tracked files changed, and untracked files. Null when git could not read the station. */
  dirty: number | null;
  untracked: number | null;
  /** Null when the station has no lease file. */
  lease: Lease | null;
  /** Why the chef should look, or null. */
  needs: string | null;
  notes: string[];
};

export type Cooks = {
  at: number;
  stations: string;
  pending: boolean;
  rows: Cook[];
  /** Git could not be read, so the rows are not the whole story. */
  missing: Missing[];
  /** Lease files were not read; rows show git's view only. */
  leases: Missing | null;
};

/** Refuses a folder that find would take as an option or that leaves the repo. */
function folder(dir: string, what: string): string {
  const d = dir.replace(/\/+$/, "");
  if (!/^[\w.][\w./-]*$/.test(d) || d.split("/").includes("..")) throw new Error(`cooks: ${what} must be a folder inside the repo, got ${dir}`);
  return d;
}

const LeaseFile = z.object({
  state: z.enum(["free", "held", "done"]),
  holder: z.string().default(""),
  harness: z.string().default(""),
  heartbeat: z.string().optional(),
  busy: z.object({ verb: z.string(), since: z.string().optional() }).nullish(),
});

const time = (iso: string | undefined) => {
  const t = iso === undefined ? NaN : Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** `git worktree list --porcelain`: blocks split by a blank line, the main checkout first. */
export function parseWorktrees(stdout: string) {
  return stdout
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split("\n");
      const get = (key: string) => lines.find((l) => l === key || l.startsWith(`${key} `))?.slice(key.length + 1);
      return { path: get("worktree") ?? "", head: get("HEAD") ?? null, branch: get("branch")?.replace(/^refs\/heads\//, "") ?? null, locked: get("locked") !== undefined, prunable: get("prunable") !== undefined };
    })
    .filter((w) => w.path);
}

/** The sweep: for each folder, its path line, then `git status --porcelain=v2` lines, then
 *  `# commit.time <s>`, printed only when both git commands ran. */
export function parseSweep(stdout: string, dir: string) {
  const out = new Map<string, { committed: number | null; dirty: number; untracked: number }>();
  let cur: { committed: number | null; dirty: number; untracked: number } | undefined;
  for (const line of stdout.split("\n")) {
    if (line.startsWith(`${dir}/`)) out.set(line.slice(dir.length + 1), (cur = { committed: null, dirty: 0, untracked: 0 }));
    else if (!cur) continue;
    else if (line.startsWith("# commit.time ")) cur.committed = Number(line.slice(14)) * 1000 || null;
    else if (line.startsWith("? ")) cur.untracked++;
    else if (/^[12u] /.test(line)) cur.dirty++;
  }
  return out;
}

/** `find <dir> -print -exec cat {} ;`: each file's path line, then its text. A JSON string holds no
 *  raw newline, so the path pattern cannot match inside a lease even when a file lacks its last newline. */
export function parseLeases(stdout: string, dir: string): Map<string, Lease> {
  const parts = stdout.split(new RegExp(`${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^/\\n]+)\\.json\\n`));
  const out = new Map<string, Lease>();
  for (let i = 1; i < parts.length; i += 2) {
    let lease: Lease;
    try {
      const l = LeaseFile.parse(JSON.parse(parts[i + 1]!));
      lease = { state: l.state, holder: l.holder, harness: l.harness, heartbeat: time(l.heartbeat), busy: l.busy ? { verb: l.busy.verb, since: time(l.busy.since) } : null };
    } catch (e) {
      lease = { unreadable: e instanceof SyntaxError ? "not JSON" : "not a lease (needs state free, held or done)" };
    }
    out.set(parts[i]!, lease);
  }
  return out;
}

const failure = (r: Ran & { done: true }) => (r.stderr || r.stdout).trim().split("\n")[0]!.slice(0, 200) || `exited ${r.code}`;

type Inputs = { worktrees: Ran; sweep: Ran; leases?: Ran; now: number };

/** Pure: the three commands' latest results and the clock in, the rows out, what needs the chef first. */
export function derive(a: CooksAdapter, { worktrees, sweep, leases, now }: Inputs): Cooks {
  const dir = folder(a.stations, "stations");
  const missing: Missing[] = [];
  const read = (r: Ran, file: string) => {
    if (!r.done) return undefined;
    if (r.code === 0) return r.stdout;
    missing.push({ file, why: `git exited ${r.code}: ${failure(r)}` });
    return undefined;
  };
  const wtOut = read(worktrees, "git worktree list --porcelain");
  const sweepOut = read(sweep, `${dir}/*/ (git status, git log)`);

  let leaseNote: Missing | null = null;
  let leaseMap = new Map<string, Lease>();
  if (a.leases && leases?.done) {
    const file = `${folder(a.leases, "leases")}/*.json`;
    if (leases.code === 0) leaseMap = parseLeases(leases.stdout, folder(a.leases, "leases"));
    else leaseNote = { file, why: /no such file/i.test(leases.stderr) ? "No lease files: the folder does not exist yet. Rows show git's view only." : failure(leases) };
  }

  const all = wtOut === undefined ? [] : parseWorktrees(wtOut);
  const prefix = `${all[0]?.path ?? ""}/${dir}/`;
  const trees = new Map(all.filter((w) => w.path.startsWith(prefix) && !w.path.slice(prefix.length).includes("/")).map((w) => [w.path.slice(prefix.length), w]));
  const swept = sweepOut === undefined ? new Map<string, never>() : parseSweep(sweepOut, dir);
  const names = new Set([...trees.keys(), ...swept.keys(), ...[...leaseMap].filter(([, l]) => !("state" in l) || l.state !== "done").map(([n]) => n)]);

  const rows = [...names].map((name): Cook => {
    const wt = trees.get(name);
    const st = wt ? swept.get(name) : undefined; // a folder git does not list reads the main checkout's status: never shown
    const lease = leaseMap.get(name) ?? null;
    const notes = [wt?.locked && "locked", wt && !wt.branch && "detached"].filter((n): n is string => !!n);
    let needs: string | null = null;
    if (lease && "unreadable" in lease) needs = `Lease unreadable: ${lease.unreadable}`;
    else if (lease?.state === "held" && (lease.heartbeat === null || now - lease.heartbeat > a.staleSeconds * 1000))
      needs = lease.heartbeat === null ? "Held, no heartbeat" : `Stuck: no heartbeat for ${Math.round((now - lease.heartbeat) / 60_000)} min`;
    else if (!wt && swept.has(name)) needs = wtOut === undefined ? null : "Not a git worktree";
    else if (wt && sweepOut !== undefined && !swept.has(name)) needs = wt.prunable ? "Folder gone (prunable)" : "Folder gone";
    else if (wt && st && st.committed === null) needs = "Git could not read it";
    else if (!wt && !swept.has(name) && lease && wtOut !== undefined) needs = "Lease without a station";
    return {
      name,
      path: `${dir}/${name}`,
      branch: wt?.branch ?? null,
      head: wt?.head?.slice(0, 8) ?? null,
      committed: st?.committed ?? null,
      dirty: st && st.committed !== null ? st.dirty : null,
      untracked: st && st.committed !== null ? st.untracked : null,
      lease,
      needs,
      notes,
    };
  });
  rows.sort((x, y) => Number(!x.needs) - Number(!y.needs) || (y.committed ?? 0) - (x.committed ?? 0) || x.name.localeCompare(y.name));
  return { at: now, stations: dir, pending: !worktrees.done || !sweep.done, rows, missing, leases: leaseNote };
}

const age = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};

/** One-line lease summary for the CLI and the view's tooltip. */
export function leaseText(l: Lease | null, now: number): string {
  if (!l) return "no lease";
  if ("unreadable" in l) return `unreadable: ${l.unreadable}`;
  const who = l.holder ? ` by ${l.holder}${l.harness ? ` (${l.harness})` : ""}` : "";
  const beat = l.heartbeat === null ? "" : `, beat ${age(now - l.heartbeat)} ago`;
  return `${l.state}${who}${beat}${l.busy ? `, running ${l.busy.verb}` : ""}`;
}

/** The module and its commands, for one kitchen's adapter. Register the commands in run's allowlist. */
export function cooks(adapter: CooksAdapter) {
  const dir = folder(adapter.stations, "stations");
  const leaseDir = adapter.leases === null ? null : folder(adapter.leases, "leases");
  if (!(adapter.staleSeconds > 0)) throw new Error("cooks: staleSeconds must be above zero");

  const commands: Record<string, CommandSpec> = {
    "cooks-worktrees": { argv: ["git", "worktree", "list", "--porcelain"], ttl: 10_000 },
    // --no-optional-locks: the display never takes a cook's index.lock.
    "cooks-sweep": {
      argv: ["find", dir, "-mindepth", "1", "-maxdepth", "1", "-type", "d", "-print",
        "-exec", "git", "--no-optional-locks", "-C", "{}", "status", "--porcelain=v2", ";",
        "-exec", "git", "-C", "{}", "log", "-1", "--format=# commit.time %ct", ";"],
      ttl: 15_000,
    },
    ...(leaseDir && { "cooks-leases": { argv: ["find", leaseDir, "-maxdepth", "1", "-name", "*.json", "-print", "-exec", "cat", "{}", ";"], ttl: 10_000 } }),
  };

  const module = defineModule({
    id: "cooks",
    title: "Cooks",
    icon: Users,
    summary: "Who is working where: each station's branch, last commit, uncommitted changes and lease, stuck ones first.",
    sources: {
      worktrees: { kind: "command", name: "cooks-worktrees" },
      sweep: { kind: "command", name: "cooks-sweep" },
      ...(leaseDir && { leases: { kind: "command" as const, name: "cooks-leases" } }),
      now: { kind: "clock" },
    },
    tick: 5_000,
    derive: (s) => derive(adapter, s as Inputs),
    badge: (s) => (s.missing.length ? "failed" : s.rows.filter((r) => r.needs).length || null),
    tile: (s) => {
      const n = s.rows.filter((r) => r.needs).length;
      if (s.missing.length) return { label: "Cooks", value: "failed", tone: "bad" };
      if (s.pending) return { label: "Cooks", value: "…", tone: "run" };
      return n ? { label: "Cooks", value: `${n} need you`, tone: "warn" } : { label: "Stations", value: s.rows.length, tone: "ok" };
    },
    text: (s) => [
      ...s.missing.map((m) => ["missing", m.file, m.why]),
      ...(s.leases ? [["missing", s.leases.file, s.leases.why]] : []),
      ["station", "needs", "branch", "last commit", "changed", "untracked", "lease"],
      ...s.rows.map((r) => [
        r.name,
        r.needs ?? "",
        r.branch ?? (r.notes.includes("detached") ? `detached ${r.head}` : "?"),
        r.committed === null ? "?" : `${age(s.at - r.committed)} ago`,
        r.dirty === null ? "?" : String(r.dirty),
        r.untracked === null ? "?" : String(r.untracked),
        leaseText(r.lease, s.at),
      ]),
    ],
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
