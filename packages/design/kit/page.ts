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
import { renderSidebar, type SidebarSubView } from "./sidebar.ts";
import { terminalChipCss } from "./terminal-chip.ts";

// markdown-it ships no type declarations: these are the parts used here.
type Token = { type: string; tag: string; level: number; content: string };
type Environment = { base: string };
type PlanApproval = { description: boolean; implementation: boolean };
type Markdown = {
  render: (source: string, env: Environment) => string;
  parse: (source: string, env: Environment) => Token[];
  options: object;
  renderer: { render: (tokens: Token[], options: object, env: Environment) => string };
};
const MarkdownIt = createRequire(import.meta.url)("markdown-it") as new (options: { html: boolean; linkify: boolean }) => Markdown;

const pkg = path.resolve(import.meta.dirname, "..");
// Sketchbook's element styles can be switched off. The terminal uses the fonts in every scheme.
const CSS = { before: ["themes.css", "docs.css", "fonts.css"], sketchbook: ["sketchbook.css"], after: ["sketchbook-docs.css", "components.css"] };
const PAGE_CSS = [
  "body > main { margin: 24px auto 80px; padding: 0 36px; box-sizing: content-box; }",
  "main :is(h1, h2, h3) { text-wrap: pretty; }",
  "header.top { justify-content: flex-end; }",
  // No side menu on a plan page, so a drawing wider than the docs column fits it instead of scrolling.
  "figure.diagram.wide .drawing { overflow: visible; } figure.diagram .drawing > svg { width: 100%; height: auto; } .scroll-hint { display: none; }",
  "header.top.mobile-sections { justify-content: flex-start; }",
  "@media (min-width: 761px) { header.top.mobile-sections { display: none; } .with-sections :is(.side, .toc) { top: 1rem; max-height: calc(100vh - 2rem); } .with-sections .side.has-views { height: calc(100vh - 2rem); max-height: none; } .wrap.with-contents { grid-template-columns: minmax(0, 1fr) 13rem; max-width: 62rem; } .with-contents .toc { display: block; top: 1rem; } }",
  "@media (max-width: 760px) { .wrap.with-contents { padding: 0 36px; } .with-contents > main { margin: 24px auto 80px; padding: 0; } }",
  ".spec-book { display: contents; } .spec-sheet { display: none; } .spec-sheet.start, .spec-sheet:has(:target) { display: contents; } .spec-book:has(.spec-sheet :target) .spec-sheet.start:not(:has(:target)) { display: none; }",
  ".spec-sheet article { min-width: 0; max-width: var(--measure); padding: 2rem 0 5rem; }",
  ".spec-sheet figure.prototype { margin-inline: 0; }",
  ".spec-breadcrumbs { display: flex; flex-wrap: wrap; gap: .25rem .5rem; margin: 0 0 1rem; padding: 0; list-style: none; font-size: .875rem; color: var(--secondary); }",
  ":root .doc-meta:has(+ .plan-tabs) { margin-bottom: .75rem; padding-bottom: 0; border-bottom: 0; }",
  ".plan-tabs { display: flex; gap: clamp(.75rem, 3vw, 1.5rem); margin-bottom: 1.5rem; border-bottom: 1px solid var(--hairline); }",
  ".plan-tabs > button { display: inline-flex; align-items: center; gap: .5rem; min-width: 0; padding: .65rem 0; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: none; box-shadow: none; color: var(--secondary); font: inherit; text-align: left; cursor: pointer; }",
  ".plan-tabs > button:not(:disabled):hover, .plan-tabs > button[aria-selected=true] { color: var(--primary); }",
  ".plan-tabs > button:disabled { cursor: not-allowed; }",
  ".plan-tabs > button[aria-selected=true] { border-bottom-color: var(--accent); font-weight: 650; }",
  ".plan-tabs > button:focus-visible, main > [role=tabpanel]:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }",
  ".plan-stage { display: inline-grid; place-items: center; flex: none; width: 1.1em; height: 1.1em; border: 1.5px solid currentColor; border-radius: 50%; font-weight: 700; line-height: 1; }",
  ".plan-stage.approved { color: var(--success); }",
  "#plan-implementation > h2:first-child { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }",
  "#plan-implementation > h3:nth-child(2) { margin-top: 0; }",
  "#plan-implementation > details > summary { cursor: pointer; color: var(--secondary); }",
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
  return renderMarkdown(markdown, base);
}

function renderMarkdown(markdown: string, base: string, plan?: PlanApproval): string {
  const md: Markdown = extend(new MarkdownIt({ html: true, linkify: true }));
  const withDrawings = markdown.replace(/\{%\s*drawing\s+"([^"]+)"(?:\s*,\s*"([^"]*)")?(?:\s*,\s*(\d+))?\s*%\}/g, (_, file: string, caption = "", step?: string) =>
    drawing(fs.readFileSync(path.resolve(base, file), "utf8"), caption, step ? Number(step) : Infinity, file));
  const env = { base };
  if (!plan) return md.render(withDrawings, env);

  // Requirement: DOC-PLAN-1 Explicit Description approval unlocks Implementation
  // A keyed plan SHALL open on Description, and Implementation content SHALL NOT appear in its preview until
  // Description is approved. Writing a section or opening a tab is not an approval. Untabbed documents are unchanged.
  // Relied on: DOC-PLAN-1 writing Implementation does not unlock it without Description approval
  // Relied on: DOC-PLAN-1 approving Description unlocks Implementation without approving it
  // Relied on: DOC-PLAN-1 an example in a code fence is not a written implementation
  // Relied on: DOC-PLAN-1 green checks mean explicit approval and cannot skip stages
  const tokens = md.parse(withDrawings, env);
  const at = tokens.findIndex((t, i) => t.type === "heading_open" && t.tag === "h2" && t.level === 0
    && /^(?:implementation|==implementation==)$/i.test(tokens[i + 1].content));
  const description = at < 0 ? tokens : tokens.slice(0, at);
  const proposal = at < 0 ? [] : tokens.slice(at);
  const hasProposal = proposal.some((t) => t.type === "paragraph_open" || t.type === "table_open");
  if ((plan.description || hasProposal) && !description.some((t) => t.type === "paragraph_open" || t.type === "table_open"))
    throw new Error("Write the plan description before approving it or proposing implementation.");
  if (plan.implementation && !plan.description) throw new Error("Approve Description before approving Implementation.");
  if (plan.implementation && !hasProposal) throw new Error("Write Implementation before approving it.");
  const [descriptionCircle, implementationCircle] = [plan.description, plan.implementation].map((approved) =>
    `<span class="plan-stage${approved ? " approved" : ""}" aria-hidden="true">${approved ? "✓" : ""}</span>`);
  return `<div class="plan-tabs" role="tablist" aria-label="Plan views" data-plan-tabs>
<button type="button" role="tab" id="tab-description" aria-controls="plan-description" aria-selected="true" tabindex="0" aria-label="Description, ${plan.description ? "approved" : "not approved"}">${descriptionCircle}Description</button>
<button type="button" role="tab" id="tab-implementation" aria-controls="plan-implementation" aria-selected="false" tabindex="-1" aria-label="Implementation, ${!plan.description ? "locked" : plan.implementation ? "approved" : "not approved"}"${plan.description ? "" : " disabled"}>${implementationCircle}Implementation</button>
</div>
<section id="plan-description" role="tabpanel" aria-labelledby="tab-description" tabindex="0">
${md.renderer.render(description, md.options, env)}</section>
<section id="plan-implementation" role="tabpanel" aria-labelledby="tab-implementation" tabindex="0" hidden>
${plan.description ? hasProposal ? md.renderer.render(proposal, md.options, env) : "<p>Implementation has not been written yet.</p>" : ""}
</section>`;
}

/** The whole page. `title` is the tab's title; the Markdown's own first heading is its heading. */
export function renderPage(markdown: string, opts: {
  base: string;
  title?: string;
  store?: string;
  book?: {
    start: string;
    pages: readonly { id: string; title: string; html: string; subpage?: boolean; nav?: boolean }[];
    subViews?: readonly SidebarSubView[];
  };
}): string {
  const t = layout();
  const filters = between(t, '<svg class="filters"', "</svg>");
  const { data, rest } = frontMatter(markdown);
  const switchable = data.appearance !== "sketchbook-light";
  const look = switchable ? between(t, '<details class="look">', "</details>") : "";
  const title = opts.title ?? (data.title ? String(data.title) : undefined) ?? /^#\s+(.+)$/m.exec(rest)?.[1] ?? "Document";
  const js = (f: string) => fs.readFileSync(path.join(pkg, "js", f), "utf8");
  const approval = data.approvals !== null && typeof data.approvals === "object" ? data.approvals : {};
  const plan = typeof data.key === "string" && /^M[A-Z]{2}\d{3}$/.test(data.key) ? {
    description: "description" in approval && approval.description === true,
    implementation: "implementation" in approval && approval.implementation === true,
  } : undefined;
  const oldHeading = plan && !data.title ? /^\s*# +([^\r\n]+)(?:\r?\n|$)/.exec(rest) : null;
  const book = opts.book;
  const main = book ? "" : renderMarkdown(oldHeading ? rest.slice(oldHeading[0].length) : rest, opts.base, plan);
  const includes = (marker: string) => book ? book.pages.some(({ html }) => html.includes(marker)) : main.includes(marker);
  const hasPrototype = includes("data-prototype");
  const hasTerminal = includes('class="terminal-preview"');
  const hasChip = includes('class="terminal-chip"');
  const hasSkills = includes("data-skills-catalogue") || includes("data-skill-doc");
  const contents = data.sidebar === "contents" && /<h[23]>/.test(main);
  const subByOverview = new Map((book?.subViews ?? []).map((v) => [v.overviewHref, v]));
  const side = book ? renderSidebar([{
    heading: "Specifications",
    items: book.pages.filter((p) => p.nav !== false).map(({ id, title, subpage }) => {
      const href = `#${id}`;
      const subView = subByOverview.get(href);
      return { href, title, subpage, current: !subView && id === book.start, subView };
    }),
  }], { label: "Specifications" }) : "";
  const scrim = book?.subViews?.length ? '<div class="scrim" aria-hidden="true"></div>' : "";
  const menu = book ? between(t, '<button class="menu', "</button>").replace('aria-label="Menu"', 'aria-label="Specifications"') : "";
  const wrapped = book || contents;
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
${hasTerminal ? `<style>${fs.readFileSync(path.join(import.meta.dirname, "terminal.css"), "utf8")}</style>` : ""}
${hasChip ? `<style>${terminalChipCss()}</style>` : ""}
${switchable ? `<script>${js("appearance-early.js")}</script>` : ""}
</head>
<body class="dots">
${filters}
${switchable || menu ? `<header class="top${switchable ? "" : " mobile-sections"}">${menu}${look}</header>` : ""}
${wrapped ? `<div class="wrap ${book ? "with-sections" : "with-contents"}">${scrim}${side}` : ""}
${book
  ? `<main class="spec-book">${book.pages.map(({ id, html }) => `<div class="spec-sheet${id === book.start ? " start" : ""}">${html}</div>`).join("")}</main>`
  : `<main>${header(oldHeading ? { ...data, title: oldHeading[1] } : data)}\n${main}</main>
${contents ? '<nav class="toc" aria-label="On this page"><h2>On this page</h2><!--toc--></nav>' : ""}`}
${wrapped ? "</div>" : ""}
<script>${js("appearance.js")}</script>${hasPrototype ? `\n<script>${js("prototype.js")}</script>` : ""}${hasSkills ? `\n<script>${js("skills.js")}</script>` : ""}
${plan?.description ? `<script>${js("plan-tabs.js")}</script>` : ""}
</body>
</html>
`;
  return book ? page : shape(page);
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
