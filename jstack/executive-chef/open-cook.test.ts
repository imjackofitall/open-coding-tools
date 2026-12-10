// What would break a cook opened in a station: a path that resolves in the station instead of the main checkout
// (its to-dos and events lost, its check testing the wrong tree), a launch line the shell mangles, the cook
// landing in the wrong frame, a usage text over a real failure, a second cook in a station whose cook still runs,
// a window with no cook in it, or a canvas step that moves what open-cook did not make. Only the COOK-4 test makes
// a station and starts a cook, a stand-in script, in a throwaway repo.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bind } from "../dashboard/core/cards/binding.testkit.ts";
import { groupId, nodeId, parseList } from "./canvas.ts";
import { owns, parsePs } from "./kitchen.ts";
import { kitchenConfig } from "./measure.ts";
import {
  activeOrders,
  clash,
  cookStarted,
  footer,
  keepWithOrder,
  LOG,
  liveCook,
  merges,
  parseCwds,
  plan,
  planManagedGate,
  START,
  type Shell,
  sentBrief,
  settle,
  startAlone,
  startCook,
  type Want,
  unsaid,
} from "./open-cook.ts";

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

test("KT4-5 check by type runs Bun and Go checks in the station", { timeout: 30_000 }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open cook's-")));
  try {
    const station = path.join(root, ".stations", "OC1");
    fs.mkdirSync(station, { recursive: true });
    fs.writeFileSync(path.join(station, "only-in-the-station"), "station input");
    fs.writeFileSync(path.join(root, "bun"), "#!/bin/sh\nexit 42\n", { mode: 0o755 });
    fs.writeFileSync(path.join(root, "a check.ts"), `
import assert from "node:assert/strict";
assert.equal(process.versions.bun, "1.4.5");
assert.equal(await Bun.file("only-in-the-station").text(), "station input");
`);
    fs.writeFileSync(path.join(root, "check_test.go"), `package check
import ("os"; "testing")
func TestStation(t *testing.T) {
  if _, err := os.Stat("only-in-the-station"); err != nil { t.Fatal(err) }
  if err := os.WriteFile("go-checked", nil, 0600); err != nil { t.Fatal(err) }
}
`);
    const cook = `bash -c 'cd / && bash -c "$COOK_CHECK" && echo "$0"'`;
    for (const check of ["a check.ts", "check_test.go"]) {
      const p = plan({ root, slice: "OC1", check, cook, todos: "work/todos" });
      const r = spawnSync("bash", ["-c", p.cmd], {
        cwd: os.tmpdir(), encoding: "utf8", env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
      });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.equal(r.stdout.trimEnd().split("\n").at(-1), `@${path.join(root, ".scratch/orchestration/sent/OC1.md")}`);
    }
    assert.ok(fs.existsSync(path.join(station, "go-checked")), "go test ran the check");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("check by type refuses everything except .ts and .go", () => {
  const w = { root: "/k", slice: "OC1", cook: "omp", todos: "work/todos" };
  for (const check of ["check.sh", "check.js", "check"]) {
    assert.throws(() => plan({ ...w, check }), /unsupported check type; use a \.ts or \.go check/);
  }
});

test("a reallocated station refuses a linked managed gate asset", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "managed-gate-")));
  try {
    const station = path.join(root, "station");
    const trusted = path.join(root, "trusted");
    const hooks = ".scratch/jstack/git-hooks";
    const staged = path.join(station, ".scratch/jstack");
    const files = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "pre-push", "_gate", "_chain"]
      .map(name => `git-hooks/${name}`).concat("hooks/_native", "dashboard/core/config.ts", "dashboard/core/cards/proof.ts");
    for (const dir of [trusted, staged]) {
      for (const name of files) {
        const file = path.join(dir, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, name, { mode: 0o700 });
      }
    }
    for (const [cwd, args] of [
      [root, ["init", "--quiet"]],
      [root, ["config", "core.hooksPath", "kitchen/git-hooks"]],
      [station, ["init", "--quiet"]],
      [station, ["config", "--worktree", "core.hooksPath", hooks]],
    ] as const) {
      const result = spawnSync("git", [...args], { cwd, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
    }
    const trustedHook = path.join(trusted, "git-hooks/pre-commit");
    const stationHook = path.join(station, hooks, "pre-commit");
    assert.equal(planManagedGate(root, station, trusted), undefined);
    fs.unlinkSync(stationHook);
    fs.symlinkSync(trustedHook, stationHook);
    assert.throws(() => planManagedGate(root, station, trusted), /station Git gate does not match/);
    assert.equal(fs.readlinkSync(stationHook), trustedHook);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("every path the cook writes to is absolute and in the main checkout, not the station", () => {
  const root = "/k";
  const p = plan({ root, slice: "OC1", check: "c.ts", cook: "omp", todos: "work/todos" });
  assert.deepEqual(Object.fromEntries(p.env.filter(([key]) => key !== "COOK_CHECK")), {
    COOK_SLICE: "OC1",
    COOK_ORCH: "/k/.scratch/orchestration",
    COOK_EVENTS: "/k/.scratch/orchestration/events",
    COOK_TODOS: "/k/work/todos",
  });
  assert.match(p.cmd, /COOK_TODOS=\/k\/work\/todos omp @\/k\/\.scratch\/orchestration\/sent\/OC1\.md$/);
});

test("--cost replaces the cook command's cap, or adds one", () => {
  const w: Want = { root: "/k", slice: "S", check: "c.ts", cook: "omp --max-cost 10 --auto-approve", todos: "t", cost: 3 };
  assert.match(plan(w).cmd, / omp --max-cost 3 --auto-approve @/);
  assert.match(plan({ ...w, cook: "omp" }).cmd, / omp --max-cost 3 @/);
  assert.match(plan({ ...w, cost: undefined }).cmd, / omp --max-cost 10 --auto-approve @/);
});

test("refuses a slice that is not a name", () => {
  const w: Want = { root: "/k", slice: "S", check: "c.ts", cook: "omp", todos: "t" };
  for (const slice of ["../x", "a b", "-rf", ""]) assert.throws(() => plan({ ...w, slice }), /not a slice name/);
});

test("the cook command is [team]'s cook, not another table's or cook_env", () => {
  assert.equal(kitchenConfig(CONFIG).team.cook, "omp --auto-approve --config .omp/cook.yml --max-cost 10");
  assert.equal(kitchenConfig('[other]\ncook = "no"\n[team] # the team\ncook_env = []\ncook = "yes" # cook\n').team.cook, "yes");
  assert.equal(kitchenConfig('[other]\ncook = "no"\n[team]\ncoordinator = "omp"\n').team.cook, undefined);
});

test("an omp cook's brief includes its shell check and commit instructions", () => {
  const sent = sentBrief("Read jstack/worker.md first.\n\nFix the board.\n\n\n", "checks/OC1.ts");
  assert.ok(sent.startsWith("Read jstack/worker.md first.\n\nFix the board.\n\n---\n"));
  assert.ok(sent.endsWith(footer("checks/OC1.ts")));
  assert.doesNotMatch(sent, /nodeterm|report-outcome/i);
  for (const line of [
    "- Read jstack/worker.md and jstack/craft.md first.",
    "- Commit in your station and do not push: the coordinator lands your work on main.",
    "- Write anything for the executive chef (verdicts, reports) under $COOK_ORCH, not in your station, which is removed when you finish.",
    '- You finish when your check passes: `bash -c "$COOK_CHECK"` runs checks/OC1.ts from your station\'s root.',
    "- Your brief's Reader: line is who the work is for, and its Chef: line is what the chef asked, in his own words. Build for that reader and those words: where they leave a choice open, make the one you can undo and say so, never a guess at what he meant.",
    "- Never stop to wait for a reply: send your note and keep working; your turn ends only when you are finished.",
  ])
    assert.ok(sent.includes(`\n${line}\n`), line);
});

test("a Chipolata cook finishes its checklist before jstack commits and hands in", () => {
  const sent = sentBrief("Fix the board.", "checks/OC1.ts", true);
  assert.match(sent, /Run the assigned check with `run_check`/);
  assert.match(sent, /After your turn, jstack creates the station commit, checks it again and hands it in/);
  assert.match(sent, /Committing, pushing and landing are not tasks for you or your checklist/);
  assert.doesNotMatch(sent, /COOK_CHECK|COOK_ORCH|Commit in your station|ponytail/);
});

test("PONYTAIL-1 the OMP brief tells the cook to use the ponytail skill at full", () => {
  assert.ok(sentBrief("Fix the board.", "checks/OC1.ts").includes("\n- Use the ponytail skill at full on all your code: the smallest change that fully does the job.\n"));
});

test("the brief as sent and its check are kept in the order's records, in the main checkout", () => {
  assert.deepEqual(activeOrders(["archive", "MKT001-kitchen-and-team-order.md", "MPT001-setup-tui-plan.md", "old-order.md"]), ["kitchen-and-team"]);
  assert.deepEqual(activeOrders(["MBB001-b-order.md", "MAA001-a-order.md"]), ["a", "b"]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orders-"));
  try {
    fs.mkdirSync(path.join(root, "checks"));
    fs.writeFileSync(path.join(root, "checks", "OC1.ts"), 'console.log("checked");\n');
    const sent = sentBrief("Fix the board.", "checks/OC1.ts");
    const kept = keepWithOrder(root, "kitchen-and-team", "OC1", sent, "checks/OC1.ts");
    assert.deepEqual(kept, ["work/orders/kitchen-and-team/briefs/OC1.md", "work/orders/kitchen-and-team/checks/OC1.ts"]);
    assert.deepEqual(
      kept.map((f) => fs.readFileSync(path.join(root, f), "utf8")),
      [sent, 'console.log("checked");\n'],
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

test("the usage prints only for an argument the command line got wrong", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "open-cook-usage-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const repo = spawnSync("git", ["init", "-q", "--template=", cwd], { encoding: "utf8" });
  assert.equal(repo.status, 0, repo.stderr);
  const openCook = (...a: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL("open-cook.ts", import.meta.url)), ...a], { cwd, encoding: "utf8" });
  const bad = openCook("ZZ9", "--check", "c.ts", "--area", "Probe", "--title", "x", "--dry-run");
  assert.deepEqual([bad.status, bad.stderr.includes("usage:")], [2, true]);
  assert.match(bad.stderr, /missing --brief/);
  const order = openCook("ZZ9", "--brief", "b.md", "--check", "c.ts", "--area", "Probe", "--title", "x", "--order", "../x", "--dry-run");
  assert.deepEqual([order.status, order.stderr.includes("usage:")], [2, true]);
  assert.match(order.stderr, /--order \.\.\/x is not an order name/);
  // Good arguments, a failure after them: its own words, no usage.
  const later = openCook("ZZ9", "--brief", "no/such/brief.md", "--check", "no/such/check.ts", "--area", "Probe", "--title", "x", "--dry-run");
  assert.deepEqual([later.status, later.stderr.includes("usage:")], [1, false]);
  assert.match(later.stderr, /no\/such\/brief\.md is not a file/);
});

test("R-JSTK-18 open-cook is refused in a bound kitchen before any effect, naming the managed launch", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-cook-bound-")));
  spawnSync("git", ["-C", root, "init", "-q"]);
  fs.writeFileSync(path.join(root, "b.md"), "# A slice\n");
  fs.writeFileSync(path.join(root, "c.ts"), "");
  bind(root, "live");
  const files = () => spawnSync("find", [root, "-not", "-path", "*/.git/*"], { encoding: "utf8" }).stdout;
  const before = files();
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("open-cook.ts", import.meta.url)), "ZZ9", "--brief", "b.md", "--check", "c.ts", "--area", "Probe", "--title", "x"], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /^open-cook: bound: .*managed launch, park, resume and reconcile, from jstack level 2/);
  assert.equal(files(), before);
  assert.equal(spawnSync("git", ["-C", root, "worktree", "list"], { encoding: "utf8" }).stdout.trim().split("\n").length, 1);
});

test("CLI-1 open-cook answers when run through a symlinked folder, as /tmp is on macOS", () => {
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "open-cook-")), "linked");
  fs.symlinkSync(fileURLToPath(new URL(".", import.meta.url)), link);
  const r = spawnSync(process.execPath, [path.join(link, "open-cook.ts"), "--help"], { encoding: "utf8" });
  assert.deepEqual([r.status, r.stdout.includes("usage:")], [0, true], r.stderr);
});

test("a brief's Owns line gives the paths it owns, notes and the sentences after it left out", () => {
  const brief = `# A slice
Do the thing, carefully.
Owns: jstack/executive-chef/, \`jstack/cli/jstack.ts\` (wiring the verbs, and more), .omp/ (the project config only), docs/jstack/executive-chef.md (only the lines naming the steps). Tests for the pure parts, never the canvas.
`;
  assert.deepEqual(owns(brief), ["jstack/executive-chef/", "jstack/cli/jstack.ts", ".omp/", "docs/jstack/executive-chef.md"]);
  assert.equal(owns("# A slice\nNo files named.\n"), null);
});

test("COOK-3 a brief without its Owns, Reader or Chef line is refused, naming each", () => {
  const whole = 'Owns: jstack/a.ts.\nReader: the chef, reading the board on his phone\nChef: "make the board show what I need first" (1 Dec)\n';
  assert.deepEqual(unsaid(whole), []);
  assert.deepEqual(unsaid(whole.replace(/“|"/g, "“").replace("first“", "first”")), []);
  // A Chef line that quotes nothing is the coordinator's words, not the chef's.
  assert.deepEqual(unsaid(whole.replace(/Chef: .*/, "Chef: he wants the board fixed")), ['Chef: "<the chef\'s own words for what he asked>"']);
  assert.deepEqual(unsaid(whole.replace(/Chef: .*/, 'Chef: ""')), ['Chef: "<the chef\'s own words for what he asked>"']);
  assert.deepEqual(unsaid("# A slice\nFix the board.\n"), ["Owns: <the paths it changes>", "Reader: <who the work is for>", 'Chef: "<the chef\'s own words for what he asked>"']);
  // open-cook refuses before it makes a station, naming what is missing.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "brief-"));
  try {
    assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
    fs.writeFileSync(path.join(root, "kitchen.config"), CONFIG);
    fs.writeFileSync(path.join(root, "b.md"), "# A slice\nOwns: a.ts.\n");
    fs.writeFileSync(path.join(root, "c.ts"), "export {};\n");
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("open-cook.ts", import.meta.url)), "ZZ9", "--brief", "b.md", "--check", "c.ts", "--area", "Probe", "--title", "x", "--dry-run"], { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /b\.md lacks a line Reader: <who the work is for>, a line Chef: "<the chef's own words for what he asked>"\./);
    assert.ok(!fs.existsSync(path.join(root, ".stations")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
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
// nothing in nodeterm's own words, frames a grouped node, records every call, refuses one verb when asked, and,
// when asked, shoves the executive chef's window aside as a side effect of one verb.
const NEW = "term-mx50aaaa-00000001";
const FRAME = "group-mx50bbbb-00000002";
const CHEF = "group-mx39i0ew-004fcbf0";
const CHEF_TERM = "term-mx2uk4ii-00f74332";
const TOP_ROW = `${CHEF} [group] Executive chef @ 0,0 1560×1848
group-mx39eqsy-bd0830dc [group] Your view @ 1608,0 1680×1800
${CHEF_TERM} [terminal] Executive chef @ 28,62 1488×1752 in ${CHEF} — WORKING
web-mx334htl-3949f62f [web] Results @ 1636,62 1608×1704 in group-mx39eqsy-bd0830dc`;

function standIn(canvas: string, refuse = "", shove = "") {
  const calls: string[] = [];
  const run = (c: string[]) => {
    calls.push(c[0]);
    const id = c[1]?.split("=")[1];
    if (c[0] === refuse) throw new Error(`nodeterm ${c.join(" ")} failed: ${refuse}: refused`);
    if (c[0] === shove) canvas = canvas.replace(`${CHEF_TERM} [terminal] Executive chef @ 28,62`, `${CHEF_TERM} [terminal] Executive chef @ 28,900`);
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
  // Every change runs between two lists; the changes alone say what was done.
  return { run, calls, changes: () => calls.filter((c) => c !== "list") };
}

test("a cook opened at the top level is framed, named and tidied, with no move for nodeterm to refuse", () => {
  const s = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 4400,0 800×600`);
  const mine = new Set([NEW]);
  assert.deepEqual(settle(s.run, NEW, null, "Kitchen", "Board test", mine), { frame: FRAME, failed: [] });
  assert.ok(!s.changes().includes("move"));
  // The frame it made is open-cook's, so tidy may move it.
  assert.ok(mine.has(FRAME));
});

test("automatic layout does not ask to close an empty frame", () => {
  const empty = "group-mx50cccc-00000003";
  const s = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 4400,0 800×600\n${empty} [group] Tasting @ 5000,0 600×400`, "close");
  assert.deepEqual(settle(s.run, NEW, null, "Kitchen", "Board test", new Set([NEW, empty])), { frame: FRAME, failed: [] });
});

test("keep-open names the new managed pane without rearranging the canvas", () => {
  const s = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 4400,0 800×600`);
  assert.deepEqual(settle(s.run, NEW, null, "Kitchen", "Board test", new Set([NEW]), true), { frame: null, failed: [] });
  assert.deepEqual(s.changes(), ["rename"]);
});

test("a cook opened inside the executive chef's frame is moved out before it is framed", () => {
  const s = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 3300,100 800×600 in ${CHEF}`);
  assert.deepEqual(settle(s.run, NEW, null, "Kitchen", "Board test", new Set([NEW])), { frame: FRAME, failed: [] });
  assert.deepEqual(s.changes().slice(0, 2), ["move", "group"]);
});

test("a canvas step that fails is reported, and the steps after it still run", () => {
  const framing = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 4400,0 800×600`, "group");
  const r = settle(framing.run, NEW, null, "Kitchen", "Board test", new Set([NEW]));
  assert.equal(r.frame, null);
  assert.deepEqual([r.failed.length, /group/.test(r.failed[0])], [1, true]);
  assert.deepEqual(framing.changes(), ["group", "rename"]);
  // An area that has its frame already: a refused name still leaves the canvas tidied.
  const naming = standIn(`${TOP_ROW}\n${FRAME} [group] Kitchen @ 0,1248 1104×1200\n${NEW} [terminal] cook @ 24,1310 800×600 in ${FRAME}`, "rename");
  const n = settle(naming.run, NEW, FRAME, "Kitchen", "Board test", new Set([NEW, FRAME]));
  assert.deepEqual([n.frame, n.failed.length], [FRAME, 1]);
  assert.ok(naming.changes().includes("resize"), "tidy still sizes the cook's window");
});

test("a canvas step that moves the executive chef's window fails naming it, and no step runs after it", () => {
  const s = standIn(`${TOP_ROW}\n${NEW} [terminal] cook @ 4400,0 800×600`, "", "group");
  const r = settle(s.run, NEW, null, "Kitchen", "Board test", new Set([NEW]));
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0], new RegExp(`^nodeterm group .* moved what open-cook did not make:\\n  ${CHEF_TERM} "Executive chef" from 28,62 1488×1752 in ${CHEF} to 28,900 `));
  assert.deepEqual(s.changes(), ["group"]);
});

// ps -ww -axo pid=,lstart=,args= on a kitchen whose IR1 station was reclaimed while its cook kept running.
const SENT_IR1 = "/k/.scratch/orchestration/sent/IR1.md";
const PS = `  4242 Tue Dec  1 12:19:12 2026 omp --auto-approve --config .omp/cook.yml --max-cost 25 @${SENT_IR1}
  4300 Tue Dec  1 12:20:00 2026 -zsh
  4311 Tue Dec  1 12:21:00 2026 omp --auto-approve --config .omp/cook.yml --max-cost 10 @/k/.scratch/orchestration/sent/L-IR1.md`;
const COOK = kitchenConfig(CONFIG).team.cook!;

test("COOK-1 a station whose cook is still running is refused, even after reclaim", () => {
  // The lease is not asked: reclaim releases it while the cook's process runs on.
  const refused = liveCook(parsePs(PS), "IR1", COOK, "/k/.stations/IR1", SENT_IR1);
  assert.match(refused ?? "", /IR1's cook is still running \(pid 4242: .*sent\/IR1\.md\)/);
  assert.match(refused ?? "", /close its window or kill 4242, then open the cook again/);
  assert.equal(liveCook(parsePs(PS), "IR2", COOK, "/k/.stations/IR2", "/k/.scratch/orchestration/sent/IR2.md"), null);
});

test("COOK-1 only a cook's process counts, never open-cook's own", () => {
  const station = "/k/.stations/IR2";
  const sent = "/k/.scratch/orchestration/sent/IR2.md";
  // open-cook naming the slice's brief, the coordinator and an omp worker running a cook's server, all in the station.
  const others = `  5000 Tue Dec  1 12:30:00 2026 node jstack/executive-chef/open-cook.ts IR2 --brief ${sent} --check .scratch/orchestration/checks/IR2.sh
  5001 Tue Dec  1 12:30:00 2026 omp
  5002 Tue Dec  1 12:30:00 2026 /u/.local/bin/omp __omp_worker_shell_process --source s.sh -- npm run dev`;
  // Every process in the station, as lsof -Fn reports it.
  const seen = (ps: string) => {
    const procs = parsePs(ps);
    const cwds = parseCwds(procs.map((p) => `p${p.pid}\nfcwd\nn${station}\n`).join(""));
    return procs.map((p) => ({ ...p, cwd: cwds.get(p.pid) }));
  };
  assert.equal(liveCook(seen(others), "IR2", COOK, station, sent), null);
  // A cook in the station counts by its folder, even started on an older brief path.
  const inStation = `${others}\n  5003 Tue Dec  1 12:31:00 2026 omp --auto-approve --config .omp/cook.yml --max-cost 10 @/k/.scratch/orchestration/slices/IR2.md`;
  assert.match(liveCook(seen(inStation), "IR2", COOK, station, sent) ?? "", /pid 5003:/);
  // A cook on the sent brief counts wherever it runs.
  const onBrief = `${others}\n  5004 Tue Dec  1 12:32:00 2026 omp --auto-approve --config .omp/cook.yml @${sent}`;
  assert.match(liveCook(parsePs(onBrief), "IR2", COOK, station, sent) ?? "", /pid 5004:/);
});

// A stand-in shell: a clock that moves only when open-cook sleeps, and ps that shows the cook from a given look on.
function shell(showsOn: number | null) {
  const calls: string[] = [];
  let t = 0;
  let looks = 0;
  let opened = 0;
  const sh: Shell = {
    run: (c) => {
      calls.push(c.join(" "));
      return c[0] === "open-terminal" ? `opened 1 terminal(s): term-mx50aaaa-0000000${++opened}\n` : "ok\n";
    },
    ps: () => (++looks === showsOn ? parsePs(PS) : []),
    sleep: (ms) => {
      t += ms;
    },
    now: () => t,
  };
  return { sh, calls, looks: () => looks, waited: () => t };
}
const open = ["open-terminal", "--request-id=r-1"];

test("COOK-2 a cook that shows on the second look is taken", () => {
  const s = shell(2);
  const mine = new Set<string>();
  assert.equal(startCook(s.sh, open, SENT_IR1, mine).node, "term-mx50aaaa-00000001");
  assert.deepEqual(s.calls, ["open-terminal --request-id=r-1"]);
  assert.deepEqual([s.looks(), s.waited()], [2, START.every]);
  assert.ok(mine.has("term-mx50aaaa-00000001"));
});

test("COOK-2 a failed cook launch keeps one pane and never asks to close it", () => {
  const s = shell(null);
  assert.throws(() => startCook(s.sh, open, SENT_IR1, new Set()),
    /no cook started.*check pane term-mx50aaaa-00000001\. No retry started/);
  assert.deepEqual(s.calls, ["open-terminal --request-id=r-1"]);
  assert.equal(s.waited(), START.wait);
});

test("the cook is found by its brief as sent, not by another kitchen's brief whose path ends the same", () => {
  const s = shell(null);
  s.sh.ps = () => parsePs(`  4242 Tue Dec  1 12:19:12 2026 node /opt/omp/bin/omp @/old${SENT_IR1}`);
  assert.equal(cookStarted(s.sh, SENT_IR1), null);
  s.sh.ps = () => parsePs(PS);
  assert.equal(cookStarted(s.sh, SENT_IR1)?.pid, 4242);
});

test("COOK-4 with no nodeterm the cook runs in the background, its output logged in the station", () => {
  const station = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "alone-")));
  const broker = path.join(station, "fixture-broker");
  const started = path.join(station, ".scratch", "started");
  let pid = 0;
  try {
    fs.writeFileSync(broker, [
      "#!/bin/sh", 'test "$#" -eq 2 && test "$1 $2" = "launch cook" || exit 2',
      'printf "running in %s\\n" "$PWD"', 'echo "$$" > .scratch/started', "exec /bin/sleep 15",
    ].join("\n"), { mode: 0o755 });
    const cook = startAlone({ station, sent: "brief.md" }, broker, () => {
      if (!fs.existsSync(started)) return;
      pid = Number(fs.readFileSync(started, "utf8").trim());
      if (pid) return { pid, args: "fixture-broker launch cook", start: 0 };
    });
    assert.equal(cook.pid, pid);
    assert.equal(fs.readFileSync(path.join(station, LOG), "utf8"), `running in ${station}\n`);
  } finally {
    if (pid) process.kill(-pid);
    fs.rmSync(station, { recursive: true, force: true });
  }
});
