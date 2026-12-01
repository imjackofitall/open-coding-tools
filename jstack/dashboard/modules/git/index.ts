// The generic `git` module: the kitchen's branch against its remote, what is uncommitted, its
// worktrees, its last commits and its submodules. Every value is git's own output, parsed in `derive`.
//
// No network: ahead and behind come from the last fetch. Every command carries --no-optional-locks,
// so a poll never takes index.lock from under a cook's commit.
//
// Requirement: GIT-1 A dirty tree and a moved submodule pointer show
// The module SHALL show the branch, its ahead and behind against the kitchen's remote, the count of
// uncommitted paths, each worktree with its branch and last commit, the last commits, and each
// submodule with whether its checkout has moved off the commit the kitchen records. A command that
// fails or prints something else MUST show as failed and name the command, never as zero or empty.
// Relied on: GIT-1 shows a dirty tree, a moved submodule pointer, unpushed commits and a worktree
// Relied on: GIT-1 shows a failed or odd command as failed, naming it, never as a clean tree
import { GitBranch } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, DashConfig, Ran, Tone } from "../../core/contract";
import { defineModule } from "../../core/contract";

const GIT = ["git", "--no-optional-locks"] as const;
const LOG = 10;

/** The module's commands, read-only and fixed. They run from the kitchen's root (`repo.root`). */
export const commands = {
  "git-status": { argv: [...GIT, "status", "--porcelain=v2", "--branch"], ttl: 5_000 },
  "git-worktrees": { argv: [...GIT, "worktree", "list", "--porcelain"], ttl: 15_000 },
  // The tip of every ref and every worktree's HEAD with its commit time: the worktrees' ages.
  "git-tips": { argv: [...GIT, "log", "--no-walk", "--all", "--format=%H%x1f%ct"], ttl: 15_000 },
  "git-log": { argv: [...GIT, "log", `-n${LOG}`, "--format=%h%x1f%ct%x1f%an%x1f%s"], ttl: 10_000 },
  "git-submodules": { argv: [...GIT, "submodule", "status"], ttl: 15_000 },
  // The checkout the display reads, to mark it among the worktrees.
  "git-here": { argv: [...GIT, "rev-parse", "--show-toplevel"], ttl: 60_000 },
} satisfies Record<string, CommandSpec>;

type Name = keyof typeof commands;
/** A command as the chef would type it, for a Missing state. */
export const line = (name: Name) => commands[name].argv.filter((a) => a !== "--no-optional-locks").join(" ");

export type Failed = { ok: false; pending: boolean; why: string; command: string };
export type Part<T> = { ok: true; value: T } | Failed;

/** `upstream` null: the branch tracks nothing. `ahead` null: its upstream is gone from the last fetch. */
export type Head = { branch: string | null; oid: string; upstream: string | null; onRemote: boolean; ahead: number | null; behind: number | null; uncommitted: number };
/** `path`: absolute; `name`: its folder's name. `here`: the checkout the display reads.
 *  `committed`: the HEAD commit's time, ms since the epoch. `branch` null: detached. */
export type Worktree = { path: string; name: string; here: boolean; branch: string | null; head: string; committed: number | null; locked: boolean; prunable: boolean };
export type Commit = { sha: string; committed: number; author: string; subject: string };
/** moved: the checkout is not the commit the kitchen records. */
export type Submodule = { path: string; sha: string; state: "moved" | "recorded" | "uninitialised" | "conflict"; describe: string | null };
export type Git = { remote: string; head: Part<Head>; worktrees: Part<Worktree[]>; commits: Part<Commit[]>; submodules: Part<Submodule[]> };

class Odd extends Error {}
/** Throws inside a parser: the command printed something else, and `part` says so. */
export const odd = (what: string): never => {
  throw new Odd(what);
};

/** A command's result through `parse`, or why it is missing. The dora module reads through it too. */
export function part<T>(command: string, r: Ran, parse: (stdout: string) => T): Part<T> {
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

export const lines = (s: string) => s.split("\n").filter((l) => l !== "");
export const int = (s: string | undefined) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : odd(`not a number: ${s}`));

export function parseStatus(stdout: string, remote: string): Head {
  const head: Record<string, string> = {};
  let uncommitted = 0;
  for (const l of lines(stdout)) {
    const h = /^# branch\.(\w+) (.*)$/.exec(l);
    if (h) head[h[1]!] = h[2]!;
    else if (/^[12u?] /.test(l)) uncommitted++;
  }
  if (!head.oid || !head.head) odd("no branch header");
  const ab = head.ab ? (/^\+(\d+) -(\d+)$/.exec(head.ab) ?? odd(`branch.ab ${head.ab}`)) : null;
  const upstream = head.upstream ?? null;
  return {
    branch: head.head === "(detached)" ? null : head.head!,
    oid: head.oid!,
    upstream,
    onRemote: !!upstream?.startsWith(`${remote}/`),
    ahead: ab ? int(ab[1]) : null,
    behind: ab ? int(ab[2]) : null,
    uncommitted,
  };
}

/** `git worktree list --porcelain`, one record a block, the main checkout first. `path` "": the block
 *  has no worktree line. `head` undefined: a bare repository, with no checkout. */
export const worktreeBlocks = (stdout: string) =>
  stdout.split("\n\n").map(lines).filter((b) => b.length).map((b) => {
    const get = (key: string) => b.find((l) => l === key || l.startsWith(`${key} `))?.slice(key.length + 1);
    return { path: get("worktree") ?? "", head: get("HEAD"), branch: get("branch")?.replace(/^refs\/heads\//, "") ?? null, locked: get("locked") !== undefined, prunable: get("prunable") !== undefined };
  });

/** `here`: `git rev-parse --show-toplevel`, or null when it was not read (then no worktree is marked). */
export function parseWorktrees(stdout: string, tips: string, here: string | null = null): Worktree[] {
  const times = new Map<string, number>();
  for (const l of lines(tips)) {
    const [sha, ct] = l.split("\x1f");
    times.set(sha!, int(ct) * 1000);
  }
  const blocks = worktreeBlocks(stdout);
  if (!blocks.length) odd("no worktree");
  return blocks.flatMap(({ path, head, ...w }): Worktree[] => {
    if (!path) odd("a block without a worktree line");
    if (head === undefined) return [];
    return [{ path, name: path.slice(path.lastIndexOf("/") + 1), here: path === here, head, committed: times.get(head) ?? null, ...w }];
  });
}

export const parseLog = (stdout: string): Commit[] =>
  lines(stdout).map((l) => {
    const [sha, ct, author, ...subject] = l.split("\x1f");
    if (!sha || author === undefined) odd(`log line ${l.slice(0, 40)}`);
    return { sha: sha!, committed: int(ct) * 1000, author: author!, subject: subject.join("\x1f") };
  });

const STATE = { " ": "recorded", "+": "moved", "-": "uninitialised", U: "conflict" } as const;

export const parseSubmodules = (stdout: string): Submodule[] =>
  lines(stdout).map((l) => {
    const m = /^([ +\-U])([0-9a-f]{7,64}) (.+?)(?: \((.*)\))?$/.exec(l) ?? odd(`submodule line ${l.slice(0, 60)}`);
    return { path: m[3]!, sha: m[2]!, state: STATE[m[1] as keyof typeof STATE], describe: m[4] ?? null };
  });

export function derive(remote: string, s: Record<"status" | "worktrees" | "tips" | "log" | "submodules" | "here", Ran>): Git {
  const tips = part(line("git-tips"), s.tips, (t) => t);
  const here = s.here.done && s.here.code === 0 ? s.here.stdout.trim() : null;
  return {
    remote,
    head: part(line("git-status"), s.status, (out) => parseStatus(out, remote)),
    worktrees: tips.ok ? part(line("git-worktrees"), s.worktrees, (out) => parseWorktrees(out, tips.value, here)) : tips,
    commits: part(line("git-log"), s.log, parseLog),
    submodules: part(line("git-submodules"), s.submodules, parseSubmodules),
  };
}

const moved = (s: Git) => (s.submodules.ok ? s.submodules.value.filter((m) => m.state !== "recorded").length : 0);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Against the remote, in words, from the last fetch. */
export function against(h: Head, remote: string): string {
  if (!h.branch) return "detached HEAD, no branch to compare";
  if (!h.upstream) return `${h.branch} tracks nothing on ${remote}`;
  if (!h.onRemote) return `tracks ${h.upstream}, not ${remote}`;
  if (h.ahead === null) return `${h.upstream} is gone`;
  if (!h.ahead && !h.behind) return `level with ${h.upstream}`;
  return `${h.ahead} ahead, ${h.behind} behind ${h.upstream}`;
}

function tile(s: Git): { value: string; tone: Tone } {
  const h = s.head;
  if (!h.ok) return { value: h.pending ? "…" : "failed", tone: h.pending ? "run" : "bad" };
  const off = moved(s);
  const words = [
    h.value.uncommitted && `${h.value.uncommitted} uncommitted`,
    h.value.ahead && `${h.value.ahead} unpushed`,
    h.value.behind && `${h.value.behind} behind`,
    off && plural(off, "submodule") + " off",
  ].filter(Boolean);
  return { value: words.join(", ") || "clean", tone: words.length || !h.value.onRemote ? "warn" : "ok" };
}

export const iso = (ms: number | null) => (ms === null ? "unknown" : `${new Date(ms).toISOString().slice(0, 16)}Z`);
export const failedRow = (what: string, p: Failed) => [what, p.pending ? "reading" : "failed", `${p.command}: ${p.why}`];

/** The module for one kitchen: its remote comes from `dash.config.ts` (`repo.remote`); its
 *  commands run from `repo.root` because the core runs every command there. */
export function git(repo: Pick<DashConfig["repo"], "remote">) {
  return defineModule({
    id: "git",
    title: "Git",
    icon: GitBranch,
    summary: "Branch against the remote, uncommitted paths, worktrees, last commits and submodules.",
    sources: {
      status: { kind: "command", name: "git-status" },
      worktrees: { kind: "command", name: "git-worktrees" },
      tips: { kind: "command", name: "git-tips" },
      log: { kind: "command", name: "git-log" },
      submodules: { kind: "command", name: "git-submodules" },
      here: { kind: "command", name: "git-here" },
    },
    tick: 5_000,
    derive: (s) => derive(repo.remote, s),
    // Waiting on the chef: uncommitted paths first, then commits not on the remote.
    badge: (s) => (!s.head.ok ? (s.head.pending ? null : "failed") : s.head.value.uncommitted || (s.head.value.ahead ? "unpushed" : null)),
    tile: (s) => ({ label: s.head.ok ? (s.head.value.branch ?? "detached") : "Git", ...tile(s) }),
    text: (s) => [
      ...(s.head.ok
        ? [["branch", s.head.value.branch ?? `detached at ${s.head.value.oid.slice(0, 7)}`], ["remote", `${against(s.head.value, s.remote)} (last fetch)`], ["uncommitted", String(s.head.value.uncommitted)]]
        : [failedRow("branch", s.head)]),
      ...(s.submodules.ok ? s.submodules.value.map((m) => ["submodule", m.path, m.state, m.sha.slice(0, 7)]) : [failedRow("submodules", s.submodules)]),
      ...(s.worktrees.ok ? s.worktrees.value.map((w) => ["worktree", w.here ? `${w.name} (this checkout)` : w.name, w.path, w.branch ?? `detached at ${w.head.slice(0, 7)}`, iso(w.committed)]) : [failedRow("worktrees", s.worktrees)]),
      ...(s.commits.ok ? s.commits.value.map((c) => ["commit", c.sha, iso(c.committed), c.author, c.subject]) : [failedRow("commits", s.commits)]),
    ],
    View: lazy(() => import("./view")),
  });
}
