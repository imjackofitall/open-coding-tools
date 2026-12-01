// Checks every quote under "The respect between chefs" on Chefs I admire (docs/chefs/index.md)
// against the pages it names, word for word. A paragraph with links names the sources; each quote
// after it, up to the next paragraph with links, must appear in every one of those pages' text.
// Only typography is forgiven: curly and straight quotes, and line breaks. Needs the network.
//   node docs/scripts/quotes.js
import fs from "node:fs";
import path from "node:path";

const file = path.resolve(import.meta.dirname, "../chefs/index.md");
const SECTION = "## The respect between chefs";

/** Each quote in the section with the source pages named before it. */
function quotesIn(markdown) {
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

const quotes = quotesIn(fs.readFileSync(file, "utf8"));
if (!quotes.length) throw new Error("no quotes found under The respect between chefs");
const pages = new Map();
for (const url of new Set(quotes.flatMap((q) => q.sources))) {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (open-coding-tools quote check)" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}; the source cannot be read, so nothing is checked`);
  pages.set(url, words(await res.text()));
}

let bad = 0;
for (const { quote, sources } of quotes) {
  const said = words(quote).trim();
  if (!sources.length) { bad++; console.log(`no source named: "${said}"`); continue; }
  for (const url of sources) {
    const ok = pages.get(url).includes(said);
    if (!ok) bad++;
    console.log(`${ok ? "ok  " : "FAIL"} "${said.length > 60 ? `${said.slice(0, 57)}...` : said}" in ${url}`);
  }
}
console.log(bad ? `${bad} quote and source pairs do not match` : `ok: ${quotes.length} quotes match their named sources word for word`);
process.exit(bad ? 1 : 0);
