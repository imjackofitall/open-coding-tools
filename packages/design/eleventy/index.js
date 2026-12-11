// @open-coding-tools/design for Eleventy: the three-scheme documentation look (Sketchbook, Blue,
// Clean), diagrams drawn at build time by Pele, headings with anchors and an "On this page" list,
// the glossary, and each page's Markdown published beside it for agents.
//
//   import design from "@open-coding-tools/design/eleventy";
//   config.addPlugin(design, { title, label, store, sections, twins: true, base: import.meta.dirname });
//
// Pages use the layout "design.njk". `sections` is [{ id, name }]; a page joins one with `section`
// and sorts by `order`. `base` is the folder `{% drawing %}` and `{% glossary %}` paths are read from.
import fs from "node:fs";
import path from "node:path";
import { PeleError, render } from "pele";
import { parse as parseYaml } from "yaml";
import { parseGlossary } from "../js/glossary-parse.js";
import { agentBadge, asAgent } from "../kit/agents.ts";
import { details, escapeHtml, publishableMarkdown } from "../kit/header.ts";
import { highlightCode } from "../kit/highlight.ts";
import { layers } from "../kit/layers.ts";
import { prototype } from "../kit/prototype.ts";
import { requirements } from "../kit/requirements.ts";
import { sequence } from "../kit/sequence.ts";
import { renderSidebar } from "../kit/sidebar.ts";
import { terminalChipCss } from "../kit/terminal-chip.ts";
import { terminalFigure } from "../kit/terminal-figure.ts";

const here = import.meta.dirname;
// The real path: under --preserve-symlinks `here` runs through node_modules, which Eleventy's watcher ignores.
const pkg = fs.realpathSync(path.resolve(here, ".."));
// Labels wrap at 300px, not Pele's 200 (flowcharts) or 120 (statecharts): at those widths a short
// label such as "Cooks verify their own plates" leaves its last word alone on a second line. Chart
// bars carry their value, so a bar of 0 reads as 0 rather than as a gap.
const RENDER = { limit: 1_000_000, outputLimit: 8_000_000, maxEdges: 10_000,
  config: { flowchart: { wrappingWidth: 300 }, state: { wrappingWidth: 300 }, xyChart: { showDataLabel: true } } };
// The drawing width inside a diagram card in the text column (44rem less the card's padding).
const COLUMN = 660;

const slug = (s) => s.replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/gi, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Requirement: DOCS-BUILD-1 Diagram references are stable and unique within each generated page.
// Scenario: Two clean builds from the same inputs produce byte-identical site trees with no dangling SVG references.
//
// Direct callers compose standalone pages without a render context. Site and fence callers supply their own IDs.
let standaloneDiagrams = 0;

/** A Mermaid source as an SVG figure. A diagram Pele cannot draw fails the build.
 *  Its full width goes on the figure as --natural, so the page draws it at up to 80% of that size to
 *  fit the column. Only one too wide even then is laid out again to fit (top to bottom, labels
 *  wrapped at 100px, which can leave a word on its own line); what still does not fit, a big
 *  statechart or any diagram on a phone, scrolls sideways instead. */
export function diagram(source, caption = "", id = `d${++standaloneDiagrams}`) {
  let result;
  try {
    result = render(source.trim(), { ...RENDER, idPrefix: id });
    if (result.width * 0.8 > COLUMN) {
      // Kept only when narrower and nothing was dropped: a chart squeezed to fit can leave out axis labels.
      const fitted = render(source.trim(), { ...RENDER, idPrefix: id, maxWidth: COLUMN, directionBreakpoint: Infinity });
      const texts = (r) => r.svg.split("<text").length;
      if (fitted.width < result.width && texts(fitted) === texts(result)) result = fitted;
    }
  } catch (error) {
    if (!(error instanceof PeleError)) throw error;
    throw new Error(`Diagram ${id} cannot be drawn: ${error.message}`);
  }
  // Some of Pele's renderers (C4) drop accTitle and accDescr: put them back, so every diagram names itself.
  let svg = result.svg;
  if (!/<title[\s>]/.test(svg)) {
    const said = (key) => source.match(new RegExp(`^\\s*${key}:\\s*(.+)$`, "m"))?.[1].trim();
    const title = said("accTitle"), desc = said("accDescr");
    if (title) svg = svg.replace(/^(<svg[^>]*>)/, `$1<title id="${id}-t">${escape(title)}</title>${desc ? `<desc id="${id}-d">${escape(desc)}</desc>` : ""}`)
      .replace(/^<svg(?![^>]*aria-labelledby)/, `<svg aria-labelledby="${id}-t${desc ? ` ${id}-d` : ""}"`);
  }
  return figure(id, Math.ceil(result.width), svg, caption);
}

// The drawing scrolls inside its own box, so the figure's frame (Sketchbook's wobbly pen line and
// its shadow, drawn a little outside the figure) is never clipped. One that scrolls even on a
// desktop says so: overlay scrollbars give the reader no other sign there is more.
function figure(id, natural, svg, caption) {
  const wide = natural * 0.8 > COLUMN;
  const hint = wide ? `<p class="scroll-hint">Scroll sideways for the rest →</p>` : "";
  return `<figure class="diagram sk${wide ? " wide" : ""}" data-diagram="${id}" style="--natural:${natural}px">${hint}<div class="drawing" tabindex="0">${svg}</div>${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`;
}

/** A drawing made by hand (docs/drawings/**.svg) as a figure, inline so the scheme colours it.
 *  A series is one file: a part between <!--from N--> and <!--/from--> appears from step N on, and
 *  is wrapped in <g class="new"> at step N; one between <!--only N--> and <!--/only--> appears at
 *  step N alone (each step's <title> and <desc>). Markers do not nest. A step whose stage is
 *  smaller sets data-viewbox-N="x y w h" on the root. Ids in the file are made
 *  unique on the page, so one file can be drawn three times in a series. */
export function drawing(source, caption = "", step = Infinity, file = "a drawing", id = `d${++standaloneDiagrams}`) {
  let svg = source.replace(/<!--(from|only) (\d+)-->([\s\S]*?)<!--\/\1-->/g, (_, kind, n, part) =>
    n > step || (kind === "only" && Number(n) !== step) ? "" : kind === "from" && Number(n) === step ? `<g class="new">${part}</g>` : part)
    // No comments, and no blank lines: in a Markdown page a blank line would end the HTML block.
    .replace(/<!--[\s\S]*?-->\s*/g, "").replace(/\n\s*\n/g, "\n").trim();
  // A step can show less of the stage: data-viewbox-N on the root is its viewBox.
  const crop = svg.match(new RegExp(`^<svg[^>]*\\sdata-viewbox-${step}="([^"]+)"`))?.[1];
  if (crop) svg = svg.replace(/\sviewBox="[^"]+"/, ` viewBox="${crop}"`);
  for (const [, name] of svg.matchAll(/\sid="([^"]+)"/g))
    svg = svg.replaceAll(`id="${name}"`, `id="${id}-ref-${name}"`).replaceAll(`#${name})`, `#${id}-ref-${name})`).replaceAll(`href="#${name}"`, `href="#${id}-ref-${name}"`);
  const width = Number(svg.match(/^<svg[^>]*\sviewBox="[\d.-]+ [\d.-]+ ([\d.]+)/)?.[1]);
  if (!width || !/<title>/.test(svg) || !/<desc>/.test(svg))
    throw new Error(`${file} needs to start with <svg viewBox="…">, and hold a <title> and a <desc>${step < Infinity ? ` for step ${step}` : ""}`);
  svg = svg.replace("<title>", `<title id="${id}-t">`).replace("<desc>", `<desc id="${id}-d">`)
    .replace("<svg", `<svg role="img" aria-labelledby="${id}-t ${id}-d"`);
  return figure(id, Math.ceil(width), svg, caption);
}

/** The component library: a fenced code block whose info string names one of these is drawn as a
 *  figure instead of shown as code. `mermaid` covers the standard notations Pele draws (sequence,
 *  C4 container, flowchart, state, swimlane and more); `layers` and `sequence` (a sequence diagram
 *  whose participants are the cast's people and things) are drawn here from YAML; `agent` is an
 *  agent's badge and `doc-meta` a document's header, both from YAML; `prototype` is a working HTML
 *  file at real window sizes, read from the document's folder (`env.base`); `requirements` is a user story
 *  with its requirements folded behind short IDs, each status found from the repository's tests. A new kind of graphic is
 *  added to this table, never drawn by hand in a page. */
export const components = {
  mermaid: (source, _env, id) => diagram(source, "", id),
  layers: (source, _env, id) => drawing(layers(parseYaml(source)).svg, "", Infinity, "a layers block", id),
  sequence: (source, _env, id) => drawing(sequence(parseYaml(source)).svg, "", Infinity, "a sequence block", id),
  agent: (source) => {
    const agent = asAgent(parseYaml(source));
    if (!agent) throw new Error("an agent block needs a model, like `model: anthropic/claude-opus-5-5`");
    return `<p>${agent.by ? `<span class="agent-role">${escapeHtml(agent.by)}</span>` : ""}${agentBadge(agent)}</p>`;
  },
  "doc-meta": (source) => details(parseYaml(source) ?? {}),
  prototype: (source, env) => prototype(parseYaml(source), env?.base ?? process.cwd()),
  requirements: (source, env) => requirements(parseYaml(source), env?.base ?? process.cwd()),
  terminal: (source, env) => terminalFigure(parseYaml(source), env?.base ?? path.dirname(env?.page?.inputPath ?? ".")),
};

/** `==word==`: Sketchbook's highlighter swipe on the one word a heading turns on, lemon by default.
 *  `==mint:word==` picks another pastel (rose, apricot, lemon, mint, sky, lilac) when the heading
 *  names something drawn in that colour nearby. One word, or two at most; never a phrase. */
function swipe(state, silent) {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x3d || src.charCodeAt(pos + 1) !== 0x3d) return false;
  const end = src.indexOf("==", pos + 2);
  if (end <= pos + 2 || /^\s|\s$|\n/.test(src.slice(pos + 2, end))) return false;
  if (!silent) {
    const [, pastel, word] = /^(?:(rose|apricot|lemon|mint|sky|lilac):)?(.+)$/.exec(src.slice(pos + 2, end));
    state.push("swipe_open", "span", 1).attrs = [["class", pastel ? `swipe swipe--${pastel}` : "swipe"]];
    state.push("text", "", 0).content = word;
    state.push("swipe_close", "span", -1);
  }
  state.pos = end + 2;
  return true;
}

// A legend: a paragraph straight after a diagram that explains its colours, arrows or bands ("Each band
// is a lane", "Blue is yours", "A grey dotted arrow is an answer"). A diagram says what each part means
// in its own labels, so the build refuses one and says what to do instead.
const DIAGRAMS = new Set(["mermaid", "layers", "sequence"]);
const LEGEND = /\beach (?:band|box|colour|color|arrow|line|lane|layer|column|row) (?:is|means|shows)\b|\b(?:red|blue|tan|teal|grey|gray|green|mint|sky|lilac|apricot|pink|purple|yellow|lemon|orange)\b[^.]{0,40}?\b(?:is|are|means|marks)\b|\b(?:dotted|dashed|solid) (?:arrow|line)s? (?:is|are|means)\b/i;
function noLegends(state) {
  const t = state.tokens;
  for (let i = 0; i < t.length - 2; i++) {
    const diagram = (t[i].type === "fence" && DIAGRAMS.has(t[i].info.trim())) || (t[i].type === "html_block" && /<figure class="diagram/.test(t[i].content));
    if (!diagram || t[i + 1].type !== "paragraph_open") continue;
    const said = t[i + 2].content.split(/(?<=\.)\s+/).find((s) => LEGEND.test(s));
    if (said) throw new Error(`a diagram is followed by a legend: "${said}". Delete it, and put what each part means in the diagram's own labels.`);
  }
}

/** The library's Markdown, for the docs site and `jstack doc` alike: component blocks drawn, swipes,
 *  and no legend after a diagram. */
export function extend(md) {
  md.renderer.rules.fence = (tokens, i, _opts, env) => {
    const info = tokens[i].info.trim();
    const custom = components[info]?.(tokens[i].content, env, `d-block-${i}`);
    if (custom !== undefined) return custom;
    const lang = info.split(/\s+/)[0] ?? "";
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
    return `<pre><code${cls}>${highlightCode(tokens[i].content, lang)}</code></pre>\n`;
  };
  md.inline.ruler.before("emphasis", "swipe", swipe);
  md.core.ruler.push("no-legends", noLegends);
  return md;
}

// Headings get ids, anchors and an "On this page" entry; tables, callouts and code blocks become
// cards the Sketchbook scheme draws as sketched surfaces (`sk` means nothing in the other schemes).
// Regexes over the Markdown's own HTML, not a parser: fine while pages stay plain.
export function shape(page, headingPrefix = "") {
  const from = page.indexOf("<main>"), to = page.indexOf("</main>");
  if (from < 0 || to < 0) return page;
  let html = page.slice(from, to);
  const toc = [], seen = new Map();
  html = html.replace(/<h([23])>(.*?)<\/h\1>/g, (_, level, text) => {
    const base = slug(text) || "section", n = seen.get(base) || 0;
    seen.set(base, n + 1);
    const id = headingPrefix + base + (n ? `-${n}` : "");
    toc.push({ level, id, text: text.replace(/<[^>]+>/g, "") });
    return `<h${level} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a>${text}</h${level}>`;
  });
  // Inline code. A path (`docs/drawings/`, `.git/worktrees/<station>`) may wrap after each slash
  // (browsers will not break there on their own), so it fits a table cell or a phone without breaking
  // inside a name. Any other short piece (a name, a flag, `<!--from 2-->`) stays on one line: a
  // browser would otherwise break it after any hyphen (`f-` / `chef`). Code blocks keep theirs.
  const SHORT = 28;
  const isPath = (text) => /\/[^/]/.test(text) && !/\s/.test(text) && !text.startsWith("&lt;");
  html = html.split(/(<pre[\s\S]*?<\/pre>)/).map((part, i) =>
    i % 2 ? part : part.replace(/<code>([^<]*)<\/code>/g, (_, text) =>
      isPath(text) ? `<code>${text.replace(/\/(?=[^/])/g, "/<wbr>")}</code>`
        : text.replace(/&[a-z#0-9]+;/gi, "x").length <= SHORT ? `<code class="whole">${text}</code>`
        : `<code>${text}</code>`)).join("");
  html = html
    .replace(/<table>([\s\S]*?)<\/table>/g, '<div class="sk table"><table>$1</table></div>')
    .replace(/<aside class="callout/g, '<aside class="sk callout')
    .replace(/<pre>/g, '<pre class="sk">')
    .replace(/<pre class="sk"><code/g, '<pre class="sk"><code tabindex="0"'); // the code may scroll sideways, so a keyboard can reach it
  // The glossary lists every term on the right instead of the page's headings.
  const terms = [...html.matchAll(/<article class="term" id="([^"]+)"[^>]*><h3 class="term-name">([^<]+?) <span/g)];
  if (terms.length) toc.splice(0, toc.length, ...terms.map(([, id, text]) => ({ level: "term", id, text })));
  const list = toc.map((t) => `<li class="toc-${t.level}"><a href="#${t.id}">${t.text}</a></li>`).join("");
  const shaped = page.slice(0, from) + html + page.slice(to);
  // A page with no headings has nothing on it to jump to: drop the empty "On this page".
  return toc.length ? shaped.replace("<!--toc-->", `<ul>${list}</ul>`) : shaped.replace(/<nav class="toc"[\s\S]*?<\/nav>/, "");
}

export default function design(config, options = {}) {
  const settings = { title: "Docs", label: "", store: "design", sections: [], twins: false, base: process.cwd(), ...options };
  config.addGlobalData("design", settings);
  config.addGlobalData("layout", "design.njk");
  config.addTemplate("_includes/design.njk", fs.readFileSync(path.join(here, "layout.njk"), "utf8"));

  config.addCollection("pages", (c) => c.getAll().filter((p) => p.data.section).sort((a, b) => (a.data.order ?? 99) - (b.data.order ?? 99)));
  config.addFilter("inSection", (pages, id) => pages.filter((p) => p.data.section === id));
  config.addFilter("renderDocsSidebar", (allPages, sections, currentUrl, currentParent) => {
    const sidebarSections = [];
    for (const s of sections) {
      const inSection = allPages.filter((p) => p.data.section === s.id);
      if (!inSection.length) continue;
      const groupedParents = new Map();
      for (const p of inSection) {
        if (!Array.isArray(p.data.groups) || !p.data.groups.length) continue;
        const allowed = new Set(p.data.groups.map((g) => g.id));
        const children = inSection.filter((c) => c.data.parent === p.url);
        for (const c of children) {
          if (!c.data.group || !allowed.has(c.data.group)) {
            throw new Error(`${c.inputPath}: missing or unknown group "${c.data.group ?? ""}" for parent ${p.url} (expected one of: ${[...allowed].join(", ")})`);
          }
        }
        const label = p.data.nav || p.data.title;
        groupedParents.set(p.url, {
          id: slug(label),
          label,
          overviewHref: p.url,
          overviewTitle: p.data.overviewTitle || `${label} overview`,
          overviewCurrent: p.url === currentUrl,
          active: p.url === currentUrl || currentParent === p.url,
          groups: p.data.groups.map((g) => ({
            name: g.name,
            items: children.filter((c) => c.data.group === g.id).map((c) => {
              const title = c.data.nav || c.data.title;
              return { href: c.url, title, slug: slug(title), current: c.url === currentUrl };
            }),
          })),
        });
      }
      const items = [];
      for (const p of inSection) {
        if (p.data.parent && groupedParents.has(p.data.parent)) continue;
        if (p.data.parent && currentUrl !== p.data.parent && currentParent !== p.data.parent) continue;
        const subView = groupedParents.get(p.url);
        items.push({
          href: p.url,
          title: p.data.nav || p.data.title,
          subpage: Boolean(p.data.parent),
          current: !subView && p.url === currentUrl,
          subView,
        });
      }
      sidebarSections.push({ heading: s.name, items });
    }
    return renderSidebar(sidebarSections, { label: "Sections" });
  });
  config.addFilter("mdUrl", (url) => (url.endsWith("/") ? `${url}index.md` : url.replace(/\.html$/, ".md")));

  // One-line Markdown (a page's summary, a glossary definition): `code`, *emphasis* and links render
  // as they do in the page, with the site's own Markdown settings.
  let markdown;
  const inline = (text) => (markdown ? markdown.renderInline(String(text)) : escape(text));
  config.addFilter("inlineMarkdown", inline);
  config.amendLibrary("md", (md) => {
    markdown = extend(md);
  });
  // {% drawing "drawings/<page>/<name>.svg", "caption", step %}: a drawing made by hand; the
  // caption and the step (of a series, from 1) may be left out.
  // Eleventy supplies a fresh template context for each render, including a watch rebuild.
  const drawingCounts = new WeakMap();
  config.addShortcode("drawing", function (file, caption, step) {
    const i = drawingCounts.get(this.ctx) ?? 0;
    drawingCounts.set(this.ctx, i + 1);
    return drawing(fs.readFileSync(path.join(settings.base, file), "utf8"), caption || "", step || Infinity, file, `d-drawing-${i}`);
  });
  // {% dog "pose", "class" %}: the site's mascot (`mascot.path` + pose + ".svg") as decoration: no
  // alt text, no tab stop, and left out of the Markdown twin. Nothing when the site has no mascot.
  const dog = (pose, extra) => (settings.mascot && pose
    ? `<img class="dog${extra ? ` ${escape(extra)}` : ""}" data-pose="${escape(pose)}" src="${escape(settings.mascot.path)}${escape(pose)}.svg" alt="">` : "");
  config.addShortcode("dog", dog);
  // A page's Markdown twin, for agents: a drawing there is its title and description in words, and
  // a dog is left out. One shown as an example ({% raw %}…) stays as it is.
  const twinOf = (md) => md.replace(/(\{% raw %\})?\{%\s*drawing\s+"([^"]+)"([^%]*)%\}/g, (all, raw, file, rest) => {
    if (raw) return all;
    const svg = drawing(fs.readFileSync(path.join(settings.base, file), "utf8"), "", Number(rest.match(/(\d+)\s*$/)?.[1]) || Infinity, file, "d-twin");
    return `*A drawing. ${svg.match(/<title[^>]*>([^<]*)/)[1]}: ${svg.match(/<desc[^>]*>([^<]*)/)[1]}*`;
  }).replace(/\{%\s*dog\s[^%]*%\}[ \t]*/g, "").replace(/\{% raw %\}|\{% endraw %\}/g, "");
  // {% glossary "glossary/terms.md", "pose" %}: the filterable glossary, from its Markdown source.
  // The pose, if given, is the dog beside the line a search that matches nothing shows.
  config.addShortcode("glossary", (file, pose) => glossaryHtml(parseGlossary(fs.readFileSync(path.join(settings.base, file), "utf8")), inline, dog(pose)));

  config.addTransform("design-shape", (content, out) => {
    if (!out?.endsWith(".html")) return content;
    const html = content.includes('class="terminal-chip"')
      ? content.replace("</head>", () => `<style>${terminalChipCss()}</style>\n</head>`)
      : content;
    return shape(html);
  });
  // `--serve` rebuilds when the package itself changes, not only the site. Relative, not absolute: once any
  // watch target starts with `../` (docs copies ../jstack/mascot), Eleventy 3 rebases every target onto `../`
  // and turns an absolute path into `docs/Users/...`, which matches nothing.
  config.addWatchTarget(path.relative(process.cwd(), pkg));
  // Eleventy 3.1 reports rebased watch events without undoing the rebase, so they miss the template cache keys.
  if (/^(serve|watch)$/.test(process.env.ELEVENTY_RUN_MODE)) config.setUseTemplateCache(false);

  config.on("eleventy.after", ({ results, directories, dir }) => {
    const out = path.resolve(directories?.output ?? dir?.output ?? "_site");
    const assets = path.join(out, "assets", "design");
    for (const folder of ["css", "fonts", "js"]) fs.cpSync(path.join(pkg, folder), path.join(assets, folder), { recursive: true });
    fs.copyFileSync(path.join(pkg, "kit", "terminal.css"), path.join(assets, "css", "terminal.css"));
    if (!settings.twins) return;
    for (const page of results) {
      if (!page.inputPath.endsWith(".md") || !page.outputPath) continue;
      const twin = page.outputPath.replace(/index\.html$/, "index.md").replace(/\.html$/, ".md");
      fs.mkdirSync(path.dirname(twin), { recursive: true });
      fs.writeFileSync(twin, twinOf(publishableMarkdown(fs.readFileSync(page.inputPath, "utf8"))));
    }
  });
}

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** The glossary as HTML: a filter bar of sources, a search box, then one entry per term, and a
 *  line (with `dog`, if any) shown only when a search matches nothing. `inline` renders a
 *  definition's one-line Markdown. */
function glossaryHtml(entries, inline, dog) {
  const sources = [...new Set(entries.map((e) => e.source))];
  const chips = sources.map((s) => `<label class="pill"><input type="checkbox" name="source" value="${escape(s)}" checked> ${escape(s)}</label>`).join("");
  const letterOf = (term) => (/[a-z]/i.test(term[0]) ? term[0].toUpperCase() : "#");
  const items = entries.map((e) => {
    const names = [e.term, ...e.synonyms, e.kitchen].filter(Boolean).join(" | ").toLowerCase();
    const meta = [
      e.kitchen && e.kitchen !== e.term ? `<dt>Kitchen</dt><dd>${escape(e.kitchen)}</dd>` : "",
      e.synonyms.length ? `<dt>Also</dt><dd>${e.synonyms.map(escape).join(", ")}</dd>` : "",
    ].join("");
    return `<article class="term" id="${slug(e.term)}" data-source="${escape(e.source)}" data-letter="${letterOf(e.term)}" data-names="${escape(names)}">` +
      `<h3 class="term-name">${escape(e.term)} <span class="source">${escape(e.source)}</span></h3>` +
      `<p>${inline(e.definition)}</p>${meta ? `<dl>${meta}</dl>` : ""}</article>`;
  }).join("\n");
  const firsts = new Map();
  for (const e of entries) if (!firsts.has(letterOf(e.term))) firsts.set(letterOf(e.term), slug(e.term));
  const letters = [...firsts].map(([l, id]) => `<a href="#${id}" data-letter="${l}">${l}</a>`).join("");
  return `<div class="glossary"><form class="glossary-filter" role="search" aria-label="Filter the glossary">` +
    `<label class="field"><span class="lbl">Find a term or synonym</span><span class="wrap"><input type="search" name="q" autocomplete="off"></span></label>` +
    `<fieldset><legend>Sources</legend>${chips}</fieldset><p class="glossary-count" aria-live="polite"></p></form>` +
    `<nav class="glossary-letters" aria-label="Terms by first letter">${letters}</nav>` +
    `<div class="glossary-terms">${items}</div>` +
    `<p class="glossary-none" hidden>${dog}<span>No term matches that. Try a shorter word, or tick every source.</span></p></div>`;
}
