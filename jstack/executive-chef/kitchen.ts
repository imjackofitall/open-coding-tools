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
// Where tasters write their verdicts, one `<lane>/verdict.md` each, its first line `PASS|ISSUES|BLOCKED <commit>`.
export const LANES = `${ORCH}/lanes`;
// Every landing integrate made, one JSON line each: what line-check reads to list the landings no taster passed.
export const LANDINGS = `${ORCH}/landings.jsonl`;

// Requirement: TASTE-1 A landing is done only once a taster passed it
// integrate SHALL record every landing in LANDINGS and write its trail row's result as `untasted` unless a taster's
// PASS verdict (a `PASS <commit>` first line under LANES) names the commit it landed or the cook's own head it
// carried. line-check MUST list every recorded landing no such verdict names, oldest first, and exit 1 while any
// is listed. Landing stays fast; done means tasted.
// Scenario: WHEN a slice lands with no verdict THEN its trail row says untasted and line-check lists it; WHEN a lane writes PASS for its commit THEN it is no longer listed.
// Relied on: TASTE-1 a landing no taster passed is untasted until a PASS names its commit
// Relied on: TASTE-1 integrate records a landing untasted, and tasted when a PASS names it
/** One landing: the slice, when, main before and after, and the cook's own head it carried (before main was merged in). */
export type Landing = { slice: string; at: string; from: string; to: string; head: string };

/** The commits tasters passed, from each verdict file's first line (`PASS 7cdc86e`). */
export function passed(firstLines: readonly string[]): string[] {
  return firstLines.flatMap((l) => /^PASS\s+([0-9a-f]{7,40})\b/.exec(l.trim())?.[1] ?? []);
}

/** Whether a PASS names the commit a landing put on main or the cook's head it carried. */
export const tasted = (l: Landing, ok: readonly string[]) => ok.some((c) => l.to.startsWith(c) || l.head.startsWith(c));

/** The landings no PASS names, oldest first. */
export function untasted(landed: readonly Landing[], ok: readonly string[]): Landing[] {
  return landed.filter((l) => !tasted(l, ok)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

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

/** The commits tasters passed, from the verdict files under LANES in the main checkout `root`. */
export function passes(root: string): string[] {
  const dir = path.join(root, LANES);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).map((lane) => path.join(dir, lane, "verdict.md")) : [];
  return passed(files.filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, "utf8").split("\n", 1)[0]));
}

/** Every landing integrate recorded in the main checkout `root`. */
export function landings(root: string): Landing[] {
  const file = path.join(root, LANDINGS);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Landing);
}
