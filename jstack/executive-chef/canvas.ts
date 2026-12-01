// The canvas's one layout, so the chef finds every cook in the same place (card decision 17): the executive chef's
// frame at the top left, fitted around its window at the size the chef gave it; the chef's view 48 px to its right,
// tops aligned, its windows as the chef left them; below the taller of the two, one row of area frames from the left
// edge, each 48 px after the last; inside each its cook windows, 1028 by 1100, in a row 24 px apart. Moving or
// arranging a frame does not restart the cooks in it (checked on the chef's canvas, 1 December: same processes,
// their ages ran on), so tidy may move them. It never resizes the top frames' windows, skips an empty area frame and
// closes nothing.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SHIM = path.join(os.homedir(), "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
export const WINDOW = { width: 1028, height: 1100 };
export const GAP = { window: 24, area: 48 };
/** The canvas cuts a frame's label at about 20 characters. */
export const AREA_MAX = 20;
/** The top row's frames, found by title. */
const CHEF = "Executive chef";
const VIEW = "Your view";

/** One row of `nodeterm list --geometry on`: `<id> [<kind>] <title> @ x,y w×h[ in <frame>][ — <state>]`. */
export type Node = { id: string; kind: string; title: string; x: number; y: number; w: number; h: number; parent: string | null };
/** One nodeterm call: its verb and flags. */
export type Call = string[];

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

/** The top frames, where the chef's view goes, and where the area row starts: 48 px under the taller top frame. */
function top(nodes: Node[]) {
  const [chef, view] = [CHEF, VIEW].map((title) => nodes.find((n) => n.kind === "group" && !n.parent && n.title === title));
  return { chef, view, viewX: chef ? chef.w + GAP.area : 0, rowY: Math.max(...[chef, view].map((n) => (n ? n.h + GAP.area : 0))) };
}

/** The area frames that hold something, left to right: the row keeps its order, and a frame that drifted keeps its
 *  place in it. An empty frame is skipped: nodeterm refuses to arrange it ("this group is empty"). */
export function areas(nodes: Node[]): Node[] {
  return nodes
    .filter((n) => n.kind === "group" && !n.parent && n.title !== CHEF && n.title !== VIEW && nodes.some((c) => c.parent === n.id))
    .sort((a, b) => a.x - b.x || a.y - b.y);
}

/** Where a new area's frame goes: 48 px after the rightmost other area, in the row. */
export function nextSlot(nodes: Node[], frame: string): Call {
  const others = areas(nodes).filter((a) => a.id !== frame);
  const x = others.length ? Math.max(...others.map((a) => a.x + a.w)) + GAP.area : 0;
  return ["place", `--nodes=${frame}`, `--x=${x}`, `--y=${top(nodes).rowY}`];
}

/** First pass: the executive chef's frame fitted around its window, which keeps its size; each area's windows to
 *  1028 by 1100, then laid out in a row 24 px apart. The chef's view is never arranged. */
export function windowCalls(nodes: Node[]): Call[] {
  const { chef } = top(nodes);
  const calls: Call[] = [];
  for (const a of chef ? [chef, ...areas(nodes)] : areas(nodes)) {
    const wrong = a === chef ? [] : nodes.filter((n) => n.parent === a.id && n.kind !== "group" && (n.w !== WINDOW.width || n.h !== WINDOW.height));
    if (wrong.length) calls.push(["resize", `--nodes=${wrong.map((n) => n.id).join(",")}`, `--width=${WINDOW.width}`, `--height=${WINDOW.height}`]);
    calls.push(["arrange", `--group=${a.id}`, "--layout=row", `--gap=${GAP.window}`]);
  }
  return calls;
}

/** Second pass, once the frames have their new sizes: the executive chef at 0,0, the chef's view to its right, and
 *  each area frame 48 px after the last in the row below. A frame already in its place is not moved. */
export function placeCalls(nodes: Node[]): Call[] {
  const { chef, view, viewX, rowY } = top(nodes);
  const calls: Call[] = [];
  const put = (n: Node, x: number, y: number) => {
    if (n.x !== x || n.y !== y) calls.push(["place", `--nodes=${n.id}`, `--x=${x}`, `--y=${y}`]);
  };
  if (chef) put(chef, 0, 0);
  if (view) put(view, viewX, 0);
  let x = 0;
  for (const a of areas(nodes)) {
    put(a, x, rowY);
    x += a.w + GAP.area;
  }
  return calls;
}

/** `no-canvas`: no nodeterm here at all. `canvas-call`: nodeterm answered a call with a failure. */
export class NodetermError extends Error {
  code: "no-canvas" | "canvas-call";
  constructor(code: "no-canvas" | "canvas-call", message: string) {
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

const list = (run: typeof nodeterm) => parseList(run(["list", "--geometry=on"]));

/** Snaps the whole canvas to the layout. Returns the calls made; with `dryRun`, only the first pass's and the
 *  places the frames would take at their present widths, and nothing is moved. */
export function tidy(run: typeof nodeterm = nodeterm, dryRun = false): Call[] {
  const first = windowCalls(list(run));
  if (dryRun) return [...first, ...placeCalls(list(run))];
  for (const c of first) run(c);
  const second = placeCalls(list(run));
  for (const c of second) run(c);
  return [...first, ...second];
}
