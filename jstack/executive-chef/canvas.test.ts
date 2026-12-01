// What would put a cook where the chef can't find it: a window the wrong size, a new area's frame left beside the
// executive chef instead of at the end of the area row, a frame that grew overlapping the next, a bigger executive
// chef window overlapping the row, the executive chef's or the chef's view's windows resized, or a label the canvas
// cuts. Pure parts read from a real `list --geometry on`, and the CLI against a stand-in nodeterm that answers as
// the real one does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { areaName, areas, nextSlot, parseList, placeCalls, windowCalls } from "./canvas.ts";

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

test("a canvas already in the layout moves nothing; no window in the top row is resized, the chef's view not arranged", () => {
  const nodes = parseList(LIST);
  assert.deepEqual(areas(nodes).map((a) => a.title), ["The display", "Docs"]);
  assert.deepEqual(placeCalls(nodes), []);
  // The executive chef's frame is fitted around its window, never the window resized.
  assert.deepEqual(
    windowCalls(nodes).map((c) => c.join(" ")),
    [CHEF, DISPLAY, DOCS].map((g) => `arrange --group=${g} --layout=row --gap=24`),
  );
});

test("a bigger executive chef goes top left, the chef's view to its right, and the row below the taller of the two", () => {
  // The old layout: the chef's view top left, the executive chef beside it, the row at a fixed 1248 under both.
  const old = LIST.replace("Executive chef @ 0,0", "Executive chef @ 1728,0")
    .replace("Your view @ 1608,0", "Your view @ 0,0")
    .replace("Docs @ 1152,1896", "Docs @ 1152,1248")
    .replace("The display @ 0,1896", "The display @ 0,1248");
  assert.deepEqual(placeCalls(parseList(old)), [place(CHEF, 0, 0), place(VIEW, 1608, 0), place(DISPLAY, 0, 1896), place(DOCS, 1152, 1896)]);
  // A taller view sets the row.
  const tall = LIST.replace("Your view @ 1608,0 1680×1800", "Your view @ 1608,0 1680×2400");
  assert.deepEqual(placeCalls(parseList(tall)), [place(DISPLAY, 0, 2448), place(DOCS, 1152, 2448)]);
  // An executive chef the chef made wider moves the view along, tops aligned.
  const wide = LIST.replace("Executive chef @ 0,0 1560×1848", "Executive chef @ 0,0 2000×1848");
  assert.deepEqual(placeCalls(parseList(wide)), [place(VIEW, 2048, 0)]);
});

test("a new area goes at the end of the row, 48 px on, its window sized 1028 by 1100", () => {
  const made = `${LIST}
group-new1-00000001 [group] Board cards @ 3300,40 900×700
term-new1-00000002 [terminal] Building: propose @ 3320,80 800×600 in group-new1-00000001 — WORKING`;
  const nodes = parseList(made);
  assert.deepEqual(nextSlot(nodes, "group-new1-00000001"), place("group-new1-00000001", 3336, 1896));
  assert.deepEqual(windowCalls(nodes).filter((c) => c[0] === "resize"), [["resize", "--nodes=term-new1-00000002", "--width=1028", "--height=1100"]]);
  assert.ok(windowCalls(nodes).some((c) => c.join(" ") === "arrange --group=group-new1-00000001 --layout=row --gap=24"));
  // Once placed there, the row is in order and nothing else moves.
  const placed = parseList(made.replace("Board cards @ 3300,40 900×700", "Board cards @ 3336,1896 900×700"));
  assert.deepEqual(areas(placed).map((a) => a.title), ["The display", "Docs", "Board cards"]);
  assert.deepEqual(placeCalls(placed), []);
});

test("a frame that drifted out of the row goes back to its place in it, not to the end", () => {
  const nodes = parseList(LIST.replace("Docs @ 1152,1896", "Docs @ 1152,1872"));
  assert.deepEqual(placeCalls(nodes), [place(DOCS, 1152, 1896)]);
});

test("a frame that grows pushes the frames after it along, keeping the 48 px gap", () => {
  const nodes = parseList(LIST.replace("The display @ 0,1896 1104×1200", "The display @ 0,1896 1500×1200"));
  assert.deepEqual(placeCalls(nodes), [place(DOCS, 1548, 1896)]);
});

test("an area's name fits the frame's label: 20 characters at most, no prefix", () => {
  assert.equal(areaName(" Gates and stations "), "Gates and stations");
  assert.throws(() => areaName("Card and question rules"), /20 characters/);
  assert.throws(() => areaName("Cooks · board"), /no prefix/);
  assert.throws(() => areaName(""), /20 characters/);
});

// A stand-in nodeterm that records every call and answers `list` from a canvas file. It refuses to arrange an empty
// group, as nodeterm does, and refuses every place once `refuse-place` exists.
const EMPTY = "group-empty-00000001";
const STAND_IN = `echo "$*" >>"$HOME/calls"
case "$1" in
  list) cat "$HOME/list" ;;
  arrange) [ "$2" = "--group=${EMPTY}" ] && { echo "arrange: this group is empty" >&2; exit 1; } ;;
  place) [ -f "$HOME/refuse-place" ] && { echo "place: no such node" >&2; exit 1; } ;;
esac
exit 0
`;
function tidyWith(list: string, refusePlace = false) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-"));
  try {
    const shim = path.join(home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, STAND_IN);
    fs.writeFileSync(path.join(home, "list"), `${list}\n`);
    if (refusePlace) fs.writeFileSync(path.join(home, "refuse-place"), "");
    const jstack = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));
    const r = spawnSync(process.execPath, [jstack, "canvas", "tidy", "--json"], { encoding: "utf8", env: { ...process.env, HOME: home } });
    return { code: r.status, env: JSON.parse(r.stdout), calls: fs.readFileSync(path.join(home, "calls"), "utf8").trim().split("\n") };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("tidy on the canvas as it is now fits the executive chef's frame, arranges each area, and moves no frame", () => {
  const r = tidyWith(LIST);
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual(r.calls, [
    "list --geometry=on",
    ...[CHEF, DISPLAY, DOCS].map((g) => `arrange --group=${g} --layout=row --gap=24`),
    "list --geometry=on",
  ]);
});

test("an empty area frame is skipped: never arranged, never placed, never closed", () => {
  const r = tidyWith(`${LIST}\n${EMPTY} [group] Tasting @ 7000,1300 600×400`);
  assert.equal(r.code, 0, JSON.stringify(r.env));
  assert.deepEqual(r.calls.filter((c) => c.includes(EMPTY)), []);
  assert.ok(!r.calls.some((c) => /^(close|remove|delete)/.test(c)));
});

test("a refused canvas call is reported as nodeterm's refusal, not as a missing agent node", () => {
  const r = tidyWith(LIST.replace("Executive chef @ 0,0", "Executive chef @ 1728,0"), true);
  assert.equal(r.code, 2);
  const [e] = r.env.errors;
  assert.equal(e.code, "canvas-call");
  assert.equal(e.message, `nodeterm place --nodes=${CHEF} --x=0 --y=0 failed: place: no such node`);
  assert.doesNotMatch(e.fix, /agent node/);
});
