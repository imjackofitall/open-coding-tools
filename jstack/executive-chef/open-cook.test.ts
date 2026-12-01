// What would break a cook opened in a station: a path that resolves in the station instead of the main checkout
// (its to-dos and events lost, its check testing the wrong tree), a launch line the shell mangles, or the cook
// landing in the wrong frame. Pure parts only: nothing here makes a station or opens a cook.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { frameId, groupId, nodeId, plan, teamCook, type Want } from "./open-cook.ts";

const CONFIG = `# a kitchen
[paths.shared]
todos = "work/todos"
[team]
coordinator = "omp"
cook = "omp --auto-approve --config .omp/cook.yml --max-cost 10"
cook_env = ["COOK_SLICE", "COOK_CHECK"]
[budgets]
paid_routes_approved = []
`;

test("the cook's launch line survives the shell, and its check runs from the station's root", () => {
  // A space and a quote in the kitchen's path, so a quoting slip shows.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "open cook's-"));
  const station = path.join(root, ".stations", "OC1");
  fs.mkdirSync(station, { recursive: true });
  fs.writeFileSync(path.join(station, "only-in-the-station"), "");
  fs.mkdirSync(path.join(root, "checks"));
  fs.writeFileSync(path.join(root, "checks", "OC1.sh"), "test -f only-in-the-station && pwd -P\n");
  // The cook here runs its own check, as the pass extension does, then names the brief it was given.
  const cook = `bash -c 'cd / && bash -c "$COOK_CHECK" && echo "$0"'`;
  const p = plan({ root, slice: "OC1", brief: "briefs/OC1.md", check: "checks/OC1.sh", cook, todos: "work/todos" });
  const r = spawnSync("bash", ["-c", p.cmd], { cwd: os.tmpdir(), encoding: "utf8" });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, `${fs.realpathSync(station)}\n@${path.join(root, "briefs/OC1.md")}\n`);
  assert.equal(p.station, station);
});

test("every path the cook writes to is absolute and in the main checkout, not the station", () => {
  const root = "/k";
  const p = plan({ root, slice: "OC1", brief: "b.md", check: "c.sh", cook: "omp", todos: "work/todos" });
  assert.deepEqual(Object.fromEntries(p.env), {
    COOK_SLICE: "OC1",
    COOK_CHECK: "cd /k/.stations/OC1 && bash /k/c.sh",
    COOK_EVENTS: "/k/.scratch/orchestration/events",
    COOK_TODOS: "/k/work/todos",
  });
  assert.match(p.cmd, /COOK_TODOS=\/k\/work\/todos omp @\/k\/b\.md$/);
});

test("--cost replaces the cook command's cap, or adds one", () => {
  const w: Want = { root: "/k", slice: "S", brief: "b", check: "c", cook: "omp --max-cost 10 --auto-approve", todos: "t", cost: 3 };
  assert.match(plan(w).cmd, / omp --max-cost 3 --auto-approve @/);
  assert.match(plan({ ...w, cook: "omp" }).cmd, / omp --max-cost 3 @/);
  assert.match(plan({ ...w, cost: undefined }).cmd, / omp --max-cost 10 --auto-approve @/);
});

test("refuses a slice that is not a name, and a launch line the terminal would cut", () => {
  const w: Want = { root: "/k", slice: "S", brief: "b", check: "c", cook: "omp", todos: "t" };
  for (const slice of ["../x", "a b", "-rf", ""]) assert.throws(() => plan({ ...w, slice }), /not a slice name/);
  assert.throws(() => plan({ ...w, root: `/${"k".repeat(400)}` }), /over the terminal's 1024/);
});

test("the cook command is [team]'s cook, not another table's or cook_env", () => {
  assert.equal(teamCook(CONFIG), "omp --auto-approve --config .omp/cook.yml --max-cost 10");
  assert.equal(teamCook('[other]\ncook = "no"\n[team] # the team\ncook_env = []\ncook = "yes" # cook\n'), "yes");
  assert.throws(() => teamCook('[other]\ncook = "no"\n[team]\ncoordinator = "omp"\n'), /no cook/);
});

test("the area's frame is the group with exactly that title", () => {
  const list = [
    "group-mx2vf98e-597be92b [group] Cooks · board extras",
    "term-mx2v3525-740ef8b3 [terminal] Cooks · board — WORKING",
    "group-mx314k0g-2f76437f [group] Cooks · board",
    "term-mx2vf98d-87964657 [terminal] pstack overview — IDLE — REPORTED SUCCESS",
  ].join("\n");
  assert.equal(frameId(list, "Cooks · board"), "group-mx314k0g-2f76437f");
  assert.equal(frameId(list, "pstack overview"), null);
  assert.equal(frameId("", "Cooks · board"), null);
});

test("reads the opened terminal and the made frame from nodeterm's replies", () => {
  const opened = "opened 1 terminal(s): term-mx34o9x3-648f2fea\ncontext-linked to you: term-mx34o9x3-648f2fea\n";
  assert.equal(nodeId(opened), "term-mx34o9x3-648f2fea");
  assert.equal(nodeId("canvas control is unavailable"), null);
  assert.equal(groupId("grouped 1 node(s) into group-mx314k0g-2f76437f\n"), "group-mx314k0g-2f76437f");
});
