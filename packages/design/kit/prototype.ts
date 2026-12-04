// A working prototype in a document: one HTML file shown at real window sizes in an isolated frame,
// with its HTML, CSS and JS in tabs beside it. The author writes only the prototype; this file draws
// the block and js/prototype.js runs its controls.
//
//   ```prototype
//   src: prototypes/navigation.html
//   title: Docs navigation
//   sizes:
//     - { name: Wide, width: 1440, height: 900, note: Sidebar, page and On this page. }
//   ```
//
// `src` is read from the document's folder. It is a normal HTML page, so it also opens on its own:
// its <style> blocks are the CSS tab, its inline <script> blocks the JS tab, its <body> the HTML tab.
// `sizes` defaults to SIZES. Each size reloads the frame fresh, as a page load at that size would.

import fs from "node:fs";
import path from "node:path";

export type Size = { name: string; width: number; height: number; note?: string };
export type Spec = { src: string; title: string; sizes?: Size[] };

/** The docs site's layouts (docs.css): over 1180px, 1180px and under, 760px and under. */
export const SIZES: Size[] = [
  { name: "Wide", width: 1440, height: 900 },
  { name: "iPad landscape", width: 1180, height: 820 },
  { name: "iPad portrait", width: 820, height: 1180 },
  { name: "Phone", width: 760, height: 1024 },
  { name: "iPhone", width: 390, height: 844 },
];

// A prototype has no other pages: a link it doesn't handle itself must not load anything into the frame.
const STAY = 'addEventListener("click", (e) => { if (e.target.closest?.("a[href]")) e.preventDefault(); });';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
const blocks = (html: string, tag: string) =>
  [...html.matchAll(new RegExp(`<${tag}(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)</${tag}>`, "gi"))].map((m) => dedent(m[1]));
function dedent(text: string): string {
  const lines = text.replace(/^\n+|\s+$/g, "").split("\n");
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
  return lines.map((l) => l.slice(indent)).join("\n");
}

// Requirement: PROTOTYPE-1 A prototype preview contains only the document body
// The preview and HTML tab SHALL ignore body tags inside styles or scripts when extracting the markup.
// Relied on: PROTOTYPE-1 a prototype block runs its own file in a sandboxed frame, at each window size, with that file's code in the tabs
export function parts(page: string): { html: string; css: string; js: string; title?: string } {
  const markup = page.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(markup)?.[1] ?? markup;
  const html = dedent(body.replace(/<!doctype[^>]*>|<\/?(?:html|head)\b[^>]*>|<meta[^>]*>|<title>[\s\S]*?<\/title>/gi, "").replace(/\n{3,}/g, "\n\n"));
  return { html, css: blocks(page, "style").join("\n\n"), js: blocks(page, "script").join("\n\n"), title: /<title>([\s\S]*?)<\/title>/i.exec(page)?.[1] };
}

/** The document the frame loads: the prototype's own parts, plus the rule that keeps links in it. */
export function frameDoc(p: ReturnType<typeof parts>, title: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(p.title ?? title)}</title><style>${p.css}</style></head><body>${p.html}` +
    `<script>${p.js.replace(/<\/script/gi, "<\\/script")}\n${STAY}</script></body></html>`;
}

/** The block's HTML. Ids come from the file's name, so two prototypes on one page need two names. */
export function prototype(spec: Spec, base: string): string {
  if (!spec?.src || !spec.title) throw new Error("a prototype block needs `src:` (an HTML file beside the document) and `title:`");
  const file = path.resolve(base, spec.src);
  if (!fs.existsSync(file)) throw new Error(`the prototype ${spec.src} is not at ${file}`);
  const p = parts(fs.readFileSync(file, "utf8"));
  const sizes = spec.sizes ?? SIZES;
  const id = `proto-${path.basename(file, path.extname(file)).replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
  const tabs = ["Preview", "HTML", "CSS", "JS"];
  const tab = (t: string, i: number) =>
    `<button role="tab" id="${id}-tab-${i}" aria-controls="${id}-pane-${i}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${t}</button>`;
  const size = (s: Size, i: number) =>
    `<button role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-width="${s.width}" data-height="${s.height}" data-note="${esc(s.note ?? "")}"><span>${esc(s.name)}</span> <span class="proto-dimensions">${s.width}×${s.height}</span></button>`;
  const code = (t: string, i: number, text: string) =>
    `<div class="proto-pane" id="${id}-pane-${i}" role="tabpanel" aria-labelledby="${id}-tab-${i}" hidden><pre class="proto-code" tabindex="0" aria-label="${esc(spec.title)} ${t}">${esc(text)}</pre></div>`;
  return `<figure class="prototype" data-prototype>
<div class="proto-bar"><span class="proto-name">${esc(spec.title)}</span><div class="proto-group" role="tablist" aria-label="${esc(spec.title)} view">${tabs.map(tab).join("")}</div></div>
<div class="proto-pane" id="${id}-pane-0" role="tabpanel" aria-labelledby="${id}-tab-0">
<div class="proto-bar proto-sizes"><div class="proto-group" role="radiogroup" aria-label="Window size">${sizes.map(size).join("")}</div></div>
<p class="proto-note" aria-live="polite"${sizes[0].note ? "" : " hidden"}>${esc(sizes[0].note ?? "")}</p>
<div class="proto-stage"><div class="proto-device"><iframe title="${esc(spec.title)} preview" sandbox="allow-scripts" srcdoc="${esc(frameDoc(p, spec.title))}"></iframe></div></div>
</div>
${code("HTML", 1, p.html)}
${code("CSS", 2, p.css)}
${code("JS", 3, p.js)}
</figure>`;
}
