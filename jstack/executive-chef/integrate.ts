// Landing a finished plate in one command, the steps playbooks/integrate.md walks through by hand: bring main
// into the station if main has moved, test the station's head on a clean copy, land it, push main, close the
// retired cook's window, remove the station, write the trail row and tidy the canvas.
//
// The plan, the readers and the trail row are pure; `integrate` is the shell. A refusal stops before main
// moves. Once main has moved, a later step that fails is an issue: it is reported, and the rest still run.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Result } from "../cli/commit.ts";
import type { Envelope, StationArgs } from "../cli/jstack.ts";
import { append } from "../trail/trail.ts";
import { type Node, NodetermError, nodeterm, parseList, tidy } from "./canvas.ts";
import { cookOf, git, mainRoot, NODES, processes } from "./kitchen.ts";
import { sharedPaths } from "./measure.ts";

export type IntegrateArgs = { slice: string; keepOpen: boolean; dryRun: boolean; trail?: string; cwd?: string };
type Err = { code: string; message: string; fix: string };

/** What integrate will do, in order, for --dry-run and for the chef reading along. */
export function steps(slice: string, keepOpen: boolean, test: string, trail: string): string[] {
  const st = `.stations/${slice}`;
  return [
    `merge  main into slice/${slice} in ${st}, if main has moved: refused if ${st} has uncommitted changes, or if the merge conflicts (aborted, the files named)`,
    `test   ${test} --at <the station's head>: refused on any FAIL`,
    `land   jstack station land ${slice}: only if slice/${slice} is still the commit tested`,
    "push   each submodule the slice moved, git -C <it> push <its remote> main, then git push <main's remote> main",
    keepOpen ? "close  skipped (--keep-open)" : "close  the cook's canvas window, if its cook has retired: by its recorded node, or the slice in its title",
    keepOpen ? "done   skipped (--keep-open)" : `done   jstack station done ${slice}, if its cook has retired`,
    `trail  ${trail}: integrate, ${slice}, landed, the commits and the test result`,
    "tidy   jstack canvas tidy",
  ];
}

/** The suites test.sh reports failing: its `FAIL <suite> ...` lines. */
export const failures = (output: string) => output.split("\n").filter((l) => l.startsWith("FAIL "));

/** The cook's windows: its recorded node, and any terminal whose title names the slice as a word. */
export function windowsOf(nodes: readonly Node[], slice: string, recorded: string | null): string[] {
  const word = new RegExp(`(?<![\\w.-])${slice.replace(/[.]/g, "\\.")}(?![\\w.-])`);
  return nodes.filter((n) => n.kind !== "group" && (n.id === recorded || word.test(n.title))).map((n) => n.id);
}

/** The trail row, in trail.ts's column order after ts: phase, decision, why, evidence, result, slice. */
export function trailRow(slice: string, land: { from: string; to: string; commits: number }, tests: { at: string; passed: number }, issues: readonly Err[]): string[] {
  const commits = `${land.from.slice(0, 12)}..${land.to.slice(0, 12)}, ${land.commits} commit${land.commits === 1 ? "" : "s"}`;
  return [
    "integrate",
    "landed",
    `${tests.passed} suites PASS at ${tests.at.slice(0, 12)}`,
    `jstack integrate ${slice}: ${commits}; test.sh --at ${tests.at.slice(0, 12)}${issues.length ? `; issues: ${issues.map((e) => e.code).join(", ")}` : ""}`,
    issues.length ? "ISSUES" : "done",
    slice,
  ];
}

// --- the shell -------------------------------------------------------------------------------------------

type Station = (verb: string, a: StationArgs) => Envelope;
const DONE = 0;
const ISSUES = 1;
const COULD_NOT_RUN = 2;
const REFUSED = 3;

/** The newest .tsv in kitchen.config's [paths.shared] trail folder: the order under way. */
function currentTrail(root: string): string | null {
  const dir = sharedPaths(fs.readFileSync(path.join(root, "kitchen.config"), "utf8")).trail;
  if (!dir || !fs.existsSync(path.join(root, dir))) return null;
  const tsv = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".tsv"));
  const newest = tsv.map((f) => ({ f, t: fs.statSync(path.join(root, dir, f)).mtimeMs })).sort((a, b) => b.t - a.t || (a.f < b.f ? -1 : 1))[0];
  return newest ? path.join(dir, newest.f) : null;
}

const canvasIssue = (e: unknown, what: string): Err => {
  if (!(e instanceof NodetermError)) throw e;
  return { code: e.code, message: `${what}: ${e.message}`, fix: "run it again from a nodeterm agent node, or do it on the canvas" };
};

export function integrate(a: IntegrateArgs, station: Station, say: (line: string) => void): Result {
  const now = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
  const sources = [{ source: "git worktree list", readAt: now() }];
  const stop = (exit: number, code: string, message: string, fix: string, data: Record<string, any> | null = null): Result => ({ exit, data, errors: [{ code, message, fix }], sources });
  const root = mainRoot(path.resolve(a.cwd ?? "."));
  const s = station("list", { cwd: root }).data?.stations.find((x: { slice: string }) => x.slice === a.slice);
  if (!s) return stop(COULD_NOT_RUN, "no-station", `there is no station ${a.slice}`, "jstack station list");
  const dir = path.join(root, s.path);
  // jstack's own test.sh, or kitchen/test.sh in a kitchen: beside executive-chef/, in the main checkout.
  const test = path.join(path.basename(fileURLToPath(new URL("..", import.meta.url))), "test.sh");
  const trail = a.trail ?? currentTrail(root);
  const plan = steps(a.slice, a.keepOpen, test, trail ?? "<no trail: pass --trail>");
  if (a.dryRun) return { exit: DONE, data: { slice: a.slice, dryRun: true, steps: plan }, errors: [], sources };
  if (!trail) return stop(COULD_NOT_RUN, "no-trail", "kitchen.config's [paths.shared] trail folder has no .tsv", `jstack integrate ${a.slice} --trail <file>`);

  // 1. merge main in, if main has moved
  let head: string = s.head;
  const merged = git(root, "merge-base", "--is-ancestor", "main", head).status !== 0;
  if (merged) {
    if (s.dirty) return stop(REFUSED, "station-dirty", `main has moved and ${s.path} has ${s.dirty} uncommitted changes, so main can't be merged in`, `git -C ${s.path} status --short`);
    say(`merge  main into ${s.branch} in ${s.path}`);
    if (git(dir, "merge", "--no-edit", "main").status !== 0) {
      const files = git(dir, "diff", "--name-only", "--diff-filter=U").stdout.split("\n").filter(Boolean);
      git(dir, "merge", "--abort");
      return stop(REFUSED, "merge-conflict", `merging main into ${s.branch} conflicts in ${files.join(", ") || "(git named no file)"}; the merge is aborted`, `git -C ${s.path} merge main  # the cook resolves it`);
    }
    head = git(dir, "rev-parse", "HEAD").stdout.trim();
    // A gitlink the merge moved: the station's submodule fast-forwards its slice branch to it, so the station stays clean.
    const raw = git(dir, "diff-tree", "-r", "-z", "--no-renames", s.head, head).stdout.split("\0");
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [, mode, , sha] = raw[i].split(" ");
      const sub = path.join(s.path, raw[i + 1]);
      if (mode !== "160000" || !fs.existsSync(path.join(root, sub, ".git"))) continue;
      const ff = git(path.join(root, sub), "merge", "--ff-only", "--quiet", sha);
      if (ff.status !== 0)
        return stop(REFUSED, "merge-conflict", `${sub} can't fast-forward to ${sha.slice(0, 12)}, the commit the merge of main names: ${ff.stderr.trim()}`, `git -C ${sub} merge ${sha}  # the cook resolves it`);
    }
  }

  // 2. test the head on a clean copy
  say(`test   ${test} --at ${head.slice(0, 12)}`);
  const t = spawnSync("bash", [test, "--at", head], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
  const output = `${t.stdout}${t.stderr}`;
  const failed = failures(output);
  say(output.trimEnd());
  const tests = { at: head, passed: output.split("\n").filter((l) => l.startsWith("PASS ")).length, failed };
  if (t.status !== 0 || failed.length)
    return stop(REFUSED, "tests-failed", `${test} --at ${head.slice(0, 12)} failed: ${failed.join("; ") || `exit ${t.status}`}`, `bash ${test} --at ${head}`, { slice: a.slice, merged, tests });

  // 3. land, only the commit tested
  const tip = git(root, "rev-parse", `refs/heads/slice/${a.slice}`).stdout.trim();
  if (tip !== head) return stop(REFUSED, "moved", `slice/${a.slice} moved to ${tip.slice(0, 12)} after ${head.slice(0, 12)} was tested`, `jstack integrate ${a.slice}`, { slice: a.slice, merged, tests });
  say(`land   ${a.slice}`);
  const landed = station("land", { slice: a.slice, cwd: root });
  if (!landed.data) return { exit: landed.exit, data: { slice: a.slice, merged, tests }, errors: landed.errors, sources };
  const land = landed.data as { from: string; to: string; commits: number; submodules: { path: string }[] };

  // Main has moved: from here a failing step is an issue, and the rest still run.
  const issues: Err[] = [];
  const remote = git(root, "config", "--get", "branch.main.remote").stdout.trim() || "origin";
  // Each submodule first: a pushed gitlink to a commit its remote lacks breaks every fresh clone.
  for (const m of land.submodules) {
    const repo = path.join(root, m.path);
    const r = git(repo, "config", "--get", "branch.main.remote").stdout.trim() || "origin";
    say(`push   ${m.path}: ${r} main`);
    const p = git(repo, "push", r, "main");
    if (p.status !== 0) issues.push({ code: "push-failed", message: `${m.path}: ${p.stderr.trim()}`, fix: `git -C ${m.path} push ${r} main` });
  }
  const push = issues.length ? null : git(root, "push", remote, "main");
  if (push) say(`push   ${remote} main`);
  if (!push) issues.push({ code: "push-skipped", message: `main is not pushed: its gitlink names a submodule commit that is not pushed`, fix: `git push ${remote} main  # once the submodule is pushed` });
  else if (push.status !== 0) issues.push({ code: "push-failed", message: push.stderr.trim(), fix: `git push ${remote} main` });

  const cook = cookOf(processes(), a.slice);
  let closed: string[] = [];
  let done = false;
  if (!a.keepOpen && cook) issues.push({ code: "cook-alive", message: `${a.slice}'s cook (pid ${cook.pid}) is still running, so its window and station stay`, fix: `jstack station done ${a.slice}  # once it retires` });
  if (!a.keepOpen && !cook) {
    const record = path.join(root, NODES, `${a.slice}.json`);
    const recorded = fs.existsSync(record) ? (JSON.parse(fs.readFileSync(record, "utf8")).node as string) : null;
    try {
      closed = windowsOf(parseList(nodeterm(["list", "--geometry=on"])), a.slice, recorded);
      if (closed.length) {
        say(`close  ${closed.join(", ")}`);
        nodeterm(["close", `--node=${closed.join(",")}`]);
      }
    } catch (e) {
      issues.push(canvasIssue(e, "closing the cook's window"));
      closed = [];
    }
    say(`done   ${a.slice}`);
    const d = station("done", { slice: a.slice, cwd: root });
    done = d.exit === DONE;
    issues.push(...d.errors);
  }

  say(`trail  ${trail}`);
  append(path.join(root, trail), trailRow(a.slice, land, tests, issues));
  try {
    tidy();
  } catch (e) {
    issues.push(canvasIssue(e, "tidying the canvas"));
  }
  const data = { slice: a.slice, merged, tests, land, pushed: push?.status === 0, remote, closed, done, keptOpen: a.keepOpen, trail };
  return { exit: issues.length ? ISSUES : DONE, data, errors: issues, sources };
}
