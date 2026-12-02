// jstack doc: Markdown documents in the docs' look, drawn from the design package's component
// library. render writes one self-contained page; show also puts it on the canvas, in a frame if
// named, replacing the window it showed before; check refuses pictures drawn by hand in Markdown,
// and headings with no highlighter swipe in documents with a header (an `author:` in front matter).
import fs from "node:fs";
import path from "node:path";
import { type Node, list, nodeterm, WINDOW } from "../executive-chef/canvas.ts";

type Kit = { renderPage: (md: string, o: { base: string; title?: string }) => string; handDrawn: (files: string[]) => string[]; unswiped: (files: string[]) => string[] };
export type DocResult = { exit: number; data: Record<string, unknown> | null; errors: { code: string; message: string; fix: string }[] };

const KIT = path.resolve(import.meta.dirname, "../../packages/design/kit/page.ts");
const fail = (code: string, message: string, fix: string): DocResult => ({ exit: 1, data: null, errors: [{ code, message, fix }] });

async function kit(): Promise<Kit | null> {
  return fs.existsSync(KIT) ? ((await import(KIT)) as Kit) : null;
}
const noKit = () => fail("no-design-kit", `the design package's component library is not at ${KIT}`, "run this from open-coding-tools, where packages/design lives");

/** The page for `file`, written beside it as <name>.html unless `out` says where. */
export async function docRender(file: string, out?: string): Promise<DocResult> {
  const k = await kit();
  if (!k) return noKit();
  if (!fs.existsSync(file)) return fail("no-file", `${file} does not exist`, "give the path of a Markdown file");
  const to = out ?? file.replace(/\.md$/, "") + ".html";
  let html: string;
  try {
    html = k.renderPage(fs.readFileSync(file, "utf8"), { base: path.dirname(path.resolve(file)) });
  } catch (e) {
    return fail("cannot-render", (e as Error).message, `fix the block or drawing it names in ${file}`);
  }
  fs.writeFileSync(to, html);
  return { exit: 0, data: { file, out: to, bytes: Buffer.byteLength(html) }, errors: [] };
}

/** Renders `file`, then shows it on the canvas: in the frame titled `frame` if given, in the place and
 *  size of the window there that showed the same page before (which is closed), or beside the frame's
 *  other windows at the cook window size. */
export async function docShow(file: string, frame?: string): Promise<DocResult> {
  const r = await docRender(file);
  if (r.exit) return r;
  const out = path.resolve(r.data!.out as string);
  const name = path.basename(out);
  const reply = nodeterm(["show-web", "--file", out]);
  const node = /\bweb-[a-z0-9]+-[a-f0-9]+\b/.exec(reply)?.[0];
  if (!node) return fail("canvas-call", `nodeterm opened no window: ${reply.trim()}`, "run this in a nodeterm agent node");
  if (frame) {
    const nodes: Node[] = list(nodeterm);
    const group = nodes.find((n) => n.kind === "group" && n.title === frame);
    if (!group) return fail("no-frame", `no frame titled "${frame}" on the canvas`, "jstack doc show <file> without --frame, or name a frame that exists");
    const old = nodes.find((n) => n.parent === group.id && n.kind === "web" && n.title === name && n.id !== node);
    const kids = nodes.filter((n) => n.parent === group.id && n.id !== old?.id);
    const at = old ?? { x: kids.length ? Math.max(...kids.map((n) => n.x + n.w)) + 24 : group.x + 48, y: kids.length ? Math.min(...kids.map((n) => n.y)) : group.y + 72, ...{ w: WINDOW.width, h: WINDOW.height } };
    if (old) nodeterm(["close", `--node=${old.id}`]);
    nodeterm(["move", `--nodes=${node}`, `--group=${group.id}`]);
    nodeterm(["place", `--nodes=${node}`, `--x=${at.x}`, `--y=${at.y}`]);
    nodeterm(["resize", `--nodes=${node}`, `--width=${at.w}`, `--height=${at.h}`]);
  }
  return { exit: 0, data: { ...r.data, node, frame: frame ?? null }, errors: [] };
}

const MARKDOWN_HOMES = ["docs", ".plans", ".scratch/plans"];
const SKIP: Record<string, true> = { node_modules: true, _site: true, "_site-e2e": true, ".git": true, "test-results": true };
function markdownUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    SKIP[e.name] ? [] : e.isDirectory() ? markdownUnder(path.join(dir, e.name)) : e.name.endsWith(".md") ? [path.join(dir, e.name)] : []);
}

/** Every Markdown file under docs, .plans and .scratch/plans (or the paths given) that draws by hand,
 *  and every heading of a document with a header that has no swipe. */
export async function docCheck(paths: string[], root = process.cwd()): Promise<DocResult> {
  const k = await kit();
  if (!k) return noKit();
  const files = (paths.length ? paths : MARKDOWN_HOMES.map((h) => path.join(root, h))).flatMap((p) =>
    fs.existsSync(p) && fs.statSync(p).isDirectory() ? markdownUnder(p) : fs.existsSync(p) ? [p] : []);
  const drawn = k.handDrawn(files), plain = k.unswiped(files);
  const errors = [
    ...drawn.map((f) => ({ code: "hand-drawn", message: `${f} draws a picture by hand (<svg> in the Markdown)`, fix: "use a component block (```mermaid or ```layers), or {% drawing \"<file>.svg\" %} for a drawing kept as its own file" })),
    ...plain.map((h) => ({ code: "no-swipe", message: `${h} has no highlighter swipe`, fix: "mark the one word it turns on: ==word== in a heading, swipe: <word> for the title" })),
  ];
  return { exit: errors.length ? 1 : 0, data: { checked: files.length, handDrawn: drawn, unswiped: plain }, errors };
}
