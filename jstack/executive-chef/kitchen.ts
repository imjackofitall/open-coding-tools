// What open-cook, integrate and the line check all read: where the main checkout is, where the executive chef's
// files live in it, which cook is cooking a slice, and what a station has changed.
//
// The readers are pure; the functions under "the shell" run git and ps.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseStatus } from "../cli/commit.ts";

// What the executive chef reads, in the main checkout: a station's own .scratch goes when the station does.
export const ORCH = ".scratch/orchestration";
// The pass extension's default (.omp/extensions/pass.ts): one finish event per slice.
export const EVENTS = `${ORCH}/events`;
// Each cook's brief as sent, the standard footer added: what the cook reads, and what a fresh cook is given again.
export const SENT = `${ORCH}/sent`;
// What open-cook made on the canvas, by slice: the cook's window and its area frame, so integrate closes the right
// window and tidy moves only what open-cook made.
export const NODES = `${ORCH}/nodes`;
// Each order's records: the briefs and checks open-cook keeps, which integrate commits once a slice lands.
export const ORDERS = "work/orders";

/** One process: its pid, when it started (ms since the epoch) and its command line. */
export type Proc = { pid: number; start: number; args: string };

/** `ps -ww -axo pid=,lstart=,args=` under LC_ALL=C: lstart is five words, `Tue Dec  1 12:19:12 2026`, local time. */
export function parsePs(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$/.exec(line);
    const start = m ? Date.parse(m[2]) : NaN;
    if (m && !Number.isNaN(start)) out.push({ pid: Number(m[1]), start, args: m[3] });
  }
  return out;
}

/** The slice's cook: the oldest process started on its brief, as open-cook sends it (sent/<slice>.md) or as an
 *  older launch wrote it (slices/<slice>.md). `L-NT2` is not `NT2`'s cook. */
export function cookOf(procs: readonly Proc[], slice: string): Proc | null {
  const word = slice.replace(/[.]/g, "\\.");
  const re = new RegExp(`(?:^|[\\s@/])(?:sent|slices)/${word}\\.md(?:\\s|$)`);
  return procs.filter((p) => re.test(p.args)).sort((a, b) => a.start - b.start)[0] ?? null;
}

/** The paths in `changed` that fall under an owned path: a file named exactly, or anything under a folder. */
export function overlaps(owned: readonly string[], changed: readonly string[]): string[] {
  const dirs = owned.map((o) => o.replace(/\/+$/, ""));
  return changed.filter((p) => dirs.some((d) => p === d || p.startsWith(`${d}/`))).sort();
}

// --- the shell -------------------------------------------------------------------------------------------

export const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });

/** The main checkout's root, from it or from one of its stations. */
export function mainRoot(cwd: string): string {
  const r = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (r.status !== 0) throw new Error(`${cwd} is not in a git checkout`);
  return fs.realpathSync(path.dirname(r.stdout.trim()));
}

/** Every process, read once. */
export function processes(): Proc[] {
  const r = spawnSync("ps", ["-ww", "-axo", "pid=,lstart=,args="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`ps failed: ${r.stderr.trim()}`);
  return parsePs(r.stdout);
}

/** What a station has changed: its commits main lacks (since they parted) and its uncommitted files. */
export function stationChanges(root: string, dir: string, head: string): string[] {
  const committed = git(root, "diff", "--name-only", "-z", "--no-renames", `main...${head}`).stdout.split("\0").filter(Boolean);
  const open = parseStatus(git(dir, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames").stdout).map((e) => e.path);
  return [...new Set([...committed, ...open])].sort();
}
