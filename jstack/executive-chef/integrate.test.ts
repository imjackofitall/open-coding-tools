// What would make integrate close the wrong window, land past a red suite, test the wrong tree, or write a trail
// row that hides an issue. Nothing here pushes or touches the canvas.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Envelope } from "../cli/jstack.ts";
import type { Node } from "./canvas.ts";
import { configTable } from "./measure.ts";
import { failures, integrate, NO_TESTS, staleBy, steps, testAt, trailRow, windowsOf } from "./integrate.ts";
import { ORDERS } from "./kitchen.ts";

const node = (id: string, kind: string, title: string): Node => ({ id, kind, title, x: 0, y: 0, w: 1028, h: 1100, parent: null });

test("the cook's window is its recorded node or a terminal naming the slice, never another slice's", () => {
  const nodes = [
    node("term-a-1", "terminal", "KX1 the chef's knives"),
    node("term-b-2", "terminal", "L-KX1 review"),
    node("term-c-3", "terminal", "KX10 more knives"),
    node("term-d-4", "terminal", "plain words"),
    node("group-e-5", "group", "KX1"),
  ];
  assert.deepEqual(windowsOf(nodes, "KX1", null), ["term-a-1"]);
  assert.deepEqual(windowsOf(nodes, "KX1", "term-d-4"), ["term-a-1", "term-d-4"]);
  assert.deepEqual(windowsOf(nodes, "L-KX1", null), ["term-b-2"]);
});

test("any FAIL line in test.sh's output is a failure", () => {
  const out = "PASS cli/*.test.ts: ℹ pass 3\nFAIL tsc --erasableSyntaxOnly (exit 2): x [log: y]\nPASS invariants --check: ok\n";
  assert.deepEqual(failures(out), ["FAIL tsc --erasableSyntaxOnly (exit 2): x [log: y]"]);
});

test("the trail row says landed, the commits and the test result, and an issue makes it ISSUES", () => {
  const land = { from: "a".repeat(40), to: "b".repeat(40), commits: 2 };
  const tests = { at: "b".repeat(40), passed: 9, command: "jstack/test.sh" };
  const row = trailRow("KX1", land, tests, [], true);
  assert.deepEqual(row, ["integrate", "landed", "9 suites PASS at bbbbbbbbbbbb", "jstack integrate KX1: aaaaaaaaaaaa..bbbbbbbbbbbb, 2 commits; jstack/test.sh at bbbbbbbbbbbb", "done", "KX1"]);
  // A kitchen's own command prints no PASS lines: its exit said it passed.
  assert.equal(trailRow("KX1", land, { ...tests, passed: 0, command: "npm test" }, [], true)[2], "tests passed at bbbbbbbbbbbb");
  assert.equal(trailRow("KX1", land, tests, [{ code: "push-failed", message: "", fix: "" }], true)[4], "ISSUES");
  // A landing no taster has passed yet is untasted, not done.
  assert.equal(trailRow("KX1", land, tests, [], false)[4], "untasted");
});

test("--keep-open leaves the window and the station", () => {
  const kept = steps("KX1", { keepOpen: true, noRebuild: false }, "jstack/test.sh", "work/trail/o.tsv", null);
  assert.match(kept[5], /^close +skipped/);
  assert.match(kept[6], /^done +skipped/);
  assert.doesNotMatch(steps("KX1", { keepOpen: false, noRebuild: false }, "jstack/test.sh", "work/trail/o.tsv", null)[6], /skipped/);
});

test("a passed suite holds across main's records, but not across code, .omp or the slice's own files", () => {
  const slice = ["jstack/cli/jstack.ts", "work/handover/x.md"];
  assert.deepEqual(staleBy(["work/trail/o.tsv", "plans/p.md", ".plans/a/cards/A-1.md"], slice), []);
  assert.deepEqual(staleBy(["work/trail/o.tsv", "jstack/test.sh", ".omp/cook.yml", "work/handover/x.md", "workshop.md"], slice), ["jstack/test.sh", ".omp/cook.yml", "work/handover/x.md", "workshop.md"]);
});

test("the display's rebuild is kitchen.config's [display] rebuild, and none is named when it has none", () => {
  const config = '[paths.shared]\ntrail = "work/trail"\n\n[display] # the chef\'s\nrebuild = "cd ~/d && bin/dash start"\n[budgets]\nx = []\n';
  assert.equal(configTable(config, "display").rebuild, "cd ~/d && bin/dash start");
  assert.equal(configTable('[team]\ncook = "omp"\n', "display").rebuild, undefined);
  assert.match(steps("KX1", { keepOpen: false, noRebuild: false }, "t", "o.tsv", "cd ~/d && bin/dash start")[4], /^rebuild if the landing changes .*dashboard\/: cd ~\/d/);
  assert.match(steps("KX1", { keepOpen: false, noRebuild: true }, "t", "o.tsv", "x")[4], /--no-rebuild/);
});

/** A throwaway repo with one commit of a.txt, `committed`; removed by the caller. */
function repo(): { root: string; head: string; git: (...a: string[]) => string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "integrate-")));
  const git = (...a: string[]) => spawnSync("git", ["-C", root, ...a], { encoding: "utf8" }).stdout.trim();
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@t"], ["maintenance.auto", "false"]]) git("config", k, v);
  fs.writeFileSync(path.join(root, "a.txt"), "committed\n");
  fs.writeFileSync(path.join(root, ".gitignore"), ".scratch/\n");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "a");
  return { root, head: git("rev-parse", "HEAD"), git };
}

test("INTEGRATE-6 a kitchen with no [tests] command is refused before anything moves", () => {
  assert.match(steps("KX1", { keepOpen: false, noRebuild: false }, null, "o.tsv", null)[1], /^test +none: kitchen\.config has no \[tests\] command/);
  const { root, head, git } = repo();
  try {
    fs.writeFileSync(path.join(root, "kitchen.config"), '[paths.shared]\ntrail = "work/trail"\n\n[team]\ncook = "omp"\n');
    const station = (verb: string): Envelope => ({ verb, exit: 0, ok: true, data: { stations: [{ slice: "A", path: ".stations/A", head, branch: "slice/A" }] } as never, errors: [], sources: [] });
    const ran: string[] = [];
    const sh = { test: () => (ran.push("test"), { status: 0, output: "" }), rebuild: () => (ran.push("rebuild"), { status: 0, output: "" }), tidy: () => void ran.push("tidy") };
    const r = integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: false, trail: "work/trail/o.tsv", cwd: root }, station, () => {}, sh);
    assert.equal(r.exit, 2);
    assert.equal(r.errors[0].code, "no-tests");
    assert.equal(r.errors[0].message, NO_TESTS);
    assert.match(r.errors[0].fix, /\[tests\] then command = /);
    assert.deepEqual([ran, git("rev-parse", "main")], [[], head]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("INTEGRATE-6 the tests run on a clean copy of the head, not the root's working tree", () => {
  const { root, head, git } = repo();
  try {
    fs.writeFileSync(path.join(root, "a.txt"), "edited, not committed\n");
    fs.writeFileSync(path.join(root, "junk.txt"), "untracked\n");
    const r = testAt(root, "grep -qx committed a.txt && test ! -e junk.txt && echo PASS clean", head);
    assert.deepEqual([r.status, r.output], [0, "PASS clean\n"]);
    assert.equal(testAt(root, "exit 3", head).status, 3);
    // The copy is gone after each run, passed or failed.
    assert.equal(git("worktree", "list").split("\n").length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("INTEGRATE-3 records kitchen.config's [paths] private names are kept local, even when .gitignore misses them", () => {
  // A kitchen owner who lists work/ private but forgets .gitignore: the pre-push gate would refuse a records commit.
  const { root, head, git } = repo();
  const origin = `${root}.git`;
  try {
    spawnSync("git", ["init", "-q", "--bare", origin]);
    git("remote", "add", "origin", origin);
    git("branch", "slice/A");
    fs.writeFileSync(path.join(root, "kitchen.config"), '[tests]\ncommand = "true"\n\n[paths]\nprivate = ["work/"]\n');
    fs.mkdirSync(path.join(root, ORDERS), { recursive: true });
    fs.writeFileSync(path.join(root, ORDERS, "A.md"), "the brief\n");
    const data = (verb: string) => (verb === "list" ? { stations: [{ slice: "A", path: ".", head, branch: "slice/A" }] } : { from: head, to: head, commits: 0 });
    const station = (verb: string): Envelope => ({ verb, exit: 0, ok: true, data: data(verb) as never, errors: [], sources: [] });
    const sh = { test: () => ({ status: 0, output: "" }), rebuild: () => ({ status: 0, output: "" }), tidy: () => {} };
    const r = integrate({ slice: "A", keepOpen: true, dryRun: false, noRebuild: false, trail: "work/trail/o.tsv", cwd: root }, station, () => {}, sh);
    assert.deepEqual([r.exit, r.data!.records, r.data!.local, git("rev-parse", "main")], [0, [], [ORDERS, "work/trail/o.tsv"], head]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  }
});
