// What would make integrate close the wrong window, land past a red suite, or write a trail row that hides an
// issue. Nothing here lands, pushes or touches the canvas.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Node } from "./canvas.ts";
import { configTable } from "./measure.ts";
import { failures, staleBy, steps, trailRow, windowsOf } from "./integrate.ts";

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
  const tests = { at: "b".repeat(40), passed: 9 };
  const row = trailRow("KX1", land, tests, [], true);
  assert.deepEqual(row, ["integrate", "landed", "9 suites PASS at bbbbbbbbbbbb", "jstack integrate KX1: aaaaaaaaaaaa..bbbbbbbbbbbb, 2 commits; test.sh --at bbbbbbbbbbbb", "done", "KX1"]);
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
