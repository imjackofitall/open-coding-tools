// One Markdown file as one self-contained page in the docs' look: the same diagrams (every entry in
// `components`), hand drawings ({% drawing "path", "caption" %}, read from `base`), headings, tables
// and code cards as the docs site, with the CSS, fonts and appearance switch inlined so the page
// opens anywhere: a file on disk, a canvas window, an email. Plans and reviews use this; the docs
// site gets the same rendering through the Eleventy plugin.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { components, drawing, shape } from "../eleventy/index.js";
import { agentBadge, asAgent } from "./agents.ts";

// markdown-it ships no type declarations: these are the parts used here.
type Token = { info: string; content: string };
type Fence = (tokens: Token[], i: number, opts: unknown, env: unknown, self: unknown) => string;
type Markdown = { renderer: { rules: { fence: Fence } }; render: (source: string) => string };
const MarkdownIt = createRequire(import.meta.url)("markdown-it") as new (options: { html: boolean; linkify: boolean }) => Markdown;

const pkg = path.resolve(import.meta.dirname, "..");
const CSS = ["themes.css", "docs.css", "fonts.css", "sketchbook.css", "sketchbook-docs.css", "components.css"];
const PAGE_CSS = [
  "body > main { margin: 24px auto 80px; padding: 0 36px; box-sizing: content-box; }",
  "main :is(h1, h2, h3) { text-wrap: pretty; }",
  "header.top { justify-content: flex-end; }",
  // No side menu on a plan page, so a drawing wider than the docs column fits it instead of scrolling.
  "figure.diagram.wide .drawing { overflow: visible; } figure.diagram .drawing > svg { width: 100%; height: auto; } .scroll-hint { display: none; }",
].join("\n");

const layout = () => fs.readFileSync(path.join(pkg, "eleventy", "layout.njk"), "utf8");
const between = (text: string, from: string, to: string) => {
  const a = text.indexOf(from), b = text.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`layout.njk has no ${from}…${to}`);
  return text.slice(a, b + to.length);
};

/** The design CSS with every font inlined, so nothing is fetched from another address. */
export function css(): string {
  return CSS.map((f) => fs.readFileSync(path.join(pkg, "css", f), "utf8")).join("\n")
    .replace(/url\("\.\.\/fonts\/([^"]+)"\)/g, (_, name: string) => `url("data:font/woff2;base64,${fs.readFileSync(path.join(pkg, "fonts", name)).toString("base64")}")`);
}

/** The page's Markdown as HTML: component blocks drawn, drawings read from `base`. */
export function body(markdown: string, base: string): string {
  const md = new MarkdownIt({ html: true, linkify: true });
  const fence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, i, opts, env, self) =>
    components[tokens[i].info.trim()]?.(tokens[i].content) ?? fence(tokens, i, opts, env, self);
  const withDrawings = markdown.replace(/\{%\s*drawing\s+"([^"]+)"(?:\s*,\s*"([^"]*)")?(?:\s*,\s*(\d+))?\s*%\}/g, (_, file: string, caption = "", step?: string) =>
    drawing(fs.readFileSync(path.resolve(base, file), "utf8"), caption, step ? Number(step) : Infinity, file));
  return md.render(withDrawings);
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** The YAML between the opening `---` lines, and the Markdown after it. */
export function frontMatter(markdown: string): { data: Record<string, unknown>; rest: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  if (!m) return { data: {}, rest: markdown };
  const data = parseYaml(m[1]);
  return { data: data && typeof data === "object" ? (data as Record<string, unknown>) : {}, rest: markdown.slice(m[0].length) };
}

// The fields a document's header knows, in the order the large view lists them. Any other field is
// listed after these under its own name.
const LABELS: Record<string, string> = {
  status: "Status", enforced: "Enforced", for: "For", author: "Written by", written: "Written", updated: "Updated", revised: "Revised",
  revision: "Why revised", reviewer: "Reviewed by", owner: "Owner", card: "Card",
};
const SKIP_IN_CARD: Record<string, true> = { title: true, summary: true };
const date = (v: unknown, month: "long" | "short" = "long") => {
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : null;
  return d ? d.toLocaleDateString("en-AU", { day: "numeric", month, year: "numeric" }) : s;
};
const said = (key: string, v: unknown) => (["written", "updated", "revised"].includes(key) ? date(v) : v === true ? "Yes" : v === false ? "Not yet" : String(v));
const notInForce = (v: unknown) => v === false || /^(no|not yet)$/i.test(String(v ?? ""));

/** The title, the summary and two views of the rest: one quiet line, and the list Details opens. */
export function header(data: Record<string, unknown>): string {
  const out: string[] = [];
  if (data.title) out.push(`<h1>${escapeHtml(String(data.title))}</h1>`);
  if (data.summary) out.push(`<p class="lede">${escapeHtml(String(data.summary))}</p>`);
  const keys = [...Object.keys(LABELS).filter((k) => k in data), ...Object.keys(data).filter((k) => !(k in LABELS) && !SKIP_IN_CARD[k])];
  if (!keys.length) return out.join("\n");
  const line: string[] = [];
  if (data.status) line.push(`<span class="badge">${escapeHtml(String(data.status))}</span>`);
  if (notInForce(data.enforced)) line.push(`<span class="flag">Not enforced yet</span>`);
  const when = data.revised ? `Revised ${date(data.revised, "short")}` : data.updated ? `Updated ${date(data.updated, "short")}` : data.written ? `Written ${date(data.written, "short")}` : "";
  const quiet = [when, data.for ? `For ${String(data.for)}` : ""].filter(Boolean).map((t) => `<span>${escapeHtml(t)}</span>`);
  const author = asAgent(data.author);
  if (author) quiet.push(`<span class="by">${agentBadge(author)}</span>`);
  const small = `<span class="doc-meta-line">${[...line, ...quiet.flatMap((t, i) => (i || line.length ? ['<span class="sep">·</span>', t] : [t]))].join("")}</span>`;
  const rows = keys.map((k) => {
    const agent = asAgent(data[k]);
    const value = agent ? `${agent.by ? `<span class="agent-role">${escapeHtml(agent.by)}</span>` : ""}${agentBadge(agent)}`
      : k === "status" ? `<span class="badge">${escapeHtml(String(data[k]))}</span>`
      : k === "enforced" && notInForce(data[k]) ? `<span class="flag">Not yet</span>`
      : escapeHtml(said(k, data[k]));
    return `<dt>${escapeHtml(LABELS[k] ?? k.replace(/[-_]/g, " "))}</dt><dd>${value}</dd>`;
  }).join("");
  out.push(`<details class="doc-meta"><summary>${small}<span class="more">Details</span></summary><dl class="props">${rows}</dl></details>`);
  return out.join("\n");
}

/** The whole page. `title` is the tab's title; the Markdown's own first heading is its heading. */
export function renderPage(markdown: string, opts: { base: string; title?: string; store?: string }): string {
  const t = layout();
  const filters = between(t, '<svg class="filters"', "</svg>");
  const look = between(t, '<details class="look">', "</details>");
  const { data, rest } = frontMatter(markdown);
  const title = opts.title ?? (data.title ? String(data.title) : undefined) ?? /^#\s+(.+)$/m.exec(rest)?.[1] ?? "Document";
  const js = (f: string) => fs.readFileSync(path.join(pkg, "js", f), "utf8");
  const page = `<!doctype html>
<html lang="en" data-scheme="sketchbook" data-mode="light" data-store="${opts.store ?? "oct.docs"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${css()}
${PAGE_CSS}</style>
<script>${js("appearance-early.js")}</script>
</head>
<body class="dots">
${filters}
<header class="top">${look}</header>
<main>
${header(data)}
${body(rest, opts.base)}
</main>
<script>${js("appearance.js")}</script>
</body>
</html>
`;
  return shape(page);
}

/** Markdown files that draw a picture by hand (`<svg` outside code), which the library replaces. */
export function handDrawn(files: string[]): string[] {
  return files.filter((f) => {
    const text = fs.readFileSync(f, "utf8").replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "").replace(/\{% raw %\}[\s\S]*?\{% endraw %\}/g, "");
    return /<svg[\s>][\s\S]*?<\/svg>/i.test(text);
  });
}
