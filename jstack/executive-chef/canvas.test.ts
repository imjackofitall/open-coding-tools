// What would put a cook where the chef can't find it: a window the wrong size, a new area's frame left beside the
// executive chef instead of at the end of the area row, a frame that grew overlapping the next, the chef's own view
// or the executive chef moved, or a label the canvas cuts. Pure parts only, read from a real `list --geometry on`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { areaName, areas, nextSlot, parseList, placeCalls, windowCalls } from "./canvas.ts";

// The chef's canvas on 1 December, already in the layout.
const LIST = `group-mx39i0ew-004fcbf0 [group] Executive chef @ 3216,0 1104×1200
group-mx40v08o-e2441b7b [group] Docs @ 5448,1248 1104×1200
group-mx3zd8la-a5cf44e4 [group] Gates and stations @ 1152,1248 4248×1200
group-mx3yx428-b37d2b35 [group] The display @ 0,1248 1104×1200
group-mx39eqsy-bd0830dc [group] Your view @ 0,0 3192×1200
term-mx2uk4ii-00f74332 [terminal] Executive chef @ 3264,62 1028×1100 in group-mx39i0ew-004fcbf0 — WORKING
web-mx334htl-3949f62f [web] Results @ 2132,62 1028×1100 in group-mx39eqsy-bd0830dc
browser-mx3zaf72-4f342605 [browser] Trail · open-coding-tools @ 24,72 2088×1104 in group-mx39eqsy-bd0830dc
term-mx413304-02222012 [terminal] Sharpening: card and question rules for every kitchen @ 1180,1310 1028×1100 in group-mx3zd8la-a5cf44e4 — WORKING
term-mx41595h-b40ca2e8 [terminal] Fixing: phone pushes only what the chef needs @ 2232,1310 1028×1100 in group-mx3zd8la-a5cf44e4 — WORKING
term-mx417s4d-f83b5095 [terminal] Fixing: what the board's check found @ 28,1310 1028×1100 in group-mx3yx428-b37d2b35 — WORKING
term-mx417ufv-8eb19553 [terminal] Editing: what the jstack docs need to read clearly @ 5476,1310 1028×1100 in group-mx40v08o-e2441b7b — WORKING`;

test("reads each node's place, size, frame and title from nodeterm's list", () => {
  const nodes = parseList(`${LIST}\nnot a row`);
  assert.equal(nodes.length, 12);
  assert.deepEqual(nodes.find((n) => n.id === "term-mx413304-02222012"), {
    id: "term-mx413304-02222012",
    kind: "terminal",
    title: "Sharpening: card and question rules for every kitchen",
    x: 1180,
    y: 1310,
    w: 1028,
    h: 1100,
    parent: "group-mx3zd8la-a5cf44e4",
  });
  assert.equal(nodes.find((n) => n.id === "group-mx39eqsy-bd0830dc")?.parent, null);
});

test("a canvas already in the layout moves nothing; the chef's view and the executive chef are never touched", () => {
  const nodes = parseList(LIST);
  assert.deepEqual(areas(nodes).map((a) => a.title), ["The display", "Gates and stations", "Docs"]);
  assert.deepEqual(placeCalls(nodes), []);
  const calls = windowCalls(nodes);
  assert.ok(calls.every((c) => c[0] === "arrange"));
  assert.ok(!calls.flat().some((a) => /mx39i0ew|mx39eqsy/.test(a)));
});

test("a new area goes at the end of the row, 48 px on, its window sized 1028 by 1100", () => {
  const made = `${LIST}
group-new1-00000001 [group] Board cards @ 3300,40 900×700
term-new1-00000002 [terminal] Building: propose @ 3320,80 800×600 in group-new1-00000001 — WORKING`;
  const nodes = parseList(made);
  assert.deepEqual(nextSlot(nodes, "group-new1-00000001"), ["place", "--nodes=group-new1-00000001", "--x=6600", "--y=1248"]);
  assert.deepEqual(windowCalls(nodes).filter((c) => c[0] === "resize"), [["resize", "--nodes=term-new1-00000002", "--width=1028", "--height=1100"]]);
  assert.ok(windowCalls(nodes).some((c) => c.join(" ") === "arrange --group=group-new1-00000001 --layout=row --gap=24"));
  // Once placed there, the row is in order and nothing else moves.
  const placed = parseList(made.replace("Board cards @ 3300,40 900×700", "Board cards @ 6600,1248 900×700"));
  assert.deepEqual(areas(placed).map((a) => a.title), ["The display", "Gates and stations", "Docs", "Board cards"]);
  assert.deepEqual(placeCalls(placed), []);
});

test("a frame that drifted out of the row goes back to its place in it, not to the end", () => {
  const nodes = parseList(`${LIST.replace("Docs @ 5448,1248", "Docs @ 5448,1224")}\ngroup-mx41iup7-9da6e206 [group] Tasting @ 6600,1248 1104×1200`);
  assert.deepEqual(placeCalls(nodes), [["place", "--nodes=group-mx40v08o-e2441b7b", "--x=5448", "--y=1248"]]);
});

test("a frame that grows pushes the frames after it along, keeping the 48 px gap", () => {
  const nodes = parseList(LIST.replace("Gates and stations @ 1152,1248 4248×1200", "Gates and stations @ 1152,1248 5300×1200"));
  assert.deepEqual(placeCalls(nodes), [["place", "--nodes=group-mx40v08o-e2441b7b", "--x=6500", "--y=1248"]]);
});

test("an area's name fits the frame's label: 20 characters at most, no prefix", () => {
  assert.equal(areaName(" Gates and stations "), "Gates and stations");
  assert.throws(() => areaName("Card and question rules"), /20 characters/);
  assert.throws(() => areaName("Cooks · board"), /no prefix/);
  assert.throws(() => areaName(""), /20 characters/);
});
