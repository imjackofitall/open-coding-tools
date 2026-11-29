// @open-coding-tools/design for Eleventy: the three-scheme documentation look (Sketchbook, Blue,
// Clean), diagrams drawn at build time by Pele, headings with anchors and an "On this page" list,
// the glossary, and each page's Markdown published beside it for agents.
//
//   import design from "@open-coding-tools/design/eleventy";
//   config.addPlugin(design, { title, label, store, sections, twins: true, base: import.meta.dirname });
//
// Pages use the layout "design.njk". `sections` is [{ id, name }]; a page joins one with `section`
// and sorts by `order`. `base` is the folder `{% chart %}` paths are read from.
import fs from "node:fs";
import path from "node:path";
import { PeleError, render } from "pele";
import { parseGlossary } from "../js/glossary-parse.js";

const here = import.meta.dirname;
const pkg = path.resolve(here, "..");
const RENDER = { limit: 1_000_000, outputLimit: 8_000_000, maxEdges: 10_000 };
// The drawing width inside a diagram card in the text column (44rem less the card's padding).
const COLUMN = 660;

const slug = (s) => s.replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/gi, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

let diagrams = 0;
/** A Mermaid source as an SVG figure. A diagram Pele cannot draw fails the build.
 *  Wider than the column, Pele lays it out again to fit (top to bottom, wrapped labels). Its full
 *  width goes on the figure as --natural, so the page never draws it below 80% of that size: what
 *  still does not fit, a big statechart or any diagram on a phone, scrolls sideways instead. */
export function diagram(source, caption = "") {
  const id = `d${++diagrams}`;
  let result;
  try {
    result = render(source.trim(), { ...RENDER, idPrefix: id });
    if (result.width > COLUMN) {
      // Kept only when narrower and nothing was dropped: a chart squeezed to fit can leave out axis labels.
      const fitted = render(source.trim(), { ...RENDER, idPrefix: id, maxWidth: COLUMN, directionBreakpoint: Infinity });
      const texts = (r) => r.svg.split("<text").length;
      if (fitted.width < result.width && texts(fitted) === texts(result)) result = fitted;
    }
  } catch (error) {
    if (!(error instanceof PeleError)) throw error;
    throw new Error(`Diagram ${id} cannot be drawn: ${error.message}`);
  }
  // The drawing scrolls inside its own box, so the figure's frame (Sketchbook's wobbly pen line and
  // its shadow, drawn a little outside the figure) is never clipped. One that scrolls even on a
  // desktop says so: overlay scrollbars give the reader no other sign there is more.
  const natural = Math.ceil(result.width), wide = natural * 0.8 > COLUMN;
  const hint = wide ? `<p class="scroll-hint">Wider than the page: scroll sideways for all of it →</p>` : "";
  return `<figure class="diagram sk${wide ? " wide" : ""}" data-diagram="${id}" style="--natural:${natural}px">${hint}<div class="drawing" tabindex="0">${result.svg}</div>${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`;
}

/** A statechart from pstack's statechart without its Legend: the block `state "Legend" as legend { … }`
 *  and the `class lgN …` lines that colour its entries. */
const withoutLegend = (chart) =>
  chart.replace(/^\s*state "Legend" as legend \{[\s\S]*?^\s*\}\n/m, "").replace(/^\s*class lg\d+ .*\n/gm, "");

// Headings get ids, anchors and an "On this page" entry; tables, callouts and code blocks become
// cards the Sketchbook scheme draws as sketched surfaces (`sk` means nothing in the other schemes).
// Regexes over the Markdown's own HTML, not a parser: fine while pages stay plain.
function shape(page) {
  const from = page.indexOf("<main>"), to = page.indexOf("</main>");
  if (from < 0 || to < 0) return page;
  let html = page.slice(from, to);
  const toc = [], seen = new Map();
  html = html.replace(/<h([23])>(.*?)<\/h\1>/g, (_, level, text) => {
    const base = slug(text) || "section", n = seen.get(base) || 0;
    seen.set(base, n + 1);
    const id = base + (n ? `-${n}` : "");
    toc.push({ level, id, text: text.replace(/<[^>]+>/g, "") });
    return `<h${level} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${text}</h${level}>`;
  });
  html = html
    .replace(/<table>([\s\S]*?)<\/table>/g, '<div class="sk table"><table>$1</table></div>')
    .replace(/<aside class="callout/g, '<aside class="sk callout')
    .replace(/<pre>/g, '<pre class="sk">');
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
  config.addFilter("mdUrl", (url) => (url.endsWith("/") ? `${url}index.md` : url.replace(/\.html$/, ".md")));

  config.amendLibrary("md", (md) => {
    const fence = md.renderer.rules.fence;
    md.renderer.rules.fence = (tokens, i, opts, env, self) =>
      tokens[i].info.trim() === "mermaid" ? diagram(tokens[i].content) : fence(tokens, i, opts, env, self);
  });
  // {% chart "models/<name>/<config>.mmd", "caption" %}: a chart generated from a checked model.
  // The caption names the colours, so the chart's own Legend box is left out: it said the same
  // thing again, in the rule's TLA+ name, and was the widest part of a small chart.
  config.addShortcode("chart", (file, caption) => diagram(withoutLegend(fs.readFileSync(path.join(settings.base, file), "utf8")), caption));
  // {% glossary "glossary/terms.md" %}: the filterable glossary, from its Markdown source.
  config.addShortcode("glossary", (file) => glossaryHtml(parseGlossary(fs.readFileSync(path.join(settings.base, file), "utf8"))));

  config.addTransform("design-shape", (content, out) => (out && out.endsWith(".html") ? shape(content) : content));
  // `--serve` rebuilds when the package itself changes, not only the site.
  config.addWatchTarget(pkg);

  config.on("eleventy.after", ({ results, directories, dir }) => {
    const out = path.resolve(directories?.output ?? dir?.output ?? "_site");
    const assets = path.join(out, "assets", "design");
    for (const folder of ["css", "fonts", "js"]) fs.cpSync(path.join(pkg, folder), path.join(assets, folder), { recursive: true });
    if (!settings.twins) return;
    for (const page of results) {
      if (!page.inputPath.endsWith(".md") || !page.outputPath) continue;
      const twin = page.outputPath.replace(/index\.html$/, "index.md").replace(/\.html$/, ".md");
      fs.mkdirSync(path.dirname(twin), { recursive: true });
      fs.copyFileSync(page.inputPath, twin);
    }
  });
}

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** The glossary as HTML: a filter bar of sources, a search box, then one entry per term. */
function glossaryHtml(entries) {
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
      `<p>${escape(e.definition)}</p>${meta ? `<dl>${meta}</dl>` : ""}</article>`;
  }).join("\n");
  const firsts = new Map();
  for (const e of entries) if (!firsts.has(letterOf(e.term))) firsts.set(letterOf(e.term), slug(e.term));
  const letters = [...firsts].map(([l, id]) => `<a href="#${id}" data-letter="${l}">${l}</a>`).join("");
  return `<div class="glossary"><form class="glossary-filter" role="search" aria-label="Filter the glossary">` +
    `<label class="field"><span class="lbl">Find a term or synonym</span><span class="wrap"><input type="search" name="q" autocomplete="off"></span></label>` +
    `<fieldset><legend>Sources</legend>${chips}</fieldset><p class="glossary-count" aria-live="polite"></p></form>` +
    `<nav class="glossary-letters" aria-label="Terms by first letter">${letters}</nav>` +
    `<div class="glossary-terms">${items}</div></div>`;
}
