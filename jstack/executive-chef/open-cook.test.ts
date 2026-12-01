// What would break a cook opened in a station: a path that resolves in the station instead of the main checkout
// (its to-dos and events lost, its check testing the wrong tree), a launch line the shell mangles, or the cook
// landing in the wrong frame, or a usage text over a real failure. Nothing here makes a station or opens a cook.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseList } from "./canvas.ts";
import { activeOrders, clash, footer, groupId, keepWithOrder, merges, nodeId, owns, plan, sentBrief, settle, teamCook, type Want } from "./open-cook.ts";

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
  assert.equal(r.stdout, `${fs.realpathSync(station)}\n@${path.join(root, ".scratch/orchestration/sent/OC1.md")}\n`);
  assert.equal(p.sent, path.join(root, ".scratch/orchestration/sent/OC1.md"));
  assert.equal(p.station, station);
});

test("every path the cook writes to is absolute and in the main checkout, not the station", () => {
  const root = "/k";
  const p = plan({ root, slice: "OC1", brief: "b.md", check: "c.sh", cook: "omp", todos: "work/todos" });
  assert.deepEqual(Object.fromEntries(p.env), {
    COOK_SLICE: "OC1",
    COOK_CHECK: "cd /k/.stations/OC1 && bash /k/c.sh",
    COOK_ORCH: "/k/.scratch/orchestration",
    COOK_EVENTS: "/k/.scratch/orchestration/events",
    COOK_TODOS: "/k/work/todos",
  });
  assert.match(p.cmd, /COOK_TODOS=\/k\/work\/todos omp @\/k\/\.scratch\/orchestration\/sent\/OC1\.md$/);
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

test("every cook's brief ends with the same footer, whatever the coordinator wrote", () => {
  const sent = sentBrief("Read jstack/worker.md first.\n\nFix the board.\n\n\n", "checks/OC1.sh");
  assert.ok(sent.startsWith("Read jstack/worker.md first.\n\nFix the board.\n\n---\n"));
  assert.ok(sent.endsWith(footer("checks/OC1.sh")));
  for (const line of [
    "- Read jstack/worker.md and jstack/craft.md first.",
    "- Keep your to-do list current with the todo tool.",
    "- Commit in your station and do not push: the coordinator lands your work on main.",
    "- Write anything for the executive chef (verdicts, reports) under $COOK_ORCH, not in your station, which is removed when you finish.",
    '- You finish when your check passes: `bash -c "$COOK_CHECK"` runs checks/OC1.sh from your station\'s root.',
  ])
    assert.ok(sent.includes(`\n${line}\n`), line);
});

test("the brief as sent and its check are kept in the order's records, in the main checkout", () => {
  // The active order is the one <order>-order.md in plans/; other plans and the archive folder are not orders.
  assert.deepEqual(activeOrders(["archive", "kitchen-and-team-order.md", "setup-tui-plan.md", "tui.md"]), ["kitchen-and-team"]);
  assert.deepEqual(activeOrders(["b-order.md", "a-order.md"]), ["a", "b"]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orders-"));
  try {
    fs.mkdirSync(path.join(root, "checks"));
    fs.writeFileSync(path.join(root, "checks", "OC1.sh"), "set -e\nbash jstack/test.sh\n");
    const sent = sentBrief("Fix the board.", "checks/OC1.sh");
    const kept = keepWithOrder(root, "kitchen-and-team", "OC1", sent, "checks/OC1.sh");
    assert.deepEqual(kept, ["work/orders/kitchen-and-team/briefs/OC1.md", "work/orders/kitchen-and-team/checks/OC1.sh"]);
    assert.deepEqual(
      kept.map((f) => fs.readFileSync(path.join(root, f), "utf8")),
      [sent, "set -e\nbash jstack/test.sh\n"],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reads the opened terminal and the made frame from nodeterm's replies", () => {
  const opened = "opened 1 terminal(s): term-mx34o9x3-648f2fea\ncontext-linked to you: term-mx34o9x3-648f2fea\n";
  assert.equal(nodeId(opened), "term-mx34o9x3-648f2fea");
  assert.equal(nodeId("canvas control is unavailable"), null);
  assert.equal(groupId("grouped 1 node(s) into group-mx314k0g-2f76437f\n"), "group-mx314k0g-2f76437f");
});

test("the usage prints only for an argument the command line got wrong", () => {
  const openCook = (...a: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL("open-cook.ts", import.meta.url)), ...a], { encoding: "utf8" });
  const bad = openCook("ZZ9", "--check", "c.sh", "--area", "Probe", "--title", "x", "--dry-run");
  assert.deepEqual([bad.status, bad.stderr.includes("usage:")], [2, true]);
  assert.match(bad.stderr, /missing --brief/);
  const order = openCook("ZZ9", "--brief", "b.md", "--check", "c.sh", "--area", "Probe", "--title", "x", "--order", "../x", "--dry-run");
  assert.deepEqual([order.status, order.stderr.includes("usage:")], [2, true]);
  assert.match(order.stderr, /--order \.\.\/x is not an order name/);
  // Good arguments, a failure after them: its own words, no usage.
  const later = openCook("ZZ9", "--brief", "no/such/brief.md", "--check", "no/such/check.sh", "--area", "Probe", "--title", "x", "--dry-run");
  assert.deepEqual([later.status, later.stderr.includes("usage:")], [1, false]);
  assert.match(later.stderr, /no\/such\/brief\.md is not a file/);
});

test("a brief's Owns line gives the paths it owns, notes and the sentences after it left out", () => {
  const brief = `# A slice
Do the thing, carefully.
Owns: jstack/executive-chef/, \`jstack/cli/jstack.ts\` (wiring the verbs, and more), .omp/ (the project config only), docs/jstack/executive-chef.md (only the lines naming the steps). Tests for the pure parts, never the canvas.
`;
  assert.deepEqual(owns(brief), ["jstack/executive-chef/", "jstack/cli/jstack.ts", ".omp/", "docs/jstack/executive-chef.md"]);
  assert.equal(owns("# A slice\nNo files named.\n"), null);
});

test("a brief that merges a station may take that station's files; its other stations' files still count", () => {
  const stations = [
    { slice: "DG4", files: ["docs/b.md", "jstack/a.ts"] },
    { slice: "OC9", files: ["jstack/c.ts"] },
  ];
  const changed = (s: (typeof stations)[number]) => s.files;
  const merger = "# Merge DG4\nOwns: jstack/a.ts, docs/b.md.\nMerges: slice/DG4. Then run the tests.\n";
  assert.deepEqual(merges(merger), ["DG4"]);
  assert.equal(clash(owns(merger)!, ["MG1", ...merges(merger)], stations, changed), null);
  // Merging DG4 clears DG4 alone: OC9's changes under jstack/ still stop the merge cook.
  assert.deepEqual(clash(["jstack/"], ["MG1", "DG4"], stations, changed), { slice: "OC9", files: ["jstack/c.ts"] });
  // A brief that merges nothing is still refused DG4's files.
  const other = "# Other\nOwns: jstack/a.ts.\n";
  assert.deepEqual(merges(other), []);
  assert.deepEqual(clash(owns(other)!, ["OT1", ...merges(other)], stations, changed), { slice: "DG4", files: ["jstack/a.ts"] });
});

// A stand-in nodeterm, never the real canvas: it answers `list` from a canvas it keeps, refuses a move that moves
// nothing in nodeterm's own words, frames a grouped node, records every call, and refuses one verb when asked.
const NEW = "term-mx50aaaa-00000001";
const FRAME = "group-mx50bbbb-00000002";
const CHEF = "group-mx39i0ew-004fcbf0";
const TOP_ROW = `${CHEF} [group] Executive chef @ 0,0 1560×1848
group-mx39eqsy-bd0830dc [group] Your view @ 1608,0 1680×1800
term-mx2uk4ii-00f74332 [terminal] Executive chef @ 28,62 1488×1752 in ${CHEF} — WORKING
web-mx334htl-3949f62f [web] Results @ 1636,62 1608×1704 in group-mx39eqsy-bd0830dc`;

function standIn(canvas: string, refuse = "") {
  const calls: string[] = [];
  const run = (c: string[]) => {
    calls.push(c[0]);
    const id = c[1]?.split("=")[1];
    if (c[0] === refuse) throw new Error(`nodeterm ${c.join(" ")} failed: ${refuse}: refused`);
    if (c[0] === "list") return canvas;
    if (c[0] === "move") {
      if (!parseList(canvas).find((n) => n.id === id)?.parent) throw new Error(`nodeterm ${c.join(" ")} failed: move: nothing moved (unknown ids, already there, or an invalid group cycle)`);
      canvas = canvas.replace(new RegExp(`^(${id} .*) in \\S+`, "m"), "$1");
      return "moved 1 node(s)\n";
    }
    if (c[0] === "group") {
      canvas = `${canvas.replace(new RegExp(`^${id} .*$`, "m"), (l) => `${l} in ${FRAME}`)}\n${FRAME} [group] ${c[2].split("=")[1]} @ 0,0 1104×1200`;
      return `grouped 1 node(s) into ${FRAME}\n`;
    }
    return "ok\n";
  };
  return { run, calls };
}

test("a cook opened at the top level is framed, named and tidied, with no move for nodeterm to refuse", () => {
  const s = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 4400,0 800×600`);
  assert.deepEqual(settle(s.run, NEW, null, "Kitchen", "Board test"), { frame: FRAME, failed: [] });
  assert.deepEqual(s.calls, ["list", "group", "list", "place", "rename", "list", "arrange", "resize", "arrange", "list", "place"]);
});

test("a cook opened inside the executive chef's frame is moved out before it is framed", () => {
  const s = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 3300,100 800×600 in ${CHEF}`);
  assert.deepEqual(settle(s.run, NEW, null, "Kitchen", "Board test"), { frame: FRAME, failed: [] });
  assert.deepEqual(s.calls, ["list", "move", "group", "list", "place", "rename", "list", "arrange", "resize", "arrange", "list", "place"]);
});

test("a canvas step that fails is reported, and the steps after it still run", () => {
  const framing = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 4400,0 800×600`, "group");
  const r = settle(framing.run, NEW, null, "Kitchen", "Board test");
  assert.equal(r.frame, null);
  assert.deepEqual([r.failed.length, /group/.test(r.failed[0])], [1, true]);
  assert.deepEqual(framing.calls, ["list", "group", "rename", "list", "arrange", "list"]);
  // An area that has its frame already: a refused name still leaves the canvas tidied.
  const naming = standIn(`${TOP_ROW}\n${FRAME} [group] Kitchen @ 0,1248 1104×1200\n${NEW} [terminal] cook @ 24,1310 800×600 in ${FRAME}`, "rename");
  const n = settle(naming.run, NEW, FRAME, "Kitchen", "Board test");
  assert.deepEqual([n.frame, n.failed.length], [FRAME, 1]);
  assert.deepEqual(naming.calls, ["rename", "list", "arrange", "resize", "arrange", "list", "place"]);
});
