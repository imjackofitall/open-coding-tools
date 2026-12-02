// The canvas's one layout for what open-cook made, so the chef finds every cook in the same place (card decision
// 17): its area frames in one row from the top frames' left edge, 48 px below them, each 48 px after the last; in
// each, its cook windows, 1028 by 1100, in a row 24 px apart. Moving a frame does not restart its cooks (checked on
// the chef's canvas, 1 December), so tidy may move them.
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
// Requirement: CANVAS-3 The chef's view sits beside the executive chef, at the chef's own sizes, the cooks below
// `dash open --canvas` SHALL put Results, then the display, in the Your view frame, making that frame around them
// when the canvas has none, and SHALL make the Executive chef frame around the chef's terminal (the top-level window
// titled Executive chef) when there is none. New sizes are 1488 by 1600 for the chef's terminal, 1608 by 1600 for
// Results and 2088 by 1600 for the display. An oversized display the CLI cannot reproduce MUST be left in place.
// It SHALL lay out Results then the display in a row 24 px apart, place a new Your view 48 px right of the
// Executive chef frame at its top, then tidy. If that place does not land, it MUST fail naming where Your view is.
// Tidy SHALL put the area row under the lower of the top frames and, when they are
// missing, of the chef's window and any display window at the top level, and under any Executive chef or Your view
// frame the row runs into, and MUST NOT move or resize any of them.
// Scenario: WHEN the canvas holds only the chef's terminal and an old board, bare THEN dash open makes both frames, the view beside the chef's, the display 2088 by 1600, and leaves the old board.
// Scenario: WHEN tidy finds a board the chef made 2088 by 1680 THEN it leaves the board, Results and both frames untouched.
// Scenario: WHEN tidy runs on a canvas with no top frames THEN the cook row sits under the chef's window and the board, and neither moves.
// Scenario: WHEN Your view sits off to the side of an Executive chef frame the chef widened THEN tidy puts the cooks 48 below the lower of the two, on neither.
// Scenario: WHEN nodeterm answers the place of Your view but leaves it where it was THEN dash open fails naming where it is.
// Relied on: CANVAS-3 the display opens in a Your view made beside an Executive chef made around the chef's terminal
// Relied on: CANVAS-3 dash open and tidy give the chef's sizes and row with real nodeterm limits
// Relied on: CANVAS-3 tidy never moves Your view or the Executive chef frame even when their nodes are recorded
// Relied on: CANVAS-3 with no top frames the cook row goes under the chef's window and the board, never on them
// Relied on: CANVAS-3 Your view is made at the Executive chef frame's right edge + 48 when that frame is wider than the default
// Relied on: CANVAS-3 tidy puts the cooks 48 below the lower of the Executive chef and Your view
// Relied on: CANVAS-3 no frame tidy places overlaps Your view or the Executive chef frame
// Relied on: CANVAS-3 with no Your view, dash open makes it at the Executive chef frame's right edge + 48, at its top
// Relied on: CANVAS-3 with no Your view, tidy after dash open puts the cooks 48 below the lower of the Executive chef and Your view
// Relied on: CANVAS-3 a Your view nodeterm leaves off the Executive chef's side fails naming where it is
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
//
// Requirement: CANVAS-6 Every cook window the same size, in a frame named for its work
// Tidy SHALL size every cook window in open-cook's frames 1028 by 1100, all the same, and put back one a place reset
// to 768 by 432. An area frame SHALL be named for its work in plain words: areaName MUST refuse a slice code.
// Scenario: WHEN a place left one cook's window at 768 by 432 THEN tidy makes it 1028 by 1100, as the others are.
// Scenario: WHEN open-cook is given the area "TW-8080 speed" THEN it refuses it, asking for plain words.
// Relied on: CANVAS-6 every cook window is equal, 1028 by 1100, after tidy, one reset to 768 by 432 included
// Relied on: CANVAS-6 an area frame is named for its work, never a slice code
//
// Requirement: CANVAS-7 Explicit tidy takes finished cooks off the canvas
// canvas tidy SHALL close a recorded terminal only when that exact run passed and its cook is gone.
// Batched closes leave other kitchens, active cooks and any frame with unrelated nodes alone.
// Relied on: CANVAS-7 tidy closes only the current finished cook and its empty frame
// Relied on: CANVAS-7 dry-run and denial do not close finished windows
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cookOf, EVENTS, mainRoot, NODES, processes } from "./kitchen.ts";

export const SHIM = path.join(os.homedir(), "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
export const WINDOW = { width: 1028, height: 1100 };
export const GAP = { window: 24, area: 48 };
/** The canvas cuts a frame's label at about 20 characters. */
export const AREA_MAX = 20;
/** The top row's frames, found by title; tidy never moves them (CANVAS-1). */
const CHEF = "Executive chef";
const VIEW = "Your view";
export const RESIZE_LIMIT = { width: 2400, height: 1600 };
const TERMINAL = { width: 1488, height: RESIZE_LIMIT.height };
const RESULTS = { width: 1608, height: RESIZE_LIMIT.height };
const DISPLAY = { width: 2088, height: RESIZE_LIMIT.height };
type Size = typeof DISPLAY;
/** The kinds of node a display opens in. */
const PAGES = ["web", "browser"];

/** One row of `nodeterm list --geometry on`: `<id> [<kind>] <title> @ x,y w×h[ in <frame>][ — <state>]`. */
export type Node = { id: string; kind: string; title: string; x: number; y: number; w: number; h: number; parent: string | null };
export type Call = string[];
export type Run = (c: Call) => string;

export function parseList(text: string): Node[] {
  const out: Node[] = [];
  for (const line of text.split("\n")) {
    const m = /^(\S+) \[([^\]]+)\] (.*) @ (-?\d+),(-?\d+) (\d+)×(\d+)(?: in (\S+))?(?: — .*)?$/.exec(line);
    if (m) out.push({ id: m[1], kind: m[2], title: m[3], x: +m[4], y: +m[5], w: +m[6], h: +m[7], parent: m[8] ?? null });
  }
  return out;
}

export function areaName(area: string): string {
  const a = area.trim();
  if (!a || a.length > AREA_MAX) throw new Error(`the area "${area}" must be 1 to ${AREA_MAX} characters, two or three plain words: the canvas cuts a longer label`);
  if (/^cooks\b/i.test(a) || a.includes("·")) throw new Error(`the area "${area}" takes no prefix: name what its cooks are doing, in two or three words`);
  if (/\b[A-Z]{2,}-?\d+\b/.test(a)) throw new Error(`the area "${area}" names a slice code: name what its cooks are doing, in two or three plain words`);
  return a;
}

/** This kitchen on a shared canvas: its session's terminal, and which windows are its display. */
export type Here = { session: string | null; display: (n: Node) => boolean };
/** No session on the canvas and no display: a lone top frame is taken as this kitchen's. */
export const NOWHERE: Here = { session: null, display: () => false };

/** The kitchen at `cwd`: the terminal in NODETERM_NODE_ID, and as its display a page titled with the main checkout's
 *  folder name, as the display titles itself (`Board · open-coding-tools`). */
export function hereAt(cwd: string, session = process.env.NODETERM_NODE_ID ?? null): Here {
  const name = path.basename(mainRoot(cwd));
  return { session, display: (n) => PAGES.includes(n.kind) && (n.title === name || n.title.endsWith(` · ${name}`)) };
}

/** This kitchen's top row (CANVAS-5), each null when the canvas has none: its frames, the chef's terminal while no
 *  frame holds it, and `under`, what the cooks go under: these, or every top frame when none is known as its own. */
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

/** The area row: 48 px under the lower of this kitchen's top frames, the chef's window and any top-level display,
 *  from the leftmost (0 with none), and under any top frame a row `width` wide would run into (CANVAS-3). */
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

/** What open-cook made: its recorded ids, and each top-level frame holding only recorded windows. */
export function ours(nodes: Node[], recorded: ReadonlySet<string>): Set<string> {
  const ids = new Set(recorded);
  for (const g of nodes.filter((n) => n.kind === "group" && !n.parent)) {
    const held = nodes.filter((n) => n.parent === g.id);
    if (held.length && held.every((n) => recorded.has(n.id))) ids.add(g.id);
  }
  return ids;
}

/** open-cook's top-level frame titled `area`, the leftmost of two, or null. */
export function areaFrame(nodes: Node[], area: string, mine: ReadonlySet<string>): string | null {
  return nodes.filter((n) => n.kind === "group" && !n.parent && n.title === area && mine.has(n.id)).sort((a, b) => a.x - b.x || a.y - b.y)[0]?.id ?? null;
}

/** Each of open-cook's frames whose last nodes are `closing`, so it is closed with them, not left empty. */
export function emptiedBy(nodes: Node[], closing: readonly string[], mine: ReadonlySet<string>): string[] {
  const gone = new Set(closing);
  const frames = new Set(nodes.filter((n) => gone.has(n.id) && n.parent).map((n) => n.parent!));
  return [...frames].filter((f) => mine.has(f) && !gone.has(f) && nodes.every((n) => n.parent !== f || gone.has(n.id)));
}

/** First pass (CANVAS-2), closing every empty frame in one call, as the chef confirms a close once. */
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

/** open-cook's area frames, left to right, but an empty one, which nodeterm refuses to arrange ("this group is
 *  empty"), and one holding a node open-cook did not make, which moving it would move too. */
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

/** Each area's cook sizes and row. After placement, only a row with sizes to restore needs arranging again. */
export function windowCalls(nodes: Node[], mine: ReadonlySet<string>, arrangeAll = true): Call[] {
  const calls: Call[] = [];
  for (const a of areas(nodes, mine)) {
    const wrong = nodes.filter((n) => n.parent === a.id && n.kind !== "group" && (n.w !== WINDOW.width || n.h !== WINDOW.height));
    if (wrong.length) calls.push(["resize", `--nodes=${wrong.map((n) => n.id).join(",")}`, `--width=${WINDOW.width}`, `--height=${WINDOW.height}`]);
    if (arrangeAll || wrong.length) calls.push(["arrange", `--group=${a.id}`, "--layout=row", `--gap=${GAP.window}`]);
  }
  return calls;
}

/** Places the arranged frames using their widths after the cook sizes are restored. */
export function placeCalls(nodes: Node[], mine: ReadonlySet<string>, here: Here = NOWHERE): Call[] {
  const frames = areas(nodes, mine);
  const widths = frames.map((a) =>
    nodes.reduce((w, n) => n.parent === a.id && n.kind !== "group" ? w + WINDOW.width - n.w : w, a.w));
  const width = widths.reduce((sum, w) => sum + w + GAP.area, -GAP.area);
  const { x: left, y } = row(nodes, here, width);
  let x = left;
  const calls: Call[] = [];
  for (const [i, a] of frames.entries()) {
    if (a.x !== x || a.y !== y) calls.push(["place", `--nodes=${a.id}`, `--x=${x}`, `--y=${y}`]);
    x += widths[i] + GAP.area;
  }
  return calls;
}

/** Each node outside `mine` that moved, resized, changed frame or closed, with where it was and is. */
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

export class NodetermError extends Error {
  code: "no-canvas" | "canvas-call" | "moved-other";
  constructor(code: "no-canvas" | "canvas-call" | "moved-other", message: string) {
    super(message);
    this.code = code;
  }
}

export function nodeterm(args: Call): string {
  if (!fs.existsSync(SHIM)) throw new NodetermError("no-canvas", `no nodeterm CLI at ${SHIM}: run this in a nodeterm agent node`);
  const r = spawnSync("sh", [SHIM, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new NodetermError("canvas-call", `nodeterm ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}

export const list = (run: Run) => parseList(run(["list", "--geometry=on"]));

/** `run` with CANVAS-1's guard. `mine` is read after the call, so a node added to it as it is made counts. */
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

/** The ids open-cook's records in `dir` name. */
export function recorded(dir: string): Set<string> {
  const ids = new Set<string>();
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.endsWith(".json")) continue;
    const r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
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

/** A pass from an older terminal on the same slice cannot retire a newer run. */
export function finishedCookNodes(root: string): Set<string> {
  const dir = path.join(root, NODES);
  const ready = new Set<string>();
  if (!fs.existsSync(dir)) return ready;
  let procs: ReturnType<typeof processes> | undefined;
  for (const file of fs.readdirSync(dir)) {
    if (!/^[A-Za-z0-9][\w.-]*\.json$/.test(file)) continue;
    const slice = file.slice(0, -5);
    const event = path.join(root, EVENTS, file);
    if (!fs.existsSync(event)) continue;
    const done = JSON.parse(fs.readFileSync(event, "utf8"));
    if (done.key !== slice || done.result !== "pass" || typeof done.node !== "string") continue;
    const current = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    if (current.node === done.node && !cookOf(procs ??= processes(), slice)) ready.add(done.node);
  }
  return ready;
}

/** Snaps what open-cook made to the layout and returns the calls made; with `dryRun`, moves nothing and returns the
 *  calls it would make. */
export function tidy(run: Run = nodeterm, dryRun = false, recordedIds: ReadonlySet<string> = recorded(path.join(mainRoot(process.cwd()), NODES)), here: Here = hereAt(process.cwd()), finished: ReadonlySet<string> = new Set()): Call[] {
  const now = list(run);
  const mine = ours(now, recordedIds);
  const byId = new Map(now.map((n) => [n.id, n]));
  for (const n of now) {
    let top = n;
    while (top.parent && byId.has(top.parent)) top = byId.get(top.parent)!;
    if (top.title === CHEF || top.title === VIEW) mine.delete(n.id);
  }
  const windows = now.filter((n) => n.kind === "terminal" && n.id !== here.session && mine.has(n.id) && finished.has(n.id)).map((n) => n.id);
  const closing = new Set([...windows, ...emptiedBy(now, windows, mine)]);
  const remaining = closing.size ? now.filter((n) => !closing.has(n.id)) : now;
  const merge = mergeCalls(remaining, mine);
  if (closing.size) {
    const last = merge.at(-1);
    if (last?.[0] === "close") last[1] += `,${[...closing].join(",")}`;
    else merge.push(["close", `--node=${[...closing].join(",")}`]);
  }
  const go = dryRun ? () => {} : guard(run, mine);
  for (const c of merge) go(c);
  const afterClose = !dryRun && merge.length ? list(run) : remaining;
  if (!dryRun && afterClose.some((n) => closing.has(n.id)))
    throw new NodetermError("canvas-call", "Nodeterm left a finished window open after close");
  const first = windowCalls(afterClose, mine).filter((c) => c[0] === "arrange");
  for (const c of first) go(c);
  const arranged = dryRun ? afterClose : list(run);
  const second = placeCalls(arranged, mine, here);
  for (const c of second) go(c);
  const last = windowCalls(!dryRun && second.length ? list(run) : arranged, mine, false);
  for (const c of last) go(c);
  return [...merge, ...first, ...second, ...last];
}

/** `run` that puts back the size of each window a place moved (CANVAS-4). */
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

/** The resize bringing window `n` up to `size`, never down (CANVAS-3): a window the chef made bigger keeps his size. */
function grow(n: Node | undefined, size: Size): Call[] {
  if (!n || (n.w >= size.width && n.h >= size.height)) return [];
  return [["resize", `--nodes=${n.id}`,
    ...(n.w < size.width ? [`--width=${size.width}`] : []),
    ...(n.h < size.height ? [`--height=${size.height}`] : []),
  ]];
}

/** Puts Results (`results`, when given) then `display` in this kitchen's Your view (CANVAS-3, CANVAS-5), or `view`
 *  when the caller found it before closing what it held, each at the chef's size. `was`: the display window this one
 *  replaces, whose size it keeps when bigger. Returns the view's frame and the titles of the frames it made. */
export function showView(run: Run, display: string, here: Here = NOWHERE, view: string | null = null, results: string | null = null, was: Pick<Node, "w" | "h"> | null = null): { view: string; made: string[] } {
  const nodes = list(run);
  const byId = (id: string | null) => nodes.find((n) => n.id === id);
  const top = topOf(nodes, here);
  const made: string[] = [];
  const wrap = (ids: string[], title: string) => {
    const g = groupId(run(["group", `--nodes=${ids.join(",")}`, `--label=${title}`]));
    if (!g) throw new NodetermError("canvas-call", `nodeterm group --nodes=${ids.join(",")} --label=${title} made no frame`);
    made.push(title);
    return g;
  };
  const chef = top.chef?.id ?? (top.term ? wrap([top.term.id], CHEF) : null);
  const term = top.term ?? nodes.find((n) => n.parent === top.chef?.id && n.kind !== "group" && n.title === CHEF);
  for (const c of grow(term ?? undefined, TERMINAL)) run(c);
  const pages = results ? [results, display] : [display];
  view = (view && byId(view) ? view : null) ?? top.view?.id ?? null;
  const existingView = view;
  const existingResults = results ? byId(results) : undefined;
  const anchor = view && (existingResults?.parent === view ? existingResults
    : !results ? nodes.find((n) => n.parent === view && n.id !== display) : undefined);
  if (view) for (const id of pages.filter((p) => byId(p)?.parent !== view)) run(["move", `--nodes=${id}`, `--group=${view}`]);
  else {
    // A window opens beside its opener, which may be inside a frame: out of it first, as nodeterm groups only loose nodes.
    const framed = pages.filter((p) => byId(p)?.parent);
    if (framed.length) run(["move", `--nodes=${framed.join(",")}`, "--group=top"]);
    view = wrap(pages, VIEW);
  }
  // Where Your view is and where it goes, 48 px right of the Executive chef frame at its top; null once it is there.
  const off = () => {
    const now = list(run);
    const [c, v] = [chef, view].map((id) => now.find((n) => n.id === id));
    return c && v && (v.x !== c.x + c.w + GAP.area || v.y !== c.y) ? { at: `${v.x},${v.y}`, x: c.x + c.w + GAP.area, y: c.y } : null;
  };
  const to = !existingView && off();
  if (to) run(["place", `--nodes=${view}`, `--x=${to.x}`, `--y=${to.y}`]);
  // A project not on screen answers a place it never makes ("that project is not on screen").
  const still = to && off();
  if (still) throw new NodetermError("canvas-call", `nodeterm did not move Your view: Your view is at ${still.at}, not at ${still.x},${still.y} beside the Executive chef frame. Show this project on screen, then run this again.`);
  if (anchor) {
    const width = anchor.id === results ? Math.max(anchor.w, RESULTS.width) : anchor.w;
    run(["place", `--nodes=${display}`, `--x=${anchor.x + width + GAP.window}`, `--y=${anchor.y}`]);
  }
  const placed = list(run);
  const size = was ? { width: Math.max(was.w, DISPLAY.width), height: Math.max(was.h, DISPLAY.height) } : DISPLAY;
  for (const c of grow(placed.find((n) => n.id === results), RESULTS)) run(c);
  for (const c of grow(placed.find((n) => n.id === display), size)) run(c);
  if (!anchor) run(["arrange", `--nodes=${pages.join(",")}`, "--layout=row", `--gap=${GAP.window}`]);
  return { view, made };
}
