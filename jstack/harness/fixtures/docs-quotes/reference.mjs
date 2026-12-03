// Checks every quote under "The respect between chefs" on Chefs I admire (docs/chefs/index.md)
// against the pages it names, word for word. A paragraph with links names the sources; each quote
// after it, up to the next paragraph with links, must appear in every one of those pages' text.
// Only typography is forgiven: curly and straight quotes, and line breaks.
// Node and Bun reference for comparing the native quote check against its predecessor.
import fs from "node:fs";
import path from "node:path";

const file = path.resolve(import.meta.dirname, "../../../../docs/chefs/index.md");
const SECTION = "## The respect between chefs";

/** Each quote in the section with the source pages named before it. */
export function quotesIn(markdown) {
  const from = markdown.indexOf(SECTION);
  if (from < 0) throw new Error(`no "${SECTION}" section in docs/chefs/index.md`);
  const rest = markdown.slice(from + SECTION.length);
  const section = rest.slice(0, rest.search(/\n## |$/));
  const found = [];
  let sources = [];
  for (const para of section.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    const links = [...para.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
    if (links.length) sources = links;
    const quotes = para.startsWith(">")
      ? [para.replace(/^>\s?/gm, "").replace(/^\s*"|"\s*$/g, "")]
      : [...para.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    for (const quote of quotes) found.push({ quote, sources });
  }
  return found;
}

const entities = { amp: "&", quot: '"', apos: "'", nbsp: " ", lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', hellip: "…", mdash: "—", ndash: "–" };

/** A page's readable words: no scripts, styles or tags, entities decoded, quotes straightened, one space between words. */
function words(html) {
  return html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, n) => String.fromCodePoint(parseInt(n, hex ? 16 : 10)))
    .replace(/&([a-z]+);/gi, (all, name) => entities[name.toLowerCase()] ?? all)
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ");
}

async function fetchSource(url) {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (open-coding-tools quote check)" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}; the source cannot be read, so nothing is checked`);
  return res.text();
}

/** Compare against raw HTML keyed by source URL, without I/O. */
export function compareQuotes(quotes, captures) {
  const pages = new Map();
  for (const [url, html] of captures) pages.set(url, words(html));
  const lines = [];
  let bad = 0;
  for (const { quote, sources } of quotes) {
    const said = words(quote).trim();
    if (!sources.length) { bad++; lines.push(`no source named: "${said}"`); continue; }
    for (const url of sources) {
      const ok = pages.get(url).includes(said);
      if (!ok) bad++;
      lines.push(`${ok ? "ok  " : "FAIL"} "${said.length > 60 ? `${said.slice(0, 57)}...` : said}" in ${url}`);
    }
  }
  lines.push(bad ? `${bad} quote and source pairs do not match` : `ok: ${quotes.length} quotes match their named sources word for word`);
  return { bad, lines };
}

async function main(args) {
  const [mode, capture, markdown = file] = args;
  if (args.length && (mode !== "--replay" || !capture || args.length > 3)) {
    throw new Error("usage: quotes.js [--replay captures.json [chefs.md]]");
  }
  const quotes = quotesIn(fs.readFileSync(markdown, "utf8"));
  if (!quotes.length) throw new Error("no quotes found under The respect between chefs");
  const saved = capture ? JSON.parse(fs.readFileSync(capture, "utf8")) : null;
  if (capture && (!saved || typeof saved !== "object" || Array.isArray(saved))) {
    throw new Error("replay capture must be a JSON object mapping source URLs to HTML");
  }
  const pages = new Map();
  for (const { sources } of quotes) {
    for (const url of sources) {
      if (pages.has(url)) continue;
      const html = capture ? saved[url] : await fetchSource(url);
      if (typeof html !== "string") throw new Error(`${url}: missing or invalid replay capture; nothing is checked`);
      pages.set(url, html);
    }
  }
  const { bad, lines } = compareQuotes(quotes, pages);
  console.log(lines.join("\n"));
  return bad ? 1 : 0;
}

if (import.meta.main ?? (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
