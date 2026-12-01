// The canvas's one layout for what open-cook made, so the chef finds every cook in the same place (card decision
// 17): open-cook's area frames in one row from the left edge of the top frames (x 0 on the chef's canvas), 48 px
// below the lower of the executive chef's frame and the chef's view, each 48 px after the last; inside each its cook
// windows, 1028 by 1100, in a row 24 px apart. One frame to an area: tidy moves the windows of a second frame with
// the same title into the first, and closes every frame of open-cook's left empty, in one call. Moving or arranging
// a frame does not restart the cooks in it (checked on the chef's canvas, 1 December: same processes, their ages
// ran on), so tidy may move them.
//
// Requirement: CANVAS-1 The canvas steps move only what open-cook made
// open-cook and canvas tidy MUST NOT move, resize or arrange a node open-cook did not make: the executive chef's
// frame and window, the chef's view, the chef's notes, another kitchen's nodes, or an area frame holding any of
// those. What open-cook made is in its records (kitchen.ts NODES): each cook's window and the area frame it sits in.
// Each call that changes the canvas SHALL run between two lists of it, and MUST fail loudly, naming every other node
// that moved, before any further call. The chef: "don't move my notes, you are in charge of what you create".
// Scenario: WHEN the canvas holds a sticky note and another kitchen's executive chef THEN tidy leaves both where they are.
// Scenario: WHEN a call moves a node open-cook did not make THEN it fails naming that node, and makes no further call.
// Relied on: CANVAS-1 tidy leaves a sticky note and another kitchen's window where they are
// Relied on: CANVAS-1 a call that moves a node open-cook did not make fails naming it
//
// Requirement: CANVAS-2 One frame to an area, and no empty frame left behind
// open-cook SHALL put a cook in the frame of open-cook's already titled with its area, never a second one. Tidy
// SHALL move the windows of each later frame with an area's title into its first, then close every frame of
// open-cook's that holds nothing, in one close call, and place the areas in one row from the top frames' left edge.
// integrate SHALL close a frame of open-cook's in the same call as the last window in it. A frame of open-cook's is
// one its records name, or one holding only windows they name, so a frame made before frames were recorded counts.
// Scenario: WHEN the canvas holds two "Docs" frames and an empty frame of open-cook's THEN tidy moves the second's window into the first, closes both empties in one call and places what is left from x 0.
// Scenario: WHEN integrate closes the last window in an area's frame THEN the frame is closed in the same call.
// Relied on: CANVAS-2 duplicate area frames are merged, empties closed in one call, and the row starts at x 0
// Relied on: CANVAS-2 a frame closes with its last window, and a frame holding only recorded windows is open-cook's
//
// Requirement: CANVAS-3 The chef's view sits beside the executive chef, the display at its size, the cooks below
// `dash open --canvas` SHALL put the display in the Your view frame, making that frame around it when the canvas
// has none, and SHALL make the Executive chef frame around the chef's terminal (the top-level window titled
// Executive chef) when there is none. It SHALL size the display 2088 by 1104, arrange Your view as a row 24 px
// apart, place it 48 px right of the Executive chef frame at that frame's top, then tidy. Tidy SHALL put the area
// row under the lower of the top frames and, when they are missing, of the chef's window and any display window
// at the top level, and under any Executive chef or Your view frame the row runs into, and MUST NOT move or resize
// any of them.
// Scenario: WHEN the canvas holds only the chef's terminal and an old board, bare THEN dash open makes both frames, the view beside the chef's, the display 2088 by 1104, and leaves the old board.
// Scenario: WHEN tidy runs on a canvas with no top frames THEN the cook row sits under the chef's window and the board, and neither moves.
// Scenario: WHEN Your view sits off to the side of an Executive chef frame the chef widened THEN tidy puts the cooks 48 below the lower of the two, on neither.
// Relied on: CANVAS-3 the display opens in a Your view made beside an Executive chef made around the chef's terminal
// Relied on: CANVAS-3 with no top frames the cook row goes under the chef's window and the board, never on them
// Relied on: CANVAS-3 Your view is made at the Executive chef frame's right edge + 48 when that frame is wider than the default
// Relied on: CANVAS-3 tidy puts the cooks 48 below the lower of the Executive chef and Your view
// Relied on: CANVAS-3 no frame tidy places overlaps Your view or the Executive chef frame
//
// Requirement: CANVAS-4 A place keeps every window's size
// nodeterm's `place` resets a window it moves to 768 by 432. Every place jstack makes SHALL re-apply, straight
// after, the size each window it moved (the node placed, or every window in a frame placed) had before.
// Scenario: WHEN nodeterm shrinks a window on place THEN the window is resized back to its size before the place.
// Relied on: CANVAS-4 a window shrunk by a place is put back to its size
//
// Requirement: CANVAS-5 The top frames are this kitchen's own
// On a canvas other kitchens share, `dash open --canvas` and tidy SHALL take as the Executive chef frame the one
// holding the terminal this session runs in (nodeterm's NODETERM_NODE_ID), and as Your view the one holding this
// kitchen's display, else the one 48 px right of that Executive chef frame at its top. They MUST NOT take another
// kitchen's frame for either, whatever order the canvas lists them in. When the session's terminal is not the chef's,
// nothing says which are this kitchen's: the cooks go under every one, and only a lone one is taken as this kitchen's.
// Scenario: WHEN another kitchen's Executive chef and Your view are listed before this kitchen's THEN the display goes into this kitchen's Your view, beside its Executive chef, the cook row goes under them, and the other kitchen's frames do not move.
// Relied on: CANVAS-5 another kitchen's top frames listed first are never taken for this kitchen's
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mainRoot, NODES } from "./kitchen.ts";

export const SHIM = path.join(os.homedir(), "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
export const WINDOW = { width: 1028, height: 1100 };
export const GAP = { window: 24, area: 48 };
/** The canvas cuts a frame's label at about 20 characters. */
export const AREA_MAX = 20;
/** The top row's frames, found by title: read for where the area row goes, never moved by tidy or open-cook. */
const CHEF = "Executive chef";
const VIEW = "Your view";
/** The display window's size in the chef's view. */
export const DISPLAY = { width: 2088, height: 1104 };
/** The kinds of node a display opens in. */
const PAGES = ["web", "browser"];

/** One row of `nodeterm list --geometry on`: `<id> [<kind>] <title> @ x,y w×h[ in <frame>][ — <state>]`. */
export type Node = { id: string; kind: string; title: string; x: number; y: number; w: number; h: number; parent: string | null };
/** One nodeterm call: its verb and flags. */
export type Call = string[];
/** Something that makes nodeterm calls: the real one, or a stand-in. */
export type Run = (c: Call) => string;

export function parseList(text: string): Node[] {
  const out: Node[] = [];
  for (const line of text.split("\n")) {
    const m = /^(\S+) \[([^\]]+)\] (.*) @ (-?\d+),(-?\d+) (\d+)×(\d+)(?: in (\S+))?(?: — .*)?$/.exec(line);
    if (m) out.push({ id: m[1], kind: m[2], title: m[3], x: +m[4], y: +m[5], w: +m[6], h: +m[7], parent: m[8] ?? null });
  }
  return out;
}

/** Refused unless the area's name fits the frame's label: plain words, no prefix, 20 characters at most. */
export function areaName(area: string): string {
  const a = area.trim();
  if (!a || a.length > AREA_MAX) throw new Error(`the area "${area}" must be 1 to ${AREA_MAX} characters, two or three plain words: the canvas cuts a longer label`);
  if (/^cooks\b/i.test(a) || a.includes("·")) throw new Error(`the area "${area}" takes no prefix: name what its cooks are doing, in two or three words`);
  return a;
}

/** Who is asking, on a canvas other kitchens share: the terminal this session runs in, and which windows are this
 *  kitchen's display. */
export type Here = { session: string | null; display: (n: Node) => boolean };
/** No session on the canvas and no display: a lone top frame is taken as this kitchen's. */
export const NOWHERE: Here = { session: null, display: () => false };

/** The kitchen at `cwd` in this session: the terminal nodeterm names in NODETERM_NODE_ID, and as its display a page
 *  titled with the main checkout's folder name, as the display titles itself (`Board · open-coding-tools`). */
export function hereAt(cwd: string, session = process.env.NODETERM_NODE_ID ?? null): Here {
  const name = path.basename(mainRoot(cwd));
  return { session, display: (n) => PAGES.includes(n.kind) && (n.title === name || n.title.endsWith(` · ${name}`)) };
}

/** This kitchen's top row (CANVAS-5): its Executive chef frame, the chef's terminal when that frame is not made yet,
 *  its Your view frame, each null when the canvas has none of this kitchen's, and `under`, the frames the cooks go
 *  under: these two, or every top frame when nothing says which are this kitchen's. */
export function topOf(nodes: Node[], here: Here): { chef: Node | null; term: Node | null; view: Node | null; under: Node[] } {
  const top = (title: string, group: boolean) => nodes.filter((n) => !n.parent && n.title === title && (n.kind === "group") === group);
  const chefs = top(CHEF, true);
  const s = nodes.find((n) => n.id === here.session && n.kind !== "group") ?? null;
  // The session's own terminal, in its frame or bare at the top level, says which frames are this kitchen's.
  const known = !!s && (chefs.some((g) => g.id === s.parent) || (!s.parent && s.title === CHEF));
  const mine = known ? chefs.filter((g) => g.id === s?.parent) : chefs;
  const chef = mine.length === 1 ? mine[0] : null;
  const terms = top(CHEF, false);
  const term = mine.length ? null : known ? s : terms.length === 1 ? terms[0] : null;
  const views = top(VIEW, true);
  const holds = (v: Node) => nodes.some((n) => n.parent === v.id && here.display(n));
  const beside = (v: Node) => !!chef && v.x === chef.x + chef.w + GAP.area && v.y === chef.y;
  const found = views.find((v) => holds(v) && beside(v)) ?? views.find(holds) ?? views.find(beside);
  const own = found ? [found] : known ? [] : views;
  return { chef, term, view: own.length === 1 ? own[0] : null, under: [...mine, ...own] };
}

/** Where the area row is: 48 px under the lower of this kitchen's top frames, from the left edge of the leftmost (0
 *  with none). The chef's own window and any display window at the top level count too, so a canvas without the
 *  frames still gets its cooks under them, never on them. So does any top frame the row's `width` would run into,
 *  as a Your view whose display goes by another name, off to the side of a frame the chef widened. */
function row(nodes: Node[], here: Here, width = 0) {
  const bare = nodes.filter((n) => !n.parent && n.kind !== "group" && (n.title === CHEF || PAGES.includes(n.kind)));
  const top = [...topOf(nodes, here).under, ...bare];
  const x = top.length ? Math.min(...top.map((n) => n.x)) : 0;
  const across = nodes.filter((n) => !n.parent && n.kind === "group" && (n.title === CHEF || n.title === VIEW) && n.x < x + width && n.x + n.w > x);
  return { x, y: Math.max(0, ...[...top, ...across].map((n) => n.y + n.h + GAP.area)) };
}

/** The first terminal or frame id in a nodeterm reply: `opened 1 terminal(s): term-…`, `grouped 1 node(s) into group-…`. */
export const nodeId = (reply: string) => /\bterm-[a-z0-9]+-[a-f0-9]+\b/.exec(reply)?.[0] ?? null;
export const groupId = (reply: string) => /\bgroup-[a-z0-9]+-[a-f0-9]+\b/.exec(reply)?.[0] ?? null;

/** What open-cook made: the ids its records name, and each top-level frame holding only windows they name. */
export function ours(nodes: Node[], recorded: ReadonlySet<string>): Set<string> {
  const ids = new Set(recorded);
  for (const g of nodes.filter((n) => n.kind === "group" && !n.parent)) {
    const held = nodes.filter((n) => n.parent === g.id);
    if (held.length && held.every((n) => recorded.has(n.id))) ids.add(g.id);
  }
  return ids;
}

/** open-cook's top-level frame titled `area`, the leftmost when there are two; null when it has none. */
export function areaFrame(nodes: Node[], area: string, mine: ReadonlySet<string>): string | null {
  return nodes.filter((n) => n.kind === "group" && !n.parent && n.title === area && mine.has(n.id)).sort((a, b) => a.x - b.x || a.y - b.y)[0]?.id ?? null;
}

/** Each of open-cook's frames whose last nodes are `closing`, so it is closed with them, not left empty. */
export function emptiedBy(nodes: Node[], closing: readonly string[], mine: ReadonlySet<string>): string[] {
  const gone = new Set(closing);
  const frames = new Set(nodes.filter((n) => gone.has(n.id) && n.parent).map((n) => n.parent!));
  return [...frames].filter((f) => mine.has(f) && !gone.has(f) && nodes.every((n) => n.parent !== f || gone.has(n.id)));
}

/** First pass: one frame to an area. The windows of each later frame of open-cook's with an area's title move into
 *  its first, then every frame of open-cook's left empty closes, all in one call (the chef confirms a close once). */
export function mergeCalls(nodes: Node[], mine: ReadonlySet<string>): Call[] {
  const calls: Call[] = [];
  const empty: string[] = [];
  const held = (g: Node) => nodes.filter((n) => n.parent === g.id);
  const frames = nodes.filter((g) => g.kind === "group" && !g.parent && mine.has(g.id) && held(g).every((n) => mine.has(n.id)));
  for (const title of new Set(frames.map((g) => g.title))) {
    const same = frames.filter((g) => g.title === title).sort((a, b) => a.x - b.x || a.y - b.y);
    const keep = same.find((g) => held(g).length) ?? same[0];
    for (const g of same) {
      if (g === keep) continue;
      if (held(g).length) calls.push(["move", `--nodes=${held(g).map((n) => n.id).join(",")}`, `--group=${keep.id}`]);
      empty.push(g.id);
    }
    if (!held(keep).length) empty.push(keep.id);
  }
  if (empty.length) calls.push(["close", `--node=${empty.join(",")}`]);
  return calls;
}

/** open-cook's area frames that hold its windows and nothing else, left to right: the row keeps its order, and a
 *  frame that drifted keeps its place in it. An empty frame is skipped, as nodeterm refuses to arrange it ("this
 *  group is empty"); so is one holding a node open-cook did not make, as moving it would move that node too. */
export function areas(nodes: Node[], mine: ReadonlySet<string>): Node[] {
  return nodes
    .filter((g) => g.kind === "group" && !g.parent && mine.has(g.id))
    .filter((g) => {
      const held = nodes.filter((n) => n.parent === g.id);
      return held.length > 0 && held.every((n) => mine.has(n.id));
    })
    .sort((a, b) => a.x - b.x || a.y - b.y);
}

/** Where a new area's frame goes: in the row, 48 px after the rightmost thing in or below it, so it covers nothing. */
export function nextSlot(nodes: Node[], frame: string, here: Here = NOWHERE): Call {
  const { x, y } = row(nodes, here);
  const there = nodes.filter((n) => !n.parent && n.id !== frame && n.y + n.h > y);
  const at = there.length ? Math.max(...there.map((n) => n.x + n.w)) + GAP.area : x;
  return ["place", `--nodes=${frame}`, `--x=${at}`, `--y=${y}`];
}

/** First pass: each of open-cook's areas has its windows sized 1028 by 1100, then laid out in a row 24 px apart. */
export function windowCalls(nodes: Node[], mine: ReadonlySet<string>): Call[] {
  const calls: Call[] = [];
  for (const a of areas(nodes, mine)) {
    const wrong = nodes.filter((n) => n.parent === a.id && n.kind !== "group" && (n.w !== WINDOW.width || n.h !== WINDOW.height));
    if (wrong.length) calls.push(["resize", `--nodes=${wrong.map((n) => n.id).join(",")}`, `--width=${WINDOW.width}`, `--height=${WINDOW.height}`]);
    calls.push(["arrange", `--group=${a.id}`, "--layout=row", `--gap=${GAP.window}`]);
  }
  return calls;
}

/** Second pass, once the frames have their new sizes: open-cook's area frames in the row, from its left edge, each
 *  48 px after the last. A frame already in its place is not moved. */
export function placeCalls(nodes: Node[], mine: ReadonlySet<string>, here: Here = NOWHERE): Call[] {
  const frames = areas(nodes, mine);
  const width = frames.reduce((w, a) => w + a.w + GAP.area, -GAP.area);
  const { x: left, y } = row(nodes, here, width);
  let x = left;
  const calls: Call[] = [];
  for (const a of frames) {
    if (a.x !== x || a.y !== y) calls.push(["place", `--nodes=${a.id}`, `--x=${x}`, `--y=${y}`]);
    x += a.w + GAP.area;
  }
  return calls;
}

/** Each node outside `mine` that a call moved, resized, put in another frame or closed, with where it was and is. */
export function movedOthers(before: Node[], after: Node[], mine: ReadonlySet<string>): string[] {
  const now = new Map(after.map((n) => [n.id, n]));
  const at = (n: Node) => `${n.x},${n.y} ${n.w}×${n.h}${n.parent ? ` in ${n.parent}` : ""}`;
  return before
    .filter((b) => !mine.has(b.id))
    .flatMap((b) => {
      const a = now.get(b.id);
      const name = `${b.id} ${JSON.stringify(b.title)}`;
      if (!a) return [`${name} is gone (was at ${at(b)})`];
      return at(a) === at(b) ? [] : [`${name} from ${at(b)} to ${at(a)}`];
    });
}

/** `no-canvas`: no nodeterm here at all. `canvas-call`: nodeterm answered a call with a failure. `moved-other`: a
 *  call moved a node open-cook did not make. */
export class NodetermError extends Error {
  code: "no-canvas" | "canvas-call" | "moved-other";
  constructor(code: "no-canvas" | "canvas-call" | "moved-other", message: string) {
    super(message);
    this.code = code;
  }
}

/** One nodeterm call through the shim; throws a NodetermError with its words when it fails. */
export function nodeterm(args: Call): string {
  if (!fs.existsSync(SHIM)) throw new NodetermError("no-canvas", `no nodeterm CLI at ${SHIM}: run this in a nodeterm agent node`);
  const r = spawnSync("sh", [SHIM, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new NodetermError("canvas-call", `nodeterm ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}

export const list = (run: Run) => parseList(run(["list", "--geometry=on"]));

/** `run` for calls that change the canvas: each runs between two lists, and throws naming every node outside `mine`
 *  that moved. `mine` is read after the call, so a node added to it as it is made counts. */
export function guard(run: Run, mine: ReadonlySet<string>): Run {
  return (c) => {
    const before = list(run);
    const reply = run(c);
    const moved = movedOthers(before, list(run), mine);
    if (moved.length)
      throw new NodetermError(
        "moved-other",
        `nodeterm ${c.join(" ")} moved what open-cook did not make:\n  ${moved.join("\n  ")}\nIt answered: ${reply.trim()}\nNo canvas call was made after it: put each back where it was.`,
      );
    return reply;
  };
}

/** The nodes open-cook made, from its records in `dir`: each cook's window and the area frame it sits in. */
export function recorded(dir: string): Set<string> {
  const ids = new Set<string>();
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.endsWith(".json")) continue;
    const r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    // `earlier`: what an earlier open-cook of the same slice made, kept when its record was written over.
    for (const id of [r.node, r.frame, ...(Array.isArray(r.earlier) ? r.earlier : [])]) if (typeof id === "string") ids.add(id);
  }
  return ids;
}

/** A slice's record as open-cook writes it, keeping in `earlier` the ids an earlier record of the slice named. */
export function record(slice: string, node: string, title: string, frame: string | null, before: { node?: unknown; frame?: unknown; earlier?: unknown } | null) {
  const old = before ? [before.node, before.frame, ...(Array.isArray(before.earlier) ? before.earlier : [])] : [];
  const earlier = [...new Set(old.filter((id): id is string => typeof id === "string" && id !== node && id !== frame))];
  return { slice, node, title, frame, ...(earlier.length && { earlier }) };
}

/** Snaps what open-cook made to the layout, `recordedIds` being what its records name (by default, its records in
 *  this kitchen), under `here`'s top frames. Returns the calls made; with `dryRun`, the calls the canvas as it is now
 *  would take, and nothing is moved. */
export function tidy(run: Run = nodeterm, dryRun = false, recordedIds: ReadonlySet<string> = recorded(path.join(mainRoot(process.cwd()), NODES)), here: Here = hereAt(process.cwd())): Call[] {
  const now = list(run);
  const mine = ours(now, recordedIds);
  const merge = mergeCalls(now, mine);
  if (dryRun) return [...merge, ...windowCalls(now, mine), ...placeCalls(now, mine, here)];
  const go = guard(keep(run), mine);
  for (const c of merge) go(c);
  const first = windowCalls(merge.length ? list(run) : now, mine);
  for (const c of first) go(c);
  const second = placeCalls(list(run), mine, here);
  for (const c of second) go(c);
  return [...merge, ...first, ...second];
}

/** `run` whose every place puts back, straight after, the size of each window it moved: the node placed, or every
 *  window in a frame placed (CANVAS-4). Every other call passes straight through. */
export function keep(run: Run): Run {
  return (c) => {
    if (c[0] !== "place") return run(c);
    const placed = new Set((c.find((a) => a.startsWith("--nodes="))?.slice(8) ?? "").split(","));
    const before = list(run);
    const byId = new Map(before.map((n) => [n.id, n]));
    const moved = (n: Node | undefined): boolean => !!n && (placed.has(n.id) || moved(byId.get(n.parent ?? "")));
    const reply = run(c);
    const now = new Map(list(run).map((n) => [n.id, n]));
    for (const b of before) {
      const a = now.get(b.id);
      if (b.kind !== "group" && a && (a.w !== b.w || a.h !== b.h) && moved(b)) run(["resize", `--nodes=${b.id}`, `--width=${b.w}`, `--height=${b.h}`]);
    }
    return reply;
  };
}

/** Puts the display window `display` in the chef's view (CANVAS-3): in this kitchen's Your view frame (CANVAS-5), or
 *  `view` when the caller found it before closing what it held, made around the display when there is none, sized
 *  2088 by 1104, the frame arranged as a row and placed 48 px right of this kitchen's Executive chef frame at its top,
 *  that frame made around the chef's terminal when there is none. Returns the view's frame and the titles of the
 *  frames it made. */
export function showView(run: Run, display: string, here: Here = NOWHERE, view: string | null = null): { view: string; made: string[] } {
  const go = keep(run);
  const nodes = list(go);
  const top = topOf(nodes, here);
  const made: string[] = [];
  const wrap = (id: string, title: string) => {
    const g = groupId(go(["group", `--nodes=${id}`, `--label=${title}`]));
    if (!g) throw new NodetermError("canvas-call", `nodeterm group --nodes=${id} --label=${title} made no frame`);
    made.push(title);
    return g;
  };
  const chef = top.chef?.id ?? (top.term ? wrap(top.term.id, CHEF) : null);
  // A window opens beside its opener, which may be inside a frame: out of it first, as nodeterm groups only loose nodes.
  const parent = nodes.find((n) => n.id === display)?.parent ?? null;
  view = (view && nodes.some((n) => n.id === view) ? view : null) ?? top.view?.id ?? null;
  if (view && parent !== view) go(["move", `--nodes=${display}`, `--group=${view}`]);
  if (!view) {
    if (parent) go(["move", `--nodes=${display}`, "--group=top"]);
    view = wrap(display, VIEW);
  }
  go(["resize", `--nodes=${display}`, `--width=${DISPLAY.width}`, `--height=${DISPLAY.height}`]);
  go(["arrange", `--group=${view}`, "--layout=row", `--gap=${GAP.window}`]);
  const now = list(go);
  const [c, v] = [chef, view].map((id) => now.find((n) => n.id === id));
  if (c && v && (v.x !== c.x + c.w + GAP.area || v.y !== c.y)) go(["place", `--nodes=${view}`, `--x=${c.x + c.w + GAP.area}`, `--y=${c.y}`]);
  return { view, made };
}
