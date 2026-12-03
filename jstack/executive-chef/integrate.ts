// Landing a finished plate in one command, the steps playbooks/integrate.md walks through by hand: bring main
// into the station if main has moved, test the station's head on a clean copy, land it (merging main in again
// when it moved during the suite), push main, rebuild the chef's display, close the retired cook's window, remove
// the station, write the trail row, commit the order's records and tidy the canvas.
//
// The plan, the readers and the trail row are pure; `integrate` is the shell. A refusal stops before main
// moves. Once main has moved, a later step that fails is an issue: it is reported, and the rest still run.
//
// Requirement: INTEGRATE-1 a record committed on main while the suite runs never fails a landing
// integrate SHALL, when station land refuses because main moved after the suite started, merge main into the
// station again and land, up to TRIES tries, then refuse naming why. It MUST require fresh evidence unless main's
// new commits touch only records (RECORDS) and none of the slice's own files.
// Scenario: WHEN the executive chef commits a record on main during the suite THEN integrate merges it in and lands without a second suite.
// Scenario: WHEN main's new commit touches code THEN integrate re-runs the suite before it lands.
// Relied on: INTEGRATE-1 main moving during the suite is merged in and landed, re-tested only for code
//
// Requirement: INTEGRATE-2 the chef's display shows what landed
// integrate SHALL, after a landing that changes the display's code, run kitchen.config's [display] rebuild and say
// what it did. A failed rebuild MUST be reported as an issue and MUST NOT hide the landing; --no-rebuild skips it.
// Scenario: WHEN a landing changes the display's code THEN the rebuild runs; WHEN it fails THEN the landing stands and the failure is an issue.
// Relied on: INTEGRATE-2 a display landing rebuilds the display, and a failed rebuild is an issue
//
// Requirement: INTEGRATE-3 an order's records never pile up uncommitted
// integrate SHALL commit, after the trail row, the uncommitted files under ORDERS and the trail it wrote to, by
// explicit path in one `orders: ...` commit, and push it with main. It MUST NOT commit any other file, and MUST NOT
// commit a path git ignores or kitchen.config's [paths] private names: a kitchen whose records are git-ignored (a
// public repo), or private while .gitignore misses them, keeps them local, and integrate says "records kept local",
// naming them, so the pre-push gate never refuses main for them (GATE-11).
// Scenario: WHEN a brief, a trail row and a file of the chef's are uncommitted THEN the first two are committed and the chef's stays.
// Scenario: WHEN the kitchen's records are git-ignored, or under a [paths] private folder .gitignore misses, THEN nothing is committed and integrate says they are kept local.
// Relied on: INTEGRATE-3 the order's records are committed and nothing else
// Relied on: INTEGRATE-3 git-ignored records are kept local, never forced into a commit
// Relied on: INTEGRATE-3 records kitchen.config's [paths] private names are kept local, even when .gitignore misses them
//
// Requirement: INTEGRATE-4 main is pushed only when every submodule commit it names is on that submodule's remote
// Unless noPush is set, integrate SHALL push, before main, every initialised submodule whose main is ahead of its
// remote-tracking ref, not only those the landing moved. When any of those pushes fails it MUST NOT push main.
// With noPush, integrate SHALL retain all landing gates and records but push neither main nor submodules.
// Scenario: WHEN an earlier plain station land left a submodule unpushed THEN the next integrate of any slice pushes it before main, and a fresh clone with its submodules works.
// Scenario: WHEN a submodule's push is refused THEN main is not pushed, and both are issues.
// Scenario: WHEN noPush is set THEN a reviewed candidate with passing checks lands locally without moving any remote ref.
// Relied on: INTEGRATE-4 every submodule ahead of its remote is pushed before main, and a refused one holds main back
// Relied on: INTEGRATE-4 a local-only landing requires review and checks but leaves root and submodule remotes unchanged
//
// Requirement: INTEGRATE-6 a plate is tested with the kitchen's own tests, in any kitchen
// integrate SHALL test the station's head with kitchen.config's [tests] command, run by bash from the root of a
// clean copy of that commit (a detached worktree under .scratch/, removed after), so a kitchen's untracked files
// and other cooks' edits never decide the result. A kitchen with no [tests] command MUST be refused before
// anything moves, saying so and how to add one. A kitchen with no canvas (no nodeterm) has no windows to close
// or tidy, so that is a note, never an issue.
// Scenario: WHEN kitchen.config has no [tests] command THEN integrate refuses, naming the key to add, and main does not move.
// Scenario: WHEN the root holds an untracked file THEN the test command does not see it, and sees the head's files.
// Relied on: INTEGRATE-6 a kitchen with no [tests] command is refused before anything moves
// Relied on: INTEGRATE-6 the tests run on a clean copy of the head, not the root's working tree
//
// Requirement: INTEGRATE-7 A slice lands only with independent evidence on its candidate
// integrate SHALL run the launched card's accepted commands and the configured suite on the clean candidate.
// Each card slice MUST have a PASS review on that candidate, with an author outside the station's lease
// history and the check they ran. A visible change MUST also have before and after screenshots.
// Refused evidence never moves main. Only a record-only advance under INTEGRATE-1 can retain prior evidence.
// Relied on: LAND-EVIDENCE-1 a red card command leaves main and the station in place
// Relied on: LAND-EVIDENCE-2 missing, self-authored and inconclusive reviews hold main before any checks run
// Relied on: LAND-EVIDENCE-3 a PASS on another code commit does not cover the candidate
// Relied on: LAND-EVIDENCE-4 the card command and suite pass on the clean candidate, and the lane lets it land
// Relied on: LAND-EVIDENCE-5 a record-only advance retains evidence; a code advance needs fresh evidence
// Relied on: LAND-EVIDENCE-6 visible changes need an independent review and both screenshots before they land
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseStatus, type Result } from "../cli/commit.ts";
import type { Card } from "../dashboard/core/cards/card.ts";
import type { Envelope, StationArgs } from "../cli/jstack.ts";
import { q } from "../cli/quote.ts";
import { gitNoRecurse, keepWorktrees } from "../cli/submodule.ts";
import { append } from "../trail/trail.ts";
import { emptiedBy, type Node, NodetermError, nodeterm, ours, parseList, recorded as openCookRecords, tidy } from "./canvas.ts";
import { cookOf, git, LANDINGS, LANES, launchCard, type Landing, mainRoot, NODES, ORDERS, overlaps, passes, processes, tasted } from "./kitchen.ts";
import { kitchenConfig } from "./measure.ts";

/** `tell`: the agent the landing note is for; with it the note is the CLI's only standard output, and only once pushed. */
export type IntegrateArgs = { slice: string; keepOpen: boolean; dryRun: boolean; noRebuild: boolean; noPush?: boolean; trail?: string; cwd?: string; tell?: string };
type Err = { code: string; message: string; fix: string };
type Ran = { status: number | null; output: string };

/** Tries at landing before integrate stops: main moves while the suite runs whenever the executive chef commits. */
export const TRIES = 3;
/** The records the executive chef commits on main while slices cook: never code, so a passed suite holds across them. */
export const RECORDS = ["work", "plans", ".plans"];

// The display's code: beside executive-chef/ here (jstack/dashboard), or at the kitchen's root, as sync lays them out.
const PARTS = fileURLToPath(new URL("..", import.meta.url));
export const DISPLAY = fs.existsSync(path.join(PARTS, "dashboard")) ? path.join(path.basename(PARTS), "dashboard") : "dashboard";
const SURFACES = [`${DISPLAY}/modules`, `${DISPLAY}/app`, `${DISPLAY}/core/ui`, "app", "core/ui", "packages/design", "docs"];
const JSTACK = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));
/** What integrate says, and refuses with, when kitchen.config names no test command. */
export const NO_TESTS = "kitchen.config has no [tests] command, so integrate has nothing to test a plate with before it lands";

/** What integrate will do, in order, for --dry-run and for the chef reading along. */
export function steps(slice: string, a: Pick<IntegrateArgs, "keepOpen" | "noRebuild" | "noPush" | "tell">, test: string | null, trail: string, rebuild: string | null): string[] {
  const st = `.stations/${slice}`;
  return [
    `merge   main into slice/${slice} in ${st}, if main has moved: refused if ${st} has uncommitted changes, or if the merge conflicts (aborted, the files named)`,
    test ? `check   independent review (plus screenshots for visible changes), then accepted card commands and ${test} from a clean copy of the station's head` : `test    none: ${NO_TESTS}, so it refuses`,
    `land    only the tested commit. If main moved, merge it in and require fresh evidence unless it brought only ${RECORDS.map((r) => `${r}/`).join(", ")} and none of the slice's files; ${TRIES} tries, then refused`,
    a.noPush ? "push    skipped (--no-push): landing stays local" : "push    each submodule whose main is ahead of its remote, git -C <it> push <its remote> main, then git push <main's remote> main, only once each submodule pushed",
    a.noRebuild ? "rebuild skipped (--no-rebuild)" : rebuild ? `rebuild if the landing changes ${DISPLAY}/: ${rebuild}` : "rebuild none: kitchen.config has no [display] rebuild",
    a.keepOpen ? "close   skipped (--keep-open)" : "close   the cook's canvas window, if its cook has retired: by its recorded node, or the slice in its title; its area's frame too, in the same call, when it was the last window there",
    a.keepOpen ? "done    skipped (--keep-open)" : `done    jstack station done ${slice}, if its cook has retired`,
    `trail   ${trail}: the review result and the landing, with its commits and test result`,
    `records commit the uncommitted files in ${ORDERS}/ and ${trail}, by path, as one "orders: ..." commit${a.noPush ? " locally" : ", and push it"}; any of those git ignores or kitchen.config's [paths] private names is kept local, never forced in`,
    "tidy    jstack canvas tidy",
    `taste   the landing is recorded in ${LANDINGS}: line-check lists it until it has an accepted review or a taster's PASS`,
    a.tell && a.noPush ? `tell    skipped (--no-push): no published landing to send to ${a.tell}` : a.tell ? `tell    ${a.tell}: what landed in jstack and why (the landed commits' subjects), as the only standard output, and only once main is pushed` : "tell    no one (--tell <agent> writes the note for other kitchens)",
  ];
}

/** The suites jstack/test.sh reports failing: its `FAIL <suite> ...` lines. Another kitchen's command fails by its exit. */
export const failures = (output: string) => output.split("\n").filter((l) => l.startsWith("FAIL "));

/** The paths on main's new commits that make a passed suite stale: any outside the records, and any the slice changed too. */
export function staleBy(mainPaths: readonly string[], slicePaths: readonly string[]): string[] {
  const own = new Set(slicePaths);
  return mainPaths.filter((p) => own.has(p) || !overlaps(RECORDS, [p]).length);
}

/** The cook's windows: its recorded node, and any terminal whose title names the slice as a word. */
export function windowsOf(nodes: readonly Node[], slice: string, recorded: string | null): string[] {
  const word = new RegExp(`(?<![\\w.-])${slice.replace(/[.]/g, "\\.")}(?![\\w.-])`);
  return nodes.filter((n) => n.kind !== "group" && (n.id === recorded || word.test(n.title))).map((n) => n.id);
}

/** The trail row, in trail.ts's column order after ts: phase, decision, why, evidence, result, slice. A landing with
 *  no issue is `done` once a taster passed it, and `untasted` until then (TASTE-1). */
export function trailRow(slice: string, land: { from: string; to: string; commits: number }, tests: { at: string; passed: number; command: string }, issues: readonly Err[], tasted: boolean): string[] {
  const commits = `${land.from.slice(0, 12)}..${land.to.slice(0, 12)}, ${land.commits} commit${land.commits === 1 ? "" : "s"}`;
  return [
    "integrate",
    "landed",
    `${tests.passed ? `${tests.passed} suites PASS` : "tests passed"} at ${tests.at.slice(0, 12)}`,
    `jstack integrate ${slice}: ${commits}; ${tests.command} at ${tests.at.slice(0, 12)}${issues.length ? `; issues: ${issues.map((e) => e.code).join(", ")}` : ""}`,
    issues.length ? "ISSUES" : tasted ? "done" : "untasted",
    slice,
  ];
}

// Requirement: INTEGRATE-5 other kitchens hear what landed only from a landing that was pushed
// integrate --tell <agent> SHALL write, as its only standard output, a note of what landed in jstack and why, made
// from its own result: the subjects of the landed commits that change jstack. It MUST write nothing there when main
// was not pushed, or when no landed commit changes jstack, so a note never claims a landing that failed (F34).
// Scenario: WHEN a pushed landing changes jstack THEN the note names main's commit and each commit's subject; WHEN the push failed THEN there is no note.
// Relied on: INTEGRATE-5 the landing note comes from a pushed landing's commits, and never from a failed one
/** The note for other kitchens: what landed in jstack and why, from the landed commits' subjects. Null with none. */
export function landingNote(repo: string, slice: string, to: string, remote: string, subjects: readonly string[]): string | null {
  if (!subjects.length) return null;
  return [`From ${repo}'s executive chef: landed in jstack, ${slice}, main ${to.slice(0, 12)}, pushed to ${remote}:`, ...subjects.map((s) => `- ${s}`)].join("\n");
}

// --- the shell -------------------------------------------------------------------------------------------

type Station = (verb: string, a: StationArgs) => Envelope;
/** What integrate runs beyond git and station: the commands, the display rebuild and the canvas. */
export type Shell = { test: (root: string, command: string, head: string) => Ran; rebuild: (root: string, command: string) => Ran; tidy: () => void };
const run = (cmd: string, args: string[], cwd: string): Ran => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
};
/** Run `command` by bash in a detached worktree of `head`, with the kitchen's installed dependencies linked in. */
export function testAt(root: string, command: string, head: string): Ran {
  const parent = path.join(root, ".scratch", "at.noindex");
  fs.mkdirSync(parent, { recursive: true });
  const wt = fs.mkdtempSync(path.join(parent, `${head.slice(0, 12)}-`));
  const made = git(root, "worktree", "add", "--quiet", "--detach", wt, head);
  if (made.status !== 0) {
    fs.rmSync(wt, { recursive: true, force: true });
    return { status: made.status, output: `git worktree add ${wt} ${head}: ${made.stderr.trim()}` };
  }
  try {
    for (const nm of ["node_modules", "jstack/dashboard/node_modules", "dashboard/node_modules"])
      if (fs.existsSync(path.join(root, nm)) && fs.existsSync(path.dirname(path.join(wt, nm))) && !fs.existsSync(path.join(wt, nm)))
        fs.symlinkSync(path.join(root, nm), path.join(wt, nm));
    return run("bash", ["-c", command], wt);
  } finally {
    git(root, "worktree", "remove", "--force", wt);
  }
}
export const shell: Shell = {
  test: testAt,
  rebuild: (root, command) => run("bash", ["-c", command], root),
  tidy: () => void tidy(),
};

const DONE = 0;
const ISSUES = 1;
const COULD_NOT_RUN = 2;
const REFUSED = 3;

/** The newest .tsv in kitchen.config's [paths.shared] trail folder: the order under way. */
function currentTrail(root: string, dir: string | undefined): string | null {
  if (!dir || !fs.existsSync(path.join(root, dir))) return null;
  const tsv = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".tsv"));
  const newest = tsv.map((f) => ({ f, t: fs.statSync(path.join(root, dir, f)).mtimeMs })).sort((a, b) => b.t - a.t || (a.f < b.f ? -1 : 1))[0];
  return newest ? path.join(dir, newest.f) : null;
}

/** Each initialised submodule main names whose main has commits its remote's tracking ref lacks, or that has no
 *  tracking ref: what must be pushed before main is. One with no main branch was never landed on, so it is not. */
function unpushed(root: string): { path: string; remote: string }[] {
  const out: { path: string; remote: string }[] = [];
  for (const entry of git(root, "ls-tree", "-r", "-z", "main").stdout.split("\0")) {
    const [meta, p] = entry.split("\t");
    if (!meta?.startsWith("160000 ") || !fs.existsSync(path.join(root, p, ".git"))) continue;
    const repo = path.join(root, p);
    if (git(repo, "rev-parse", "--verify", "--quiet", "refs/heads/main").status !== 0) continue;
    const remote = git(repo, "config", "--get", "branch.main.remote").stdout.trim() || "origin";
    const ahead = git(repo, "rev-list", "--count", `refs/remotes/${remote}/main..main`);
    if (ahead.status !== 0 || ahead.stdout.trim() !== "0") out.push({ path: p, remote });
  }
  return out;
}

/** A canvas step that failed, as an issue; null, said as a note, when there is no canvas here at all. */
const canvasIssue = (e: unknown, what: string, say: (line: string) => void): Err | null => {
  if (!(e instanceof NodetermError)) throw e;
  if (e.code === "no-canvas") {
    say(`canvas  none here (no nodeterm), so nothing to do for ${what}`);
    return null;
  }
  return { code: e.code, message: `${what}: ${e.message}`, fix: "run it again from a nodeterm agent node, or do it on the canvas" };
};

function readReview(root: string, file: string, covers: (commit: string) => boolean, cooks: readonly RegExp[]) {
  const abs = path.join(root, file);
  if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) return null;
  const text = fs.readFileSync(abs, "utf8");
  const [line, signed, checked] = text.split(/\r?\n/, 3);
  const [first, verdict, at] = /^(PASS|ISSUES|BLOCKED)[ \t]+([a-f0-9]{7,64})$/.exec(line.trim()) ?? [];
  const author = signed && /^By:[ \t]*(.+)$/.exec(signed)?.[1].trim();
  const command = checked && /^Command:[ \t]*(.+)$/.exec(checked)?.[1].trim();
  const invalid = !first ? "has no verdict with a commit on its first line"
    : !covers(at) ? `is stale: it names ${at}`
    : !author ? "names no author"
    : cooks.some((cook) => cook.test(author)) ? `is by ${author}, who cooked the slice`
    : !command ? "names no check"
    : null;
  return {
    problem: invalid ?? (verdict === "PASS" ? null : `says ${verdict}`),
    result: invalid ? "BLOCKED" : verdict,
    evidence: [file, at, command].filter(Boolean).join("; "),
    author,
  };
}

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
function screenshot(file: string): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size <= PNG.length) return false;
  const fd = fs.openSync(file, "r");
  try {
    const header = Buffer.alloc(PNG.length);
    return fs.readSync(fd, header) === PNG.length && header.equals(PNG);
  } finally {
    fs.closeSync(fd);
  }
}

export function integrate(a: IntegrateArgs, station: Station, say: (line: string) => void, sh: Shell = shell): Result {
  const now = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
  const sources = [{ source: "git worktree list", readAt: now() }];
  const stop = (exit: number, code: string, message: string, fix: string, data: Record<string, any> | null = null): Result => ({ exit, data, errors: [{ code, message, fix }], sources });
  const root = mainRoot(path.resolve(a.cwd ?? "."));
  const sliceStation = () => station("list", { cwd: root, slice: a.slice }).data?.stations.find((x: { slice: string }) => x.slice === a.slice);
  const s = sliceStation();
  if (!s) return stop(COULD_NOT_RUN, "no-station", `there is no station ${a.slice}`, "jstack station list");
  const dir = path.join(root, s.path);
  const file = path.join(root, "kitchen.config");
  const readConfig = () => kitchenConfig(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
  let config = readConfig();
  let command = config.tests.command || null;
  const trail = a.trail ?? currentTrail(root, config.paths.shared.trail);
  const plan = steps(a.slice, a, command, trail ?? "<no trail: pass --trail>", config.display.rebuild ?? null);
  if (a.dryRun) return { exit: DONE, data: { slice: a.slice, dryRun: true, steps: plan, tell: a.tell ?? null }, errors: [], sources };
  const noTests = () => stop(COULD_NOT_RUN, "no-tests", NO_TESTS, `add to ${file}: [tests] then command = "<the command that runs this kitchen's tests>"`);
  if (!command) return noTests();
  if (!trail) return stop(COULD_NOT_RUN, "no-trail", "kitchen.config's [paths.shared] trail folder has no .tsv", `jstack integrate ${a.slice} --trail <file>`);
  const card = s.card ?? launchCard(root, a.slice);
  const reviewDir = `${LANES}/${a.slice}`;
  const reviewFile = `${reviewDir}/review.md`;
  const trailFile = path.join(root, trail);
  let lastLane = "";
  let testedChecks = "";

  const ancestor = (x: string, y: string) => git(root, "merge-base", "--is-ancestor", x, y).status === 0;
  const names = (range: string) => git(root, "diff", "--name-only", "-z", "--no-renames", range).stdout.split("\0").filter(Boolean);
  let head: string = s.head;
  let reviewed = false;
  let merged = false;
  let tests: { at: string; passed: number; failed: string[]; runs: number; command: string } | null = null;
  let land!: { from: string; to: string; commits: number };
  let tries = 0;
  for (;;) {
    tries++;
    let stale: string[] = [];
    const mainHead = git(root, "rev-parse", "main").stdout.trim();
    const slicePaths = names(`${mainHead}...${head}`);
    if (!ancestor(mainHead, head)) {
      const dirty = git(dir, "status", "--porcelain").stdout.split("\n").filter(Boolean).length;
      if (dirty) return stop(REFUSED, "station-dirty", `main has moved and ${s.path} has ${dirty} uncommitted changes, so main can't be merged in`, `git -C ${s.path} status --short`);
      // Read before the merge: what main's new commits touch, and what the slice changed since they parted.
      stale = staleBy(names(`${head}...${mainHead}`), slicePaths);
      say(`merge   main into ${s.branch} in ${s.path}`);
      if (keepWorktrees(root, () => gitNoRecurse(dir, "merge", "--no-edit", mainHead)).status !== 0) {
        const files = git(dir, "diff", "--name-only", "--diff-filter=U").stdout.split("\n").filter(Boolean);
        keepWorktrees(root, () => gitNoRecurse(dir, "merge", "--abort"));
        return stop(REFUSED, "merge-conflict", `merging main into ${s.branch} conflicts in ${files.join(", ") || "(git named no file)"}; the merge is aborted`, `git -C ${s.path} merge main  # the cook resolves it`);
      }
      const before = head;
      head = git(dir, "rev-parse", "HEAD").stdout.trim();
      if (!stale.length) stale = staleBy(names(`${before}..${head}`), slicePaths);
      merged = true;
      // A gitlink the merge moved: the station's submodule fast-forwards its slice branch to it, so the station stays clean.
      const raw = git(dir, "diff-tree", "-r", "-z", "--no-renames", before, head).stdout.split("\0");
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const [, mode, , sha] = raw[i].split(" ");
        const sub = path.join(s.path, raw[i + 1]);
        if (mode !== "160000" || !fs.existsSync(path.join(root, sub, ".git"))) continue;
        const ff = keepWorktrees(root, () => gitNoRecurse(path.join(root, sub), "merge", "--ff-only", "--quiet", sha));
        if (ff.status !== 0)
          return stop(REFUSED, "merge-conflict", `${sub} can't fast-forward to ${sha.slice(0, 12)}, the commit the merge of main names: ${ff.stderr.trim()}`, `git -C ${sub} merge ${sha}  # the cook resolves it`);
      }
    }

    if (tries > 1 || merged) {
      config = readConfig();
      command = config.tests.command || null;
      if (!command) return noTests();
    }
    const visible = overlaps(SURFACES, slicePaths).length > 0;
    reviewed = Boolean(card || visible);
    const checkReview = ({ history, holder }: { history: string[]; holder: string | null }) => {
      const cooks = [...history, ...(holder ? [holder] : [])].map((name) =>
        new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu"));
      const review = readReview(root, reviewFile, (ref) => {
        if (ref === head) return true;
        const at = git(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).stdout.trim();
        return at === head || Boolean(at && ancestor(at, head) && !staleBy(names(`${at}..${head}`), slicePaths).length);
      }, cooks);
      const missing = visible && review?.result === "PASS"
        ? ["before.png", "after.png"].find((name) => !screenshot(path.join(root, reviewDir, name)))
        : undefined;
      const problem = !review ? `${reviewFile} is missing`
        : review.problem ? `${reviewFile} ${review.problem}`
        : missing ? `${reviewDir}/${missing} is missing or is not a PNG`
        : null;
      if (review) {
        const row = ["lane", "Independent review", problem ?? `Reviewed by ${review.author}`, review.evidence, missing ? "BLOCKED" : review.result, a.slice];
        const key = JSON.stringify(row);
        if (key !== lastLane) append(trailFile, row);
        lastLane = key;
      }
      if (!problem) return null;
      const retry = `bun ${q(JSTACK)} integrate ${q(a.slice)} --trail ${q(trail)}` +
        (a.keepOpen ? " --keep-open" : "") + (a.noRebuild ? " --no-rebuild" : "") + (a.noPush ? " --no-push" : "") + (a.tell ? ` --tell ${q(a.tell)}` : "");
      return stop(REFUSED, missing ? "surface-review" : "lane-evidence", `required review of ${head.slice(0, 12)}: ${problem}`,
        `Have a reviewer who never held ${a.slice}'s lease check ${head}${visible ? " on the affected screen (including Verify if affected)" : ""}.\n` +
        `From the kitchen root, run: mkdir -p ${q(reviewDir)} && "\${EDITOR:-vi}" ${q(reviewFile)}\n` +
        `After the review passes, write these three lines, replacing the placeholders:\nPASS ${head}\nBy: <reviewer name>\nCommand: <check run>\n` +
        (visible ? `Save before.png and after.png beside ${reviewFile}.\n` : "") +
        `Then run: ${retry}`);
    };
    if (reviewed) {
      const refusal = checkReview(s);
      if (refusal) return refusal;
    }

    let checks: Card["acceptance"] = [];
    if (card) {
      const shown = spawnSync(process.execPath, [JSTACK, "card", "show", card, "--kitchen", root, "--json"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
      if (shown.status !== 0)
        return stop(REFUSED, "card-evidence", `cannot read the launch card ${card}: ${(shown.stderr || shown.stdout || shown.error?.message || "").trim()}`, `restore ${card} on the kitchen's board`);
      const { data }: { data: Pick<Card, "acceptance"> } = JSON.parse(shown.stdout);
      checks = data.acceptance.filter((c) => c.how === "command");
    }
    const checksKey = JSON.stringify(checks.map(({ id, command }) => [id, command]));
    const changed = tests && (command !== tests.command || checksKey !== testedChecks);
    if (tests && !stale.length && !changed) say(`test    skipped: main's new commits touch only records, so the PASS at ${tests.at.slice(0, 12)} holds`);
    else {
      if (tests) say(`test    again: ${changed ? "the required commands changed" : `main's new commits touch ${stale.join(", ")}`}`);
      for (const check of checks) {
        const label = `${card} ${check.id}`;
        if (!check.command?.trim()) return stop(REFUSED, "card-evidence", `${label} has no command`, `restore the accepted command for ${label} on the board`);
        say(`check   ${label}: ${check.command} at ${head.slice(0, 12)}`);
        const result = sh.test(root, check.command, head);
        say(result.output.trimEnd());
        if (result.status !== 0)
          return stop(REFUSED, "card-command-failed", `${label} at ${head.slice(0, 12)} failed (exit ${result.status}): ${check.text}`, `cd ${q(s.path)} && ${check.command}`);
      }
      testedChecks = checksKey;
      say(`test    ${command} at ${head.slice(0, 12)}`);
      const t = sh.test(root, command, head);
      const failed = failures(t.output);
      say(t.output.trimEnd());
      const runs: number = (tests?.runs ?? 0) + 1;
      tests = { at: head, passed: t.output.split("\n").filter((l) => l.startsWith("PASS ")).length, failed, runs, command };
      if (t.status !== 0 || failed.length)
        return stop(REFUSED, "tests-failed", `${command} at ${head.slice(0, 12)} failed: ${failed.join("; ") || `exit ${t.status}`}`, `cd ${s.path} && ${command}  # the station is at ${head.slice(0, 12)}`, { slice: a.slice, merged, tests, tries });
    }

    if (reviewed) {
      const refusal = checkReview(sliceStation() ?? s);
      if (refusal) return refusal;
    }
    say(`land    ${a.slice}${tries > 1 ? ` (try ${tries} of ${TRIES})` : ""}`);
    const landed = station("land", { slice: a.slice, cwd: root, expectedHead: head });
    if (landed.data) {
      land = landed.data as typeof land;
      break;
    }
    // Refused because main moved after the suite started: merge it in and land again. Any other refusal stands.
    if (landed.errors[0]?.code !== "not-current" || ancestor("main", head)) return { exit: landed.exit, data: { slice: a.slice, merged, tests, tries }, errors: landed.errors, sources };
    const main = git(root, "rev-parse", "main").stdout.trim().slice(0, 12);
    if (tries === TRIES)
      return stop(REFUSED, "main-kept-moving", `main moved during each of ${TRIES} tries to land ${a.slice}, last to ${main}`, `jstack integrate ${a.slice}  # once main is still`, { slice: a.slice, merged, tests, tries });
    say(`main    moved to ${main} while ${a.slice} was tested: merging it in again`);
  }

  // Main has moved: from here a failing step is an issue, and the rest still run.
  const issues: Err[] = [];
  const landing: Landing = { slice: a.slice, at: now(), from: land.from, to: land.to, head: s.head, ...(reviewed ? { evidenced: true } : {}) };
  fs.mkdirSync(path.dirname(path.join(root, LANDINGS)), { recursive: true });
  fs.appendFileSync(path.join(root, LANDINGS), `${JSON.stringify(landing)}\n`);
  const wasTasted = tasted(landing, landing.evidenced ? [] : passes(root));
  if (!wasTasted) say(`taste   no taster's PASS names ${land.to.slice(0, 12)} yet: untasted until one does`);
  const remote = git(root, "config", "--get", "branch.main.remote").stdout.trim() || "origin";
  let pushed = false;
  if (a.noPush) say("push    skipped (--no-push): landing stays local");
  else {
    // Every submodule ahead of its remote first, not only those this landing moved: an earlier landing may have left
    // one unpushed, and a pushed gitlink to a commit its remote lacks breaks every fresh clone.
    for (const m of unpushed(root)) {
      say(`push    ${m.path}: ${m.remote} main`);
      const p = git(path.join(root, m.path), "push", m.remote, "main");
      if (p.status !== 0) issues.push({ code: "push-failed", message: `${m.path}: ${p.stderr.trim()}`, fix: `git -C ${m.path} push ${m.remote} main` });
    }
    const push = issues.length ? null : git(root, "push", remote, "main");
    pushed = push?.status === 0;
    if (push) say(`push    ${remote} main`);
    if (!push) issues.push({ code: "push-skipped", message: `main is not pushed: its gitlink names a submodule commit that is not pushed`, fix: `git push ${remote} main  # once the submodule is pushed` });
    else if (push.status !== 0) issues.push({ code: "push-failed", message: push.stderr.trim(), fix: `git push ${remote} main` });
  }
  // Written from the result: only a pushed landing has a note, and only its commits that change jstack go in it.
  const note = pushed ? landingNote(path.basename(root), a.slice, land.to, remote,
    git(root, "log", "--no-merges", "--reverse", "--format=%s", `${land.from}..${land.to}`, "--", path.basename(PARTS)).stdout.split("\n").filter(Boolean)) : null;

  // The chef's display runs main's code from its own checkout: a landing that changes it shows once it is rebuilt.
  let rebuilt: { command: string | null; result: "done" | "failed" | "skipped"; why: string } | null = null;
  const rebuild = config.display.rebuild ?? null;
  if (overlaps([DISPLAY], names(`${land.from}..${land.to}`)).length) {
    if (a.noRebuild) rebuilt = { command: rebuild, result: "skipped", why: "--no-rebuild" };
    else if (!rebuild) rebuilt = { command: null, result: "skipped", why: "kitchen.config has no [display] rebuild" };
    else {
      say(`rebuild ${rebuild}`);
      const r = sh.rebuild(root, rebuild);
      rebuilt = { command: rebuild, result: r.status === 0 ? "done" : "failed", why: r.status === 0 ? `${DISPLAY}/ changed` : `exit ${r.status}` };
      if (r.status !== 0) {
        const tail = r.output.trimEnd().split("\n").slice(-20).join("\n");
        issues.push({ code: "rebuild-failed", message: `the display's rebuild exited ${r.status}, so the chef's display still runs the old code:\n${tail}`, fix: rebuild });
      }
    }
    say(`rebuild ${rebuilt.result}: ${rebuilt.why}`);
  }

  const cook = cookOf(processes(), a.slice);
  let closed: string[] = [];
  let done = false;
  if (!a.keepOpen && cook) issues.push({ code: "cook-alive", message: `${a.slice}'s cook (pid ${cook.pid}) is still running, so its window and station stay`, fix: `jstack station done ${a.slice}  # once it retires` });
  if (!a.keepOpen && !cook) {
    const file = path.join(root, NODES, `${a.slice}.json`);
    const node = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")).node as string) : null;
    try {
      const nodes = parseList(nodeterm(["list", "--geometry=on"]));
      const windows = windowsOf(nodes, a.slice, node);
      // The area's frame goes in the same call as its last window: one confirm, and no empty frame left behind.
      closed = [...windows, ...emptiedBy(nodes, windows, ours(nodes, openCookRecords(path.join(root, NODES))))];
      if (closed.length) {
        say(`close   ${closed.join(", ")}`);
        nodeterm(["close", `--node=${closed.join(",")}`]);
      }
    } catch (e) {
      const issue = canvasIssue(e, "closing the cook's window", say);
      if (issue) issues.push(issue);
      closed = [];
    }
    say(`done    ${a.slice}`);
    const d = station("done", { slice: a.slice, cwd: root });
    done = d.exit === DONE;
    issues.push(...d.errors);
  }

  say(`trail   ${trail}`);
  append(trailFile, trailRow(a.slice, land, tests!, issues, wasTasted));

  // The order's records and the trail, by path: the chef's own uncommitted edits stay his. Records git ignores, or
  // that [paths] private names (as the pre-push gate reads it), stay local, never forced in; integrate says so.
  const privates = config.paths.private.map((e) => e.replace(/^\.?\/+|\/+$/g, ""));
  const isPrivate = (rel: string) => privates.some((p) => rel === p || rel.startsWith(`${p}/`));
  const ignored = [ORDERS, trail].filter((p) => git(root, "check-ignore", "-q", "--", p).status === 0);
  const kept = [ORDERS, trail].filter((p) => isPrivate(p) && !ignored.includes(p));
  if (ignored.length) say(`records kept local: ${ignored.join(", ")} git-ignored`);
  if (kept.length) say(`records kept local: ${kept.join(", ")} private in kitchen.config's [paths]`);
  const local = [...ignored, ...kept];
  const status = git(root, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames", "--", ORDERS, trail);
  const records = parseStatus(status.stdout)
    .filter((e) => e.change !== "conflict" && !isPrivate(e.path))
    .map((e) => e.path);
  let recorded = false;
  if (records.length) {
    say(`records ${records.join(", ")}`);
    const add = git(root, "add", "--", ...records);
    const c = add.status === 0 ? git(root, "commit", "-q", "--only", "-m", `orders: ${a.slice} landed, its records and trail row`, "--", ...records) : add;
    recorded = c.status === 0;
    if (!recorded) issues.push({ code: "records-not-committed", message: `${records.join(", ")}: ${c.stderr.trim()}`, fix: `git add -- ${records.join(" ")} && git commit -m "orders: ..." -- ${records.join(" ")}` });
    // Only behind a pushed landing: pushing main alone would send a gitlink whose submodule commit is not pushed.
    else if (pushed) {
      say(`push    ${remote} main`);
      const p = git(root, "push", remote, "main");
      if (p.status !== 0) issues.push({ code: "push-failed", message: `the records commit: ${p.stderr.trim()}`, fix: `git push ${remote} main` });
    }
  }
  try {
    sh.tidy();
  } catch (e) {
    const issue = canvasIssue(e, "tidying the canvas", say);
    if (issue) issues.push(issue);
  }
  const data = { slice: a.slice, merged, tries, tests, land, pushed, remote, rebuilt, closed, done, keptOpen: a.keepOpen, trail, records: recorded ? records : [], local, tasted: wasTasted, note, tell: a.tell ?? null };
  return { exit: issues.length ? ISSUES : DONE, data, errors: issues, sources };
}
