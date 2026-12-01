// The canvas's one layout for what open-cook made, so the chef finds every cook in the same place (card decision
// 17): open-cook's area frames in one row, 48 px below the lower of the executive chef's frame and the chef's view,
// each 48 px after the last; inside each its cook windows, 1028 by 1100, in a row 24 px apart. Moving or arranging a
// frame does not restart the cooks in it (checked on the chef's canvas, 1 December: same processes, their ages ran
// on), so tidy may move them. It skips an empty area frame and closes nothing.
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
/** The top row's frames, found by title: read for where the area row goes, never moved. */
const CHEF = "Executive chef";
const VIEW = "Your view";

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

/** Where the area row is: 48 px under the lower of the top frames, starting at the executive chef's left edge. */
function row(nodes: Node[]) {
  const [chef, view] = [CHEF, VIEW].map((title) => nodes.find((n) => n.kind === "group" && !n.parent && n.title === title));
  return { x: chef?.x ?? 0, y: Math.max(...[chef, view].map((n) => (n ? n.y + n.h + GAP.area : 0))) };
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
export function nextSlot(nodes: Node[], frame: string): Call {
  const { x, y } = row(nodes);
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

/** Second pass, once the frames have their new sizes: open-cook's area frames in the row, from where the first
 *  stands, each 48 px after the last. A frame already in its place is not moved. */
export function placeCalls(nodes: Node[], mine: ReadonlySet<string>): Call[] {
  const frames = areas(nodes, mine);
  const { y } = row(nodes);
  const calls: Call[] = [];
  let x = frames[0]?.x ?? 0;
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
    for (const id of [r.node, r.frame]) if (typeof id === "string") ids.add(id);
  }
  return ids;
}

/** Snaps what open-cook made to the layout, `mine` being those nodes (by default, its records in this kitchen).
 *  Returns the calls made; with `dryRun`, only the first pass's and the places the frames would take at their
 *  present widths, and nothing is moved. */
export function tidy(run: Run = nodeterm, dryRun = false, mine: ReadonlySet<string> = recorded(path.join(mainRoot(process.cwd()), NODES))): Call[] {
  const first = windowCalls(list(run), mine);
  if (dryRun) return [...first, ...placeCalls(list(run), mine)];
  const go = guard(run, mine);
  for (const c of first) go(c);
  const second = placeCalls(list(run), mine);
  for (const c of second) go(c);
  return [...first, ...second];
}
