// One Markdown file as one self-contained page in the docs' look: the same diagrams (every entry in
// `components`), hand drawings ({% drawing "path", "caption" %}, read from `base`), headings, tables
// and code cards as the docs site, with the CSS, fonts and appearance switch inlined so the page
// opens anywhere: a file on disk, a canvas window, an email. Plans and reviews use this; the docs
// site gets the same rendering through the Eleventy plugin.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { drawing, extend, shape } from "../eleventy/index.js";
import { asAgent } from "./agents.ts";
import { escapeHtml, frontMatter, header } from "./header.ts";

// markdown-it ships no type declarations: this is the part used here.
type Markdown = { render: (source: string) => string };
const MarkdownIt = createRequire(import.meta.url)("markdown-it") as new (options: { html: boolean; linkify: boolean }) => Markdown;

const pkg = path.resolve(import.meta.dirname, "..");
// In the docs site's order. Sketchbook styles bare elements, so as in layout.njk its two sheets apply only in
// that scheme: they get their own <style class="sketchbook-only">, which the appearance scripts switch.
const CSS = { before: ["themes.css", "docs.css"], sketchbook: ["fonts.css", "sketchbook.css"], after: ["sketchbook-docs.css", "components.css"] };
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
export function css(files: string[]): string {
  return files.map((f) => fs.readFileSync(path.join(pkg, "css", f), "utf8")).join("\n")
    .replace(/url\("\.\.\/fonts\/([^"]+)"\)/g, (_, name: string) => `url("data:font/woff2;base64,${fs.readFileSync(path.join(pkg, "fonts", name)).toString("base64")}")`);
}

/** The page's Markdown as HTML: component blocks drawn, drawings read from `base`. */
export function body(markdown: string, base: string): string {
  const md = extend(new MarkdownIt({ html: true, linkify: true }));
  const withDrawings = markdown.replace(/\{%\s*drawing\s+"([^"]+)"(?:\s*,\s*"([^"]*)")?(?:\s*,\s*(\d+))?\s*%\}/g, (_, file: string, caption = "", step?: string) =>
    drawing(fs.readFileSync(path.resolve(base, file), "utf8"), caption, step ? Number(step) : Infinity, file));
  return md.render(withDrawings, { base });
}

/** The whole page. `title` is the tab's title; the Markdown's own first heading is its heading. */
export function renderPage(markdown: string, opts: { base: string; title?: string; store?: string }): string {
  const t = layout();
  const filters = between(t, '<svg class="filters"', "</svg>");
  const look = between(t, '<details class="look">', "</details>");
  const { data, rest } = frontMatter(markdown);
  const title = opts.title ?? (data.title ? String(data.title) : undefined) ?? /^#\s+(.+)$/m.exec(rest)?.[1] ?? "Document";
  const js = (f: string) => fs.readFileSync(path.join(pkg, "js", f), "utf8");
  const main = body(rest, opts.base);
  const page = `<!doctype html>
<html lang="en" data-scheme="sketchbook" data-mode="light" data-store="${opts.store ?? "oct.docs"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${css(CSS.before)}</style>
<style class="sketchbook-only">${css(CSS.sketchbook)}</style>
<style>${css(CSS.after)}
${PAGE_CSS}</style>
<script>${js("appearance-early.js")}</script>
</head>
<body class="dots">
${filters}
<header class="top">${look}</header>
<main>
${header(data)}
${main}
</main>
<script>${js("appearance.js")}</script>${main.includes("data-prototype") ? `\n<script>${js("prototype.js")}</script>` : ""}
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

/** The headings of documents with a header (an `author:` agent in their front matter) that have no
 *  swipe: `==word==` in a heading, `swipe:` naming a word of the title. Each is `file:line heading`. */
export function unswiped(files: string[]): string[] {
  return files.flatMap((f) => {
    const text = fs.readFileSync(f, "utf8");
    const { data, rest } = frontMatter(text);
    if (!asAgent(data.author)) return [];
    const titleLine = text.split("\n").findIndex((l) => l.startsWith("title:")) + 1;
    const out = data.title && !(data.swipe && String(data.title).includes(String(data.swipe))) ? [`${f}:${titleLine} title: ${data.title}`] : [];
    const skip = text.split("\n").length - rest.split("\n").length;
    let fenced = false;
    rest.split("\n").forEach((line, i) => {
      if (/^(```|~~~)/.test(line)) fenced = !fenced;
      else if (!fenced && /^#{1,3}\s/.test(line) && !/==\S[^=]*==/.test(line)) out.push(`${f}:${skip + i + 1} ${line}`);
    });
    return out;
  });
}
