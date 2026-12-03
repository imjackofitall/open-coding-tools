// What would put a cook where the chef can't find it, or move what is not open-cook's: a window the wrong size, a
// new area's frame left beside the executive chef or on top of another frame instead of at the end of the area row,
// a frame that grew overlapping the next, the executive chef's frame, the chef's view, a note or another kitchen's
// window moved, or a label the canvas cuts. Pure parts read from a real `list --geometry on`, and the CLI against a
// stand-in nodeterm that answers as the real one does.
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { areaFrame, areaName, areas, emptiedBy, type Here, keep, type Node, NodetermError, NOWHERE, nextSlot, ours, parseList, placeCalls, record, recorded, showView, tidy, windowCalls } from "./canvas.ts";

// The chef's canvas on 1 December, after decision 17: the executive chef at the size the chef gave it, top left.
const LIST = `group-mx39i0ew-004fcbf0 [group] Executive chef @ 0,0 1560×1848
group-mx40v08o-e2441b7b [group] Docs @ 1152,1896 2136×1200
group-mx3yx428-b37d2b35 [group] The display @ 0,1896 1104×1200
group-mx39eqsy-bd0830dc [group] Your view @ 1608,0 1680×1800
term-mx2uk4ii-00f74332 [terminal] Executive chef @ 28,62 1488×1752 in group-mx39i0ew-004fcbf0 — WORKING
web-mx334htl-3949f62f [web] Results @ 1636,62 1608×1704 in group-mx39eqsy-bd0830dc
term-mx43qluj-2039793a [terminal] Fixing: the card sheet, in your words @ 28,1958 1028×1100 in group-mx3yx428-b37d2b35 — WORKING
term-mx441ifu-df40a7a4 [terminal] Refining: the jstack docs, in today's decisions @ 1180,1958 1028×1100 in group-mx40v08o-e2441b7b — WORKING`;
const CHEF = "group-mx39i0ew-004fcbf0";
const VIEW = "group-mx39eqsy-bd0830dc";
const DISPLAY = "group-mx3yx428-b37d2b35";
const DOCS = "group-mx40v08o-e2441b7b";
// What open-cook made there, as its records name them: the two area frames and their cooks' windows.
const MINE = new Set([DISPLAY, "term-mx43qluj-2039793a", DOCS, "term-mx441ifu-df40a7a4"]);
const place = (id: string, x: number, y: number) => ["place", `--nodes=${id}`, `--x=${x}`, `--y=${y}`];

test("reads each node's place, size, frame and title from nodeterm's list", () => {
  const nodes = parseList(`${LIST}\nnot a row`);
  assert.equal(nodes.length, 8);
  assert.deepEqual(nodes.find((n) => n.id === "term-mx43qluj-2039793a"), {
    id: "term-mx43qluj-2039793a",
    kind: "terminal",
    title: "Fixing: the card sheet, in your words",
    x: 28,
    y: 1958,
    w: 1028,
    h: 1100,
    parent: DISPLAY,
  });
  assert.equal(nodes.find((n) => n.id === VIEW)?.parent, null);
});

test("a canvas already in the layout moves nothing, and neither top frame is arranged", () => {
  const nodes = parseList(LIST);
  assert.deepEqual(areas(nodes, MINE).map((a) => a.title), ["The display", "Docs"]);
  assert.deepEqual(placeCalls(nodes, MINE), []);
  assert.deepEqual(
    windowCalls(nodes, MINE).map((c) => c.join(" ")),
    [DISPLAY, DOCS].map((g) => `arrange --group=${g} --layout=row --gap=24`),
  );
});

test("the area row sits 48 px under the lower of the executive chef and the chef's view, which never move", () => {
  // The old layout: the chef's view top left, the executive chef beside it, the row at a fixed 1248 under both.
  const old = LIST.replace("Executive chef @ 0,0", "Executive chef @ 1728,0")
    .replace("Your view @ 1608,0", "Your view @ 0,0")
    .replace("Docs @ 1152,1896", "Docs @ 1152,1248")
    .replace("The display @ 0,1896", "The display @ 0,1248");
  assert.deepEqual(placeCalls(parseList(old), MINE), [place(DISPLAY, 0, 1896), place(DOCS, 1152, 1896)]);
  // A taller view sets the row.
  const tall = LIST.replace("Your view @ 1608,0 1680×1800", "Your view @ 1608,0 1680×2400");
  assert.deepEqual(placeCalls(parseList(tall), MINE), [place(DISPLAY, 0, 2448), place(DOCS, 1152, 2448)]);
  // An executive chef the chef made wider moves nothing: the view is the chef's, not open-cook's.
  const wide = LIST.replace("Executive chef @ 0,0 1560×1848", "Executive chef @ 0,0 2000×1848");
  assert.deepEqual(placeCalls(parseList(wide), MINE), []);
});

test("a new area goes at the end of the row, 48 px on, its window sized 1028 by 1100", () => {
  const made = `${LIST}
group-new1-00000001 [group] Board cards @ 3300,40 900×700
term-new1-00000002 [terminal] Building: propose @ 3320,80 800×600 in group-new1-00000001 — WORKING`;
  const mine = new Set([...MINE, "group-new1-00000001", "term-new1-00000002"]);
  const nodes = parseList(made);
  assert.deepEqual(nextSlot(nodes, "group-new1-00000001"), place("group-new1-00000001", 3336, 1896));
  assert.deepEqual(windowCalls(nodes, mine).filter((c) => c[0] === "resize"), [["resize", "--nodes=term-new1-00000002", "--width=1028", "--height=1100"]]);
  assert.ok(windowCalls(nodes, mine).some((c) => c.join(" ") === "arrange --group=group-new1-00000001 --layout=row --gap=24"));
  // Once placed there, the row is in order and nothing else moves.
  const placed = parseList(made.replace("Board cards @ 3300,40 900×700", "Board cards @ 3336,1896 900×700"));
  assert.deepEqual(areas(placed, mine).map((a) => a.title), ["The display", "Docs", "Board cards"]);
  assert.deepEqual(placeCalls(placed, mine), []);
});

test("a new area lands after a frame open-cook did not make, not on top of it", () => {
  // Only the new frame is open-cook's: The display and Docs came before its records did.
  const nodes = parseList(`${LIST}\ngroup-new1-00000001 [group] Board cards @ 3300,40 900×700`);
  assert.deepEqual(nextSlot(nodes, "group-new1-00000001"), place("group-new1-00000001", 3336, 1896));
});

test("a frame that drifted out of the row goes back to its place in it, not to the end", () => {
  const nodes = parseList(LIST.replace("Docs @ 1152,1896", "Docs @ 1152,1872"));
  assert.deepEqual(placeCalls(nodes, MINE), [place(DOCS, 1152, 1896)]);
});

test("a frame that grows pushes the frames after it along, keeping the 48 px gap", () => {
  const nodes = parseList(LIST.replace("The display @ 0,1896 1104×1200", "The display @ 0,1896 1500×1200"));
  assert.deepEqual(placeCalls(nodes, MINE), [place(DOCS, 1548, 1896)]);
});

test("an area's name fits the frame's label: 20 characters at most, no prefix", () => {
  assert.equal(areaName(" Gates and stations "), "Gates and stations");
  assert.throws(() => areaName("Card and question rules"), /20 characters/);
  assert.throws(() => areaName("Cooks · board"), /no prefix/);
  assert.throws(() => areaName(""), /20 characters/);
});

// The chef's canvas shared with another kitchen: the chef's note at the top, another kitchen's executive chef, and
// a note the chef dropped into Docs. The display has drifted, so tidy has something to move.
const NOTE = "sticky-mx50cccc-00000003";
const OTHER = "group-mx50dddd-00000004";
const OTHER_TERM = "term-mx50eeee-00000005";
const IN_DOCS = "sticky-mx50ffff-00000006";
const SHARED = `${LIST.replace("The display @ 0,1896", "The display @ 0,1700")}
${NOTE} [sticky] Tomorrow @ 3400,0 300×300
${OTHER} [group] Executive chef @ 5000,0 1560×1848
${OTHER_TERM} [terminal] Executive chef @ 5028,62 1488×1752 in ${OTHER} — WORKING
${IN_DOCS} [sticky] Ask the chef @ 2400,1958 300×300 in ${DOCS}`;

// An in-process stand-in nodeterm: answers `list` from the canvas it keeps, records every call, and lets a changing
// call shove a node aside, as a side effect, when `push` says so.
function canvasOf(text: string, push = (t: string, _c: string[]) => t) {
  const calls: string[] = [];
  const run = (c: string[]) => {
    calls.push(c.join(" "));
    if (c[0] === "list") return text;
    text = push(text, c);
    return "ok\n";
  };
  return { run, calls, changes: () => calls.filter((c) => !c.startsWith("list")) };
}

test("CANVAS-1 tidy leaves a sticky note and another kitchen's window where they are", () => {
  const s = canvasOf(SHARED);
  tidy(s.run, false, MINE);
  // Docs holds the chef's note, so arranging or moving it would move the note: it is left as it is.
  assert.deepEqual(s.changes(), [`arrange --group=${DISPLAY} --layout=row --gap=24`, place(DISPLAY, 0, 1896).join(" ")]);
  for (const id of [NOTE, OTHER, OTHER_TERM, IN_DOCS, DOCS, CHEF, VIEW]) assert.ok(!s.changes().some((c) => c.includes(id)), id);
  // Every change runs between two lists of the canvas.
  assert.deepEqual(s.calls.slice(0, 4), ["list --geometry=on", "list --geometry=on", `arrange --group=${DISPLAY} --layout=row --gap=24`, "list --geometry=on"]);
});

test("CANVAS-1 a call that moves a node open-cook did not make fails naming it", () => {
  // nodeterm shoves the chef's note down when The display is arranged.
  const s = canvasOf(SHARED, (t, c) => (c[0] === "arrange" ? t.replace("Tomorrow @ 3400,0", "Tomorrow @ 3400,96") : t));
  assert.throws(
    () => tidy(s.run, false, MINE),
    (e) => e instanceof NodetermError && e.code === "moved-other" && e.message.includes(`${NOTE} "Tomorrow" from 3400,0 300×300 to 3400,96 300×300`),
  );
  // Nothing is moved after it: The display stays where it drifted to.
  assert.deepEqual(s.changes(), [`arrange --group=${DISPLAY} --layout=row --gap=24`]);
});

// A stand-in nodeterm that records every call and answers `list` from a canvas file. It refuses to arrange an empty
// group, as nodeterm does, and refuses every place once `refuse-place` exists. Its home is a git checkout holding
// open-cook's records, as a kitchen's main checkout does, and tidy runs there.
const EMPTY = "group-empty-00000001";
const OPENED = "term-fakelaunch-00000001";
const STAND_IN = `echo "$*" >>"$HOME/calls"
case "$1" in
  list) cat "$HOME/list" ;;
  open-agent)
    [ "$#" = 6 ] && [ "$2" = "--agent=jstack-cook" ] && [ "$4" = "--group=${DOCS}" ] && [ "$6" = "--run-now" ] || exit 2
    (cd "\${3#--cwd=}" && "$TEST_RUNTIME" "$TEST_OPEN_COOK" --start) <"$HOME/input" >"$HOME/agent-out" 2>"$HOME/agent-err"
    printf '%s\\n' "$?" >"$HOME/agent-status"
    printf '123 Tue Dec  1 12:19:12 2026 cook @%s/.scratch/orchestration/sent/Launch.md\\n' "$PWD" >"$HOME/ps-rows"
    echo "${OPENED} [terminal] Cook @ 2232,1958 1028×1100 in ${DOCS}" >>"$HOME/list"
    echo "opened 1 agent session(s): ${OPENED}" ;;
  open-terminal) echo "cook should open as an agent" >&2; exit 2 ;;
  rename)
    awk -v id="\${2#--node=}" -v title="\${3#--title=}" '$1 == id { sub(/] .* @ /, "] " title " @ ") } { print }' "$HOME/list" >"$HOME/next" &&
      mv "$HOME/next" "$HOME/list" ;;
  arrange) grep -Eq " in \${2#--group=}( — |$)" "$HOME/list" || { echo "arrange: this group is empty" >&2; exit 1; } ;;
  close)
    [ ! -f "$HOME/refuse-close" ] || { echo "denied by user" >&2; exit 1; }
    awk -v ids="\${2#--node=}" 'BEGIN { n = split(ids, id, ","); for (i = 1; i <= n; i++) drop[id[i]] = 1 } !($1 in drop)' "$HOME/list" >"$HOME/next" &&
      mv "$HOME/next" "$HOME/list" ;;
  place) [ -f "$HOME/refuse-place" ] && { echo "place: no such node" >&2; exit 1; } ;;
esac
exit 0
`;
const RECORDS = [
  { slice: "CS1", node: "term-mx43qluj-2039793a", title: "Fixing: the card sheet", frame: DISPLAY },
  { slice: "DC1", node: "term-mx441ifu-df40a7a4", title: "Refining: the jstack docs", frame: DOCS },
  { slice: "TS1", node: "term-gone-00000009", title: "Tasting", frame: EMPTY },
];
function tidyWith(list: string, refusePlace = false, options: {
  events?: Record<string, { result: string; node: string }>;
  live?: string;
  dryRun?: boolean;
  refuseClose?: boolean;
} = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-"));
  try {
    const shim = path.join(home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, STAND_IN);
    fs.writeFileSync(path.join(home, "list"), `${list}\n`);
    if (refusePlace) fs.writeFileSync(path.join(home, "refuse-place"), "");
    if (options.refuseClose) fs.writeFileSync(path.join(home, "refuse-close"), "");
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
    if (options.live) {
      fs.writeFileSync(path.join(home, "ps"), `#!/bin/sh\nprintf '%s\\n' '123 Tue Dec  1 12:19:12 2026 omp @/k/sent/${options.live}.md'\n`, { mode: 0o755 });
      env.PATH = `${home}:${process.env.PATH ?? ""}`;
    }
    assert.equal(spawnSync("git", ["init", "-q", home]).status, 0);
    const nodes = path.join(home, ".scratch/orchestration/nodes");
    fs.mkdirSync(nodes, { recursive: true });
    for (const r of RECORDS) fs.writeFileSync(path.join(nodes, `${r.slice}.json`), `${JSON.stringify(r)}\n`);
    if (options.events) {
      const events = path.join(home, ".scratch/orchestration/events");
      fs.mkdirSync(events, { recursive: true });
      for (const [key, event] of Object.entries(options.events))
        fs.writeFileSync(path.join(events, `${key}.json`), JSON.stringify({ key, ...event }));
    }
    const jstack = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));
    const r = spawnSync(process.execPath, [jstack, "canvas", "tidy", "--json", ...(options.dryRun ? ["--dry-run"] : [])], { cwd: home, encoding: "utf8", env });
    assert.ok(r.stdout, r.stderr);
    return {
      code: r.status,
      env: JSON.parse(r.stdout),
      calls: fs.readFileSync(path.join(home, "calls"), "utf8").trim().split("\n"),
      canvas: fs.readFileSync(path.join(home, "list"), "utf8"),
    };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function withCook(cook: string, use: (home: string, root: string, open: () => SpawnSyncReturns<string>) => void, agent = 'cook_agent = "jstack-cook"') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cook canvas's-")));
  try {
    const root = path.join(home, "kitchen");
    const write = (p: string, text: string, mode?: number) => {
      const file = path.join(home, p);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text, { mode });
    };
    const git = (...a: string[]) => {
      const r = spawnSync("git", ["-C", root, ...a], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    write("kitchen/.gitignore", ".scratch/\n.stations/\n");
    fs.cpSync(fileURLToPath(new URL("../cli/fixtures/kitchen/.plans/", import.meta.url)), path.join(root, ".plans"), { recursive: true });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "test");
    git("config", "user.email", "test@example.invalid");
    git("add", "-A");
    git("-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "kitchen");
    write("kitchen/kitchen.config", `[paths.shared]\ntodos = "work/todos"\n[team]\n${agent}\ncook = "${cook}"\ncook_env = ["COOK_SLICE", "COOK_CHECK", "COOK_ORCH", "COOK_EVENTS", "COOK_TODOS"]\n`);
    write("kitchen/brief.md", 'Owns: board.ts\nReader: the chef\nChef: "Read $this exactly"\n\nKeep the `ticks` and "quotes".\n');
    write("kitchen/a check.sh", "pwd -P\n");
    write("kitchen/.scratch/orchestration/nodes/DC1.json", JSON.stringify(RECORDS[1]));
    write("Library/Application Support/node-terminal/canvas-control/nodeterm.sh", STAND_IN);
    write("list", `${LIST}\n`);
    write("input", "from stdin\n");
    write("ps", '#!/bin/sh\nif [ -f "$HOME/ps-rows" ]; then cat "$HOME/ps-rows"; fi\n', 0o755);
    for (const name of ["omp", "claude"]) write(name, '#!/bin/sh\nexec "$TEST_RUNTIME" "$HOME/agent.ts" "${0##*/}" "$@"\n', 0o755);
    write("agent.ts", `import fs from "node:fs";
import { execFileSync } from "node:child_process";
const [agent, ...args] = process.argv.slice(2);
const brief = fs.readFileSync(args.at(-1)!.slice(1), "utf8");
const { COOK_CHECK, COOK_SLICE, COOK_ORCH, COOK_EVENTS, COOK_TODOS } = process.env;
const env = { COOK_SLICE, COOK_ORCH, COOK_EVENTS, COOK_TODOS };
const checked = execFileSync("bash", ["-c", COOK_CHECK!], { cwd: "/", encoding: "utf8" }).trimEnd();
console.log(JSON.stringify({ agent, args, brief, env, checked, input: fs.readFileSync(0, "utf8") }));
console.error("from stderr");
process.exit(17);
`);
    const launcher = fileURLToPath(new URL("open-cook.ts", import.meta.url));
    use(home, root, () => spawnSync(process.execPath, [
      launcher, "Launch", "--card", "PS-13", "--brief", "brief.md", "--check", "a check.sh",
      "--area", "Docs", "--title", "Cook docs", "--order", "test",
    ], {
      cwd: root, encoding: "utf8", timeout: 10_000,
      env: {
        ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, NODETERM_NODE_ID: "",
        COOK_SLICE: "parent", COOK_CHECK: "false", COOK_ORCH: "parent", COOK_EVENTS: "parent", COOK_TODOS: "parent",
        TEST_RUNTIME: process.execPath, TEST_OPEN_COOK: launcher,
      },
    }));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

for (const [agent, flags] of [["omp", "--auto-approve"], ["claude", "--"]]) {
  test(`KT-2 agent agnostic: ${agent} gets the saved brief, report-outcome footer and environment`, () => {
    withCook(`${agent} ${flags}`, (home, root, open) => {
      const r = open();
      assert.equal(r.status, 0, r.stderr || r.error?.message);
      assert.match(r.stdout, /^card +PS-13: took the card$/m);
      const orch = path.join(root, ".scratch/orchestration");
      const station = path.join(root, ".stations/Launch");
      const sent = path.join(orch, "sent/Launch.md");
      const brief = fs.readFileSync(sent, "utf8");
      assert.equal(fs.readFileSync(path.join(root, "work/orders/test/briefs/Launch.md"), "utf8"), brief);
      const report = 'sh "$HOME/Library/Application Support/node-terminal/canvas-control/nodeterm.sh" report-outcome';
      const last = brief.trimEnd().split("\n").at(-1);
      assert.ok(last?.includes(`\`${report} --outcome succeeded\``));
      assert.ok(last.includes(`\`${report} --outcome failed --note "<why>"\``));
      const receipt = JSON.parse(fs.readFileSync(path.join(home, "agent-out"), "utf8"));
      assert.deepEqual(receipt, {
        agent,
        args: [flags, `@${sent}`],
        brief,
        env: {
          COOK_SLICE: "Launch", COOK_ORCH: orch,
          COOK_EVENTS: path.join(orch, "events"), COOK_TODOS: path.join(root, "work/todos"),
        },
        checked: station,
        input: "from stdin\n",
      });
      assert.equal(fs.readFileSync(path.join(home, "agent-err"), "utf8"), "from stderr\n");
      assert.equal(fs.readFileSync(path.join(home, "agent-status"), "utf8"), "17\n");
      assert.ok(!fs.existsSync(path.join(station, ".scratch/cook.sh")));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(orch, "nodes/Launch.json"), "utf8")), {
        slice: "Launch", node: OPENED, title: "Cook docs", frame: DOCS,
      });
      const canvas = parseList(fs.readFileSync(path.join(home, "list"), "utf8"));
      assert.deepEqual(canvas.filter((n) => n.id !== OPENED), parseList(LIST));
      assert.deepEqual(canvas.find((n) => n.id === OPENED), {
        id: OPENED, kind: "terminal", title: "Cook docs", x: 2232, y: 1958, w: 1028, h: 1100, parent: DOCS,
      });
    });
  });
}

test("KT-2 missing cook_agent explains the one-time setup and makes nothing", () => {
  withCook("omp", (home, root, open) => {
    const r = open();
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /cook_agent is missing.*Settings.*bun jstack\/executive-chef\/open-cook\.ts --start/);
    assert.ok(!fs.existsSync(path.join(root, ".stations")));
    assert.ok(!fs.existsSync(path.join(home, "calls")));
  }, "");
});

test("KT-2 --start refuses a detached station even with a saved launch", () => {
  withCook("omp", (home, root, open) => {
    const launched = open();
    assert.equal(launched.status, 0, launched.stderr || launched.error?.message);
    const cwd = path.join(root, ".stations/Launch");
    assert.equal(spawnSync("git", ["switch", "--detach"], { cwd }).status, 0);
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("open-cook.ts", import.meta.url)), "--start"], {
      cwd, encoding: "utf8", env: { ...process.env, HOME: home },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /must run in \.stations\/<slice> on branch slice\/<slice>/);
  });
});

test("tidy on the canvas as it is now arranges each of open-cook's areas, each between two lists, and moves no frame", () => {
  const r = tidyWith(LIST);
  assert.equal(r.code, 0, JSON.stringify(r.env));
  const listed = "list --geometry=on";
  assert.deepEqual(r.calls, [
    listed,
    ...[DISPLAY, DOCS].flatMap((g) => [listed, `arrange --group=${g} --layout=row --gap=24`, listed]),
    listed,
  ]);
});

test("an empty frame of open-cook's is closed, in one call, and never arranged or placed", () => {
  const r = tidyWith(`${LIST}\n${EMPTY} [group] Tasting @ 7000,1300 600×400`);
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual(r.calls.filter((c) => c.includes(EMPTY)), [`close --node=${EMPTY}`]);
});

test("CANVAS-7 tidy closes only the current finished cook and its empty frame", () => {
  const [finished, restarted, running] = RECORDS;
  const canvas = `${LIST}\n${EMPTY} [group] Tasting @ 7000,1300 1104×1200\n${running.node} [terminal] Tasting @ 7028,1362 1028×1100 in ${EMPTY}`;
  const r = tidyWith(canvas, false, { live: running.slice, events: {
    [finished.slice]: { result: "pass", node: finished.node },
    [restarted.slice]: { result: "pass", node: "term-old-00000001" },
    [running.slice]: { result: "pass", node: running.node },
  } });
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual(r.calls.filter((c) => c.startsWith("close ")), [`close --node=${finished.node},${DISPLAY}`]);
  assert.deepEqual(parseList(r.canvas).map((n) => n.id), parseList(canvas).map((n) => n.id).filter((id) => id !== finished.node && id !== DISPLAY));
});

test("CANVAS-7 dry-run and denial do not close finished windows", () => {
  const [finished] = RECORDS;
  const events = { [finished.slice]: { result: "pass", node: finished.node } };
  const preview = tidyWith(LIST, false, { events, dryRun: true });
  assert.equal(preview.code, 0, JSON.stringify(preview.env));
  assert.ok(preview.env.data.calls.includes(`close --node=${finished.node},${DISPLAY}`));
  assert.deepEqual(preview.calls, ["list --geometry=on"]);
  assert.equal(preview.canvas, `${LIST}\n`);

  const denied = tidyWith(LIST, false, { events, refuseClose: true });
  assert.equal(denied.code, 2);
  assert.match(denied.env.errors[0].message, /denied by user/);
  assert.equal(denied.canvas, `${LIST}\n`);
});

// What nodeterm does with a call, on the canvas text: close drops nodes, move puts them in a frame, place moves one.
function act(t: string, c: string[]) {
  const val = (k: string) => c.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? "";
  const lines = t.split("\n");
  const id = (l: string) => l.split(" ")[0];
  if (c[0] === "close") return lines.filter((l) => !val("node").split(",").includes(id(l))).join("\n");
  if (c[0] === "move") return lines.map((l) => (val("nodes").split(",").includes(id(l)) ? l.replace(/( in \S+)?( — .*)?$/, (_, _in, state) => ` in ${val("group")}${state ?? ""}`) : l)).join("\n");
  if (c[0] === "place") return lines.map((l) => (id(l) === val("nodes") ? l.replace(/@ -?\d+,-?\d+/, `@ ${val("x")},${val("y")}`) : l)).join("\n");
  return t;
}
const DOCS2 = "group-mx50gggg-00000007";
const DUP = "term-mx50hhhh-00000008";
// The chef's canvas after open-cook made frames it did not reuse: a second Docs, an empty Tasting, and the areas far
// right. The display's frame predates frame records: only its window is recorded, as is the second Docs's.
const MESSY = `${LIST.replace("The display @ 0,1896", "The display @ 4000,1896").replace("Docs @ 1152,1896", "Docs @ 5200,1896")}
${DOCS2} [group] Docs @ 7500,1896 1100×1200
${DUP} [terminal] Fixing: more docs @ 7528,1958 1028×1100 in ${DOCS2} — WORKING
${EMPTY} [group] Tasting @ 9000,1896 600×400`;
const MESSY_RECORDS = new Set(["term-mx43qluj-2039793a", DOCS, "term-mx441ifu-df40a7a4", DUP, EMPTY]);

test("CANVAS-2 duplicate area frames are merged, empties closed in one call, and the row starts at x 0", () => {
  const s = canvasOf(MESSY, act);
  tidy(s.run, false, MESSY_RECORDS);
  assert.deepEqual(s.changes(), [
    `move --nodes=${DUP} --group=${DOCS}`,
    `close --node=${DOCS2},${EMPTY}`,
    ...[DISPLAY, DOCS].map((g) => `arrange --group=${g} --layout=row --gap=24`),
    place(DISPLAY, 0, 1896).join(" "),
    place(DOCS, 1152, 1896).join(" "),
  ]);
  for (const id of [CHEF, VIEW, "term-mx2uk4ii-00f74332"]) assert.ok(!s.changes().some((c) => c.includes(id)), id);
});

test("CANVAS-2 a frame closes with its last window, and a frame holding only recorded windows is open-cook's", () => {
  const nodes = parseList(MESSY);
  const mine = ours(nodes, MESSY_RECORDS);
  assert.deepEqual([DISPLAY, DOCS, DOCS2, CHEF, VIEW].map((id) => mine.has(id)), [true, true, true, false, false]);
  // open-cook puts a cook in the leftmost frame of its area, and never in one it did not make.
  assert.equal(areaFrame(nodes, "Docs", mine), DOCS);
  assert.equal(areaFrame(nodes, "Executive chef", mine), null);
  // integrate closes a frame with its last window, never the executive chef's.
  assert.deepEqual(emptiedBy(nodes, ["term-mx43qluj-2039793a"], mine), [DISPLAY]);
  assert.deepEqual(emptiedBy(nodes, [DUP], mine), [DOCS2]);
  assert.deepEqual(emptiedBy(nodes, ["term-mx2uk4ii-00f74332"], mine), []);
  // A slice opened again keeps what its first cook made among open-cook's own.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nodes-"));
  try {
    fs.writeFileSync(path.join(dir, "TS1.json"), JSON.stringify(record("TS1", "term-new", "Tasting", "group-new", { node: "term-old", frame: "group-old" })));
    assert.deepEqual([...recorded(dir)].sort(), ["group-new", "group-old", "term-new", "term-old"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a refused canvas call is reported as nodeterm's refusal, not as a missing agent node", () => {
  const r = tidyWith(LIST.replace("Docs @ 1152,1896", "Docs @ 1152,1872"), true);
  assert.equal(r.code, 2);
  const [e] = r.env.errors;
  assert.equal(e.code, "canvas-call");
  assert.equal(e.message, `nodeterm place --nodes=${DOCS} --x=1152 --y=1896 failed: place: no such node`);
  assert.doesNotMatch(e.fix, /agent node/);
});

// A stand-in nodeterm that keeps the canvas as nodes and does with each call what nodeterm does, as far as jstack
// relies on it: a frame hugs what it holds (28 px in at the left and right, 62 at the top, 34 at the bottom), group
// wraps loose nodes in a new frame where they are, arrange lays a frame's nodes in a row from its top left, and
// place, as nodeterm's does, resets each window it moves to 768 by 432.
function nodetermOf(text: string) {
  const nodes = parseList(text);
  const calls: string[] = [];
  const val = (c: string[], k: string) => c.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? "";
  const byId = (id: string) => nodes.find((n) => n.id === id)!;
  const kids = (id: string) => nodes.filter((n) => n.parent === id);
  const fit = (id: string | null) => {
    const k = id ? kids(id) : [];
    if (!id || !k.length) return;
    const g = byId(id);
    const [x, y] = [Math.min(...k.map((n) => n.x)) - 28, Math.min(...k.map((n) => n.y)) - 62];
    Object.assign(g, { x, y, w: Math.max(...k.map((n) => n.x + n.w)) + 28 - x, h: Math.max(...k.map((n) => n.y + n.h)) + 34 - y });
    fit(g.parent);
  };
  const shift = (n: Node, dx: number, dy: number, shrink: boolean) => {
    Object.assign(n, { x: n.x + dx, y: n.y + dy }, shrink && n.kind !== "group" && { w: 768, h: 432 });
    for (const k of kids(n.id)) shift(k, dx, dy, shrink);
  };
  let made = 0;
  const run = (c: string[]) => {
    calls.push(c.join(" "));
    const ids = val(c, "nodes").split(",");
    if (c[0] === "list") return nodes.map((n) => `${n.id} [${n.kind}] ${n.title} @ ${n.x},${n.y} ${n.w}×${n.h}${n.parent ? ` in ${n.parent}` : ""}`).join("\n");
    if (c[0] === "group") {
      const id = `group-fake${++made}-0000000${made}`;
      nodes.push({ id, kind: "group", title: val(c, "label"), x: 0, y: 0, w: 0, h: 0, parent: null });
      for (const n of ids) byId(n).parent = id;
      fit(id);
      return `grouped ${ids.length} node(s) into ${id}\n`;
    }
    if (c[0] === "move") for (const n of ids) byId(n).parent = val(c, "group") === "top" ? null : val(c, "group");
    if (c[0] === "resize") for (const n of ids) Object.assign(byId(n), {
      ...(val(c, "width") && { w: +val(c, "width") }),
      ...(val(c, "height") && { h: Math.min(1600, +val(c, "height")) }),
    });
    if (c[0] === "arrange") {
      const ordered = val(c, "nodes") ? ids.map(byId) : null;
      const g = byId(ordered ? ordered[0].parent! : val(c, "group"));
      let x = g.x + 28;
      for (const k of ordered ?? kids(g.id)) {
        shift(k, x - k.x, g.y + 62 - k.y, false);
        x += k.w + +val(c, "gap");
      }
    }
    if (c[0] === "place") for (const n of ids) shift(byId(n), +val(c, "x") - byId(n).x, +val(c, "y") - byId(n).y, true);
    for (const n of ids) fit(nodes.find((m) => m.id === n)?.parent ?? null);
    if (c[0] === "move" || (c[0] === "arrange" && val(c, "group"))) fit(val(c, "group"));
    return "ok\n";
  };
  const at = (id: string) => {
    const n = byId(id);
    return `${n.x},${n.y} ${n.w}×${n.h}${n.parent ? ` in ${n.parent}` : ""}`;
  };
  return { run, calls, at, byId };
}

// plugin-studio's canvas on 1 December: no top frames, the chef's terminal bare at the top left, the board beside it,
// and a cook's frame tidy had put on top of the chef's terminal, its window at nodeterm's 768 by 432.
const STUDIO_CHEF = "term-mx2uida5-2e899fd0";
const STUDIO_BOARD = "browser-mx46l9xr-83eaeae4";
const STUDIO_AREA = "group-mx4kxmlm-2aa630d4";
const STUDIO_COOK = "term-mx4kxlf9-10aa2c24";
const STUDIO = `${STUDIO_CHEF} [terminal] Executive chef @ 0,0 1152×1008 — WORKING
${STUDIO_BOARD} [browser] Board · plugin-studio @ 1176,0 1584×1056
${STUDIO_AREA} [group] TW-8080 speed @ 0,0 824×528
${STUDIO_COOK} [terminal] TW-8080 sound 5 @ 28,62 768×432 in ${STUDIO_AREA} — WORKING`;
const STUDIO_MINE = new Set([STUDIO_AREA, STUDIO_COOK]);

test("CANVAS-3 with no top frames the cook row goes under the chef's window and the board, never on them", () => {
  assert.deepEqual(placeCalls(parseList(STUDIO), STUDIO_MINE), [place(STUDIO_AREA, 0, 1104)]);
  const s = nodetermOf(STUDIO);
  const [chef, board] = [s.at(STUDIO_CHEF), s.at(STUDIO_BOARD)];
  tidy(s.run, false, STUDIO_MINE);
  // The cook's window at its size, its frame 48 px under the lower of the two, and neither of them touched.
  assert.equal(s.at(STUDIO_COOK), `28,1166 1028×1100 in ${STUDIO_AREA}`);
  assert.deepEqual([s.byId(STUDIO_AREA).x, s.byId(STUDIO_AREA).y], [0, 1104]);
  assert.deepEqual([s.at(STUDIO_CHEF), s.at(STUDIO_BOARD)], [chef, board]);
  for (const id of [STUDIO_CHEF, STUDIO_BOARD]) assert.ok(!s.calls.some((c) => !c.startsWith("list") && c.includes(id)), id);
});

test("CANVAS-3 the display opens in a Your view made beside an Executive chef made around the chef's terminal", () => {
  const display = "browser-mx50new0-00000001";
  const s = nodetermOf(`${STUDIO}\n${display} [browser] Board · plugin-studio @ 2800,0 768×432`);
  const board = s.at(STUDIO_BOARD);
  const { view, made } = showView(s.run, display);
  assert.deepEqual(made, ["Executive chef", "Your view"]);
  const chef = s.byId(STUDIO_CHEF).parent!;
  assert.equal(s.byId(chef).title, "Executive chef");
  assert.equal(s.at(STUDIO_CHEF), `0,0 1488×1600 in ${chef}`);
  const [c, v] = [s.byId(chef), s.byId(view)];
  assert.deepEqual([v.title, v.x, v.y], ["Your view", c.x + c.w + 48, c.y]);
  assert.equal(s.at(display), `${v.x + 28},${v.y + 62} 2088×1600 in ${view}`);
  // The old board is neither open-cook's nor the new display: it stays as it was.
  assert.equal(s.at(STUDIO_BOARD), board);
  // Then tidy puts the cooks under both frames, from the left of the chef's.
  tidy(s.run, false, STUDIO_MINE);
  assert.deepEqual([s.byId(STUDIO_AREA).x, s.byId(STUDIO_AREA).y], [c.x, Math.max(c.y + c.h, v.y + v.h, 1056) + 48]);
  assert.equal(s.at(display), `${v.x + 28},${v.y + 62} 2088×1600 in ${view}`);

  // On a canvas that has both frames, it makes none and puts the display in the chef's view.
  const t = nodetermOf(`${LIST}\n${display} [browser] Board · plate @ 0,0 800×600`);
  assert.deepEqual(showView(t.run, display), { view: VIEW, made: [] });
  assert.match(t.at(display), new RegExp(`2088×1600 in ${VIEW}$`));
  assert.deepEqual([t.byId(VIEW).x, t.byId(VIEW).y], [1608, 0]);
});

// plugin-studio's canvas on 2 December, before `dash open --canvas`: the chef's frame wider than the one made around
// its terminal, and the cook row nodeterm left above it.
const STUDIO_CHEF_FRAME = "group-mx4lvha1-bb9a5648";
const SPEED = "group-mx55krjm-2ac556ac";
const SPEED_COOKS = ["term-mx55kquo-89cd1745", "term-mx55l0o2-f7a4718a", "term-mx55lav4-c8df73e1"];
const SPEED_MINE = new Set([SPEED, ...SPEED_COOKS]);
const STUDIO_BEFORE = `${STUDIO_CHEF_FRAME} [group] Executive chef @ 0,568 1224×744
${SPEED} [group] Plugin speed @ 0,0 2424×528
${STUDIO_CHEF} [terminal] Executive chef @ 44,630 1152×648 in ${STUDIO_CHEF_FRAME} — WORKING
${SPEED_COOKS[0]} [terminal] Every plugin: sound @ 828,62 768×432 in ${SPEED} — WORKING
${SPEED_COOKS[1]} [terminal] Every plugin: screen @ 28,62 768×432 in ${SPEED} — WORKING
${SPEED_COOKS[2]} [terminal] Every plugin: export @ 1628,62 768×432 in ${SPEED} — WORKING`;
// The same canvas after it: Your view at 1704, inside the chef's frame (856..2080), and the cook row on Your view.
const STUDIO_VIEW = "group-mx55u9z0-3453e49d";
const STUDIO_AFTER = `${STUDIO_VIEW} [group] Your view @ 1704,0 2160×1200
${STUDIO_CHEF_FRAME} [group] Executive chef @ 856,0 1224×744
${SPEED} [group] Plugin speed @ 856,792 3192×1200
${STUDIO_CHEF} [terminal] Executive chef @ 884,62 1152×648 in ${STUDIO_CHEF_FRAME} — WORKING
${SPEED_COOKS[0]} [terminal] Every plugin: sound @ 1936,854 1028×1100 in ${SPEED} — WORKING
${SPEED_COOKS[1]} [terminal] Every plugin: screen @ 884,854 1028×1100 in ${SPEED} — WORKING
${SPEED_COOKS[2]} [terminal] Every plugin: export @ 2988,854 1028×1100 in ${SPEED} — WORKING
browser-mx55u9fi-d08e07af [browser] Board · plugin-studio @ 1740,62 2088×1104 in ${STUDIO_VIEW}`;
// `canvas tidy` there: this session is the chef's, and the display's title names the kitchen, not the folder.
const STUDIO_HERE: Here = { session: STUDIO_CHEF, display: () => false };

test("CANVAS-3 Your view is made at the Executive chef frame's right edge + 48 when that frame is wider than the default", () => {
  const display = "browser-mx50new0-00000001";
  const s = nodetermOf(`${STUDIO_BEFORE}\n${display} [browser] Board · plugin-studio @ 0,0 768×432`);
  const { view } = showView(s.run, display, { session: STUDIO_CHEF, display: (n) => n.id === display });
  const c = s.byId(STUDIO_CHEF_FRAME);
  assert.deepEqual([s.byId(view).x, s.byId(view).y], [c.x + c.w + 48, 568]);
});

test("CANVAS-3 tidy puts the cooks 48 below the lower of the Executive chef and Your view", () => {
  const s = nodetermOf(STUDIO_AFTER);
  tidy(s.run, false, SPEED_MINE, STUDIO_HERE);
  assert.deepEqual([s.byId(SPEED).x, s.byId(SPEED).y], [856, 1200 + 48]);
});

test("CANVAS-3 no frame tidy places overlaps Your view or the Executive chef frame", () => {
  const s = nodetermOf(STUDIO_AFTER);
  tidy(s.run, false, SPEED_MINE, STUDIO_HERE);
  const meets = (a: Node, b: Node) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const hits = [STUDIO_CHEF_FRAME, STUDIO_VIEW].filter((t) => meets(s.byId(SPEED), s.byId(t))).map((t) => s.byId(t).title);
  assert.deepEqual(hits, []);
});

// plugin-studio's canvas on 2 December as `dash open --canvas` found it: no Your view, the chef's frame at 1656,0,
// the cooks' frames at nodeterm's sizes left of and under it, and the new display where nodeterm opened it.
const NEW_DISPLAY = "browser-mx58tc76-057f4eb1";
const TASTING = "group-mx56ufcw-a64da486";
const NO_VIEW = `${STUDIO_CHEF_FRAME} [group] Executive chef @ 1656,0 1224×744
${SPEED} [group] Plugin speed @ 0,0 1632×1008
${TASTING} [group] Tasting @ 0,1032 840×528
${STUDIO_CHEF} [terminal] Executive chef @ 1700,62 1152×648 in ${STUDIO_CHEF_FRAME} — WORKING
${SPEED_COOKS[0]} [terminal] Every plugin: sound @ 828,62 768×432 in ${SPEED} — WORKING
${SPEED_COOKS[1]} [terminal] Every plugin: screen @ 28,62 768×432 in ${SPEED}
${SPEED_COOKS[2]} [terminal] Every plugin: export @ 28,526 768×432 in ${SPEED}
term-mx56vgdh-77b44411 [terminal] Taste TW-8080 @ 28,1094 768×432 in ${TASTING} — WORKING
${NEW_DISPLAY} [browser] Board · plugin-studio @ 884,1094 768×432`;
const NO_VIEW_HERE: Here = { session: STUDIO_CHEF, display: (n) => n.id === NEW_DISPLAY };

test("CANVAS-3 with no Your view, dash open makes it at the Executive chef frame's right edge + 48, at its top", () => {
  const s = nodetermOf(NO_VIEW);
  const { view } = showView(s.run, NEW_DISPLAY, NO_VIEW_HERE);
  const c = s.byId(STUDIO_CHEF_FRAME);
  assert.deepEqual([s.byId(view).x, s.byId(view).y], [c.x + c.w + 48, 0]);
});

test("CANVAS-3 with no Your view, tidy after dash open puts the cooks 48 below the lower of the Executive chef and Your view", () => {
  const s = nodetermOf(NO_VIEW);
  const { view } = showView(s.run, NEW_DISPLAY, NO_VIEW_HERE);
  tidy(s.run, false, new Set([...SPEED_MINE, TASTING, "term-mx56vgdh-77b44411"]), NO_VIEW_HERE);
  const [c, v] = [s.byId(STUDIO_CHEF_FRAME), s.byId(view)];
  assert.deepEqual([s.byId(SPEED).x, s.byId(SPEED).y], [c.x, Math.max(c.y + c.h, v.y + v.h) + 48]);
});

test("CANVAS-3 a Your view nodeterm leaves off the Executive chef's side fails naming where it is", () => {
  // nodeterm answered `placed in "plugin-studio"; that project is not on screen`, and the place never landed.
  const s = nodetermOf(NO_VIEW);
  const run = (c: string[]) => (c[0] === "place" ? "ok\n" : s.run(c));
  assert.throws(() => showView(run, NEW_DISPLAY, NO_VIEW_HERE), /Your view is at 856,1032, not at 3264,0/);
});

// Another kitchen on the same canvas, listed first: its Executive chef, taller than ours, and its Your view beside it
// holding its display.
const THEIRS = ["group-other1-0000000a", "term-other2-0000000b", "group-other3-0000000c", "web-other4-0000000d"];
const OTHER_TOP = `${THEIRS[0]} [group] Executive chef @ 5000,0 1560×2400
${THEIRS[1]} [terminal] Executive chef @ 5028,62 1488×2304 in ${THEIRS[0]} — WORKING
${THEIRS[2]} [group] Your view @ 6608,0 2144×1200
${THEIRS[3]} [web] Board · other @ 6636,62 2088×1104 in ${THEIRS[2]}`;

test("CANVAS-5 another kitchen's top frames listed first are never taken for this kitchen's", () => {
  const display = "browser-mx50new0-00000001";
  // This session runs in our Executive chef's terminal; the new window is our display.
  const here: Here = { session: "term-mx2uk4ii-00f74332", display: (n) => n.id === display };
  const s = nodetermOf(`${OTHER_TOP}\n${LIST}\n${display} [browser] Board · plate @ 0,0 800×600`);
  const theirs = THEIRS.map(s.at);
  assert.deepEqual(showView(s.run, display, here), { view: VIEW, made: [] });
  assert.match(s.at(display), new RegExp(`2088×1600 in ${VIEW}$`));
  const [c, v] = [s.byId(CHEF), s.byId(VIEW)];
  assert.deepEqual([v.x, v.y], [c.x + c.w + 48, c.y]);
  // The cook row goes under our two frames, from our chef's left edge, not under the other kitchen's.
  tidy(s.run, false, MINE, here);
  assert.deepEqual([s.byId(DISPLAY).x, s.byId(DISPLAY).y], [c.x, Math.max(c.y + c.h, v.y + v.h) + 48]);
  assert.deepEqual(THEIRS.map(s.at), theirs);
  assert.ok(!s.calls.some((call) => !call.startsWith("list") && THEIRS.some((id) => call.includes(id))), s.calls.join("\n"));
});

test("CANVAS-4 a window shrunk by a place is put back to its size", () => {
  const s = nodetermOf(STUDIO);
  s.run(["resize", `--nodes=${STUDIO_COOK}`, "--width=1028", "--height=1100"]);
  // A place on the window itself, and one on a frame whose window it shrinks: each put back straight after.
  keep(s.run)(place(STUDIO_BOARD, 1176, 2000));
  assert.equal(s.at(STUDIO_BOARD), "1176,2000 1584×1056");
  keep(s.run)(place(STUDIO_AREA, 0, 3200));
  assert.equal(s.at(STUDIO_COOK), `28,3262 1028×1100 in ${STUDIO_AREA}`);
  assert.deepEqual(s.calls.filter((c) => c.startsWith("resize")).slice(1), [`resize --nodes=${STUDIO_BOARD} --width=1584 --height=1056`, `resize --nodes=${STUDIO_COOK} --width=1028 --height=1100`]);
  // Without it, the place leaves the window at nodeterm's 768 by 432.
  s.run(place(STUDIO_BOARD, 1176, 0));
  assert.equal(s.at(STUDIO_BOARD), "1176,0 768×432");
});

test("CANVAS-3 dash open and tidy give the chef's sizes and row with real nodeterm limits", () => {
  const [results, board] = ["web-mx60res0-00000001", "web-mx60brd0-00000002"];
  // The page opens first; Results must still go on the left.
  const s = nodetermOf(`${STUDIO}\n${board} [web] Board · plugin-studio @ 3600,250 768×432\n${results} [web] Results @ 2800,0 768×432`);
  const { view } = showView(s.run, board, NOWHERE, null, results);
  tidy(s.run, false, STUDIO_MINE);
  const [t, r, b, v, cook] = [STUDIO_CHEF, results, board, view, STUDIO_COOK].map(s.byId);
  assert.deepEqual(
    [[t.w, t.h], [r.w, r.h], [b.w, b.h], [cook.w, cook.h], [r.x, r.y], [b.x, b.y]],
    [[1488, 1600], [1608, 1600], [2088, 1600], [1028, 1100], [v.x + 28, v.y + 62], [v.x + 1660, v.y + 62]],
  );
});

test("CANVAS-3 a re-key keeps the chef's wider board and leaves his terminal and Results where they are", () => {
  const [term, results, fresh] = ["term-mx2uk4ii-00f74332", "web-mx334htl-3949f62f", "web-mx60new0-00000003"];
  const s = nodetermOf(`${LIST}\n${fresh} [web] Board · plate @ 0,0 768×432`);
  const here: Here = { session: term, display: (n) => n.id === fresh };
  const his = [term, results].map(s.at);
  showView(s.run, fresh, here, VIEW, results, { w: 2400, h: 1600 });
  tidy(s.run, false, MINE, here);
  assert.deepEqual([term, results, fresh].map(s.at), [...his, `3268,62 2400×1600 in ${VIEW}`]);
});

test("CANVAS-3 dash open restores undersized Results without moving it or its existing frame", () => {
  const [results, fresh] = ["web-mx334htl-3949f62f", "web-mx60new0-00000003"];
  const handPlaced = LIST
    .replace("Your view @ 1608,0", "Your view @ 2000,120")
    .replace("Results @ 1636,62 1608×1704", "Results @ 2028,182 768×432");
  const s = nodetermOf(`${handPlaced}\n${fresh} [web] Board · plate @ 0,0 768×432`);
  showView(s.run, fresh, NOWHERE, VIEW, results);
  tidy(s.run, false, MINE);
  assert.deepEqual([s.at(results), s.at(fresh)], [
    `2028,182 1608×1600 in ${VIEW}`,
    `3660,182 2088×1600 in ${VIEW}`,
  ]);
});

test("CANVAS-3 tidy never moves Your view or the Executive chef frame even when their nodes are recorded", () => {
  const board = "web-mx60brd0-00000002";
  const s = nodetermOf(`${LIST}\n${board} [web] Board · plate @ 3268,62 2088×1680 in ${VIEW}`);
  const protectedNodes = [CHEF, VIEW, board, "term-mx2uk4ii-00f74332", "web-mx334htl-3949f62f"];
  const before = protectedNodes.map(s.at);
  tidy(s.run, false, new Set([...MINE, ...protectedNodes]));
  assert.deepEqual(protectedNodes.map(s.at), before);
});

test("CANVAS-6 moved cook frames stay 48 px apart after their windows grow", () => {
  const s = nodetermOf(LIST
    .replace("The display @ 0,1896", "The display @ 4000,1896")
    .replace("Docs @ 1152,1896", "Docs @ 5200,1896")
    .replace("28,1958 1028×1100", "4028,1958 768×432")
    .replace("1180,1958 1028×1100", "5228,1958 1028×1100"));
  tidy(s.run, false, MINE);
  assert.deepEqual([s.at(DISPLAY), s.at(DOCS)], ["0,1896 1084×1196", "1132,1896 1084×1196"]);
});

test("CANVAS-6 every cook window is equal, 1028 by 1100, after tidy, one reset to 768 by 432 included", () => {
  const cooks = ["term-mx43qluj-2039793a", "term-mx441ifu-df40a7a4"];
  const s = nodetermOf(LIST.replace("@ 1180,1958 1028×1100", "@ 1180,1958 768×432"));
  tidy(s.run, false, MINE);
  assert.deepEqual(cooks.map((id) => `${s.byId(id).w}×${s.byId(id).h}`), ["1028×1100", "1028×1100"]);
});

test("CANVAS-6 an area frame is named for its work, never a slice code", () => {
  const named = (a: string) => {
    try {
      return areaName(a);
    } catch {
      return null;
    }
  };
  assert.deepEqual(["TW-8080 speed", "KT53 canvas", "Plugin speed"].map(named), [null, null, "Plugin speed"]);
});
