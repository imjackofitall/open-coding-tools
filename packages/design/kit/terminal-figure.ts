import fs from "node:fs";
import path from "node:path";
import { escapeHtml } from "./header.ts";
import { cellGlyph } from "./terminal-glyphs.ts";
import { MAX_SCREEN_BYTES, readTerminalScreen, type Cell } from "./terminal-screen.ts";

type Size = { name: string; cols: number; rows: number; src: string };
type Spec = { title: string; sizes: Size[] };

function readSize(base: string, size: Size) {
  if (!size?.name || typeof size.src !== "string" || !size.src || path.isAbsolute(size.src))
    throw new Error("Each terminal size needs a name, cols, rows and a screen file beside the page (src).");
  try {
    const dir = fs.realpathSync(base);
    const file = fs.realpathSync(path.resolve(dir, size.src));
    const relative = path.relative(dir, file);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      throw new Error("screen file must be beside the page");
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error("not a screen file");
    if (stat.size > MAX_SCREEN_BYTES) throw new Error(`screen file exceeds ${MAX_SCREEN_BYTES} bytes`);
    const screen = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
    return readTerminalScreen(screen, size.cols, size.rows);
  } catch (error) {
    throw new Error(`Terminal screen ${size.src} (${size.name}, ${size.cols}×${size.rows}): ${error instanceof Error ? error.message : error}`, { cause: error });
  }
}

function backgrounds(cells: Cell[][], cols: number, rows: number): string {
  const paths = new Map<string, string>();
  for (const [y, row] of cells.entries()) {
    let start = 0;
    let x = 0;
    let fill = row[0].bg;
    const add = () => paths.set(fill, `${paths.get(fill) ?? ""}M${start} ${y}H${x}v1H${start}Z`);
    for (const cell of row) {
      if (cell.bg !== fill) {
        add();
        start = x;
        fill = cell.bg;
      }
      x += cell.width;
    }
    add();
  }
  const paint = [...paths].map(([fill, d]) => `<path fill="${fill}" d="${d}"/>`).join("");
  return `<svg class="terminal-background" aria-hidden="true" viewBox="0 0 ${cols} ${rows}" preserveAspectRatio="none" shape-rendering="crispEdges">${paint}</svg>`;
}

function line(cells: Cell[]): string {
  let html = "";
  for (let start = 0; start < cells.length;) {
    const { fg, bold, italic, underline, link } = cells[start];
    let end = start;
    let plain = "";
    let content = "";
    let width = 0;
    while (end < cells.length) {
      const next = cells[end];
      if (end > start && (next.fg !== fg || next.bold !== bold || next.italic !== italic || next.underline !== underline || next.link !== link || next.width !== 1 || cells[start].width !== 1)) break;
      const glyph = cellGlyph(next.text);
      if (glyph) {
        content += `${escapeHtml(plain)}<span class="terminal-glyph" style="--at:${width}"><span>${escapeHtml(next.text)}</span>${glyph}</span>`;
        plain = "";
      } else plain += next.text;
      width += next.width;
      end++;
    }
    const href = /^(?:https?:\/\/|mailto:)/i.test(link) ? ` href="${escapeHtml(link)}"` : "";
    const tag = href ? "a" : "span";
    const attrs = `${bold ? ";font-weight:700" : ""}${italic ? ";font-style:italic" : ""}${underline ? ";text-decoration:underline" : ""}`;
    html += `<${tag}${href}${content ? ' class="terminal-glyph-run"' : ""} style="--cells:${width};color:${fg}${attrs}">${content}${escapeHtml(plain)}</${tag}>`;
    start = end;
  }
  return `<span class="terminal-row">${html}</span>`;
}

export function terminalFigure(spec: Spec, base: string): string {
  if (typeof spec?.title !== "string" || !spec.title || !Array.isArray(spec.sizes) || !spec.sizes.length)
    throw new Error("A terminal block needs a title and at least one named size.");
  const title = escapeHtml(spec.title);
  const panes = spec.sizes.map((size, i) => {
    const { cells, chip } = readSize(base, size);
    const name = escapeHtml(size.name);
    const dimensions = `${size.cols}×${size.rows}`;
    const mascot = chip ? `<span class="terminal-chip" aria-hidden="true" data-state="${chip.state}" style="--chip-x:${chip.column - 1};--chip-y:${chip.row - 1};--chip-cols:${chip.cols};--chip-rows:${chip.rows}"></span>` : "";
    return `<label class="terminal-size"><input type="radio" name="terminal-size"${i === 0 ? " checked" : ""}>${name} <small>${dimensions}</small></label>
<div class="terminal-stage" role="region" aria-label="${title}, ${name} ${dimensions}" tabindex="0"><pre class="terminal-grid" style="--cols:${size.cols};--rows:${size.rows}">${backgrounds(cells, size.cols, size.rows)}${cells.map(line).join("\n")}${mascot}</pre></div>`;
  });
  return `<figure class="terminal-preview"><figcaption>${title}</figcaption>
<form class="terminal-sizes" aria-label="${title} sizes" style="--sizes:${panes.length}">${panes.join("\n")}</form></figure>`;
}
