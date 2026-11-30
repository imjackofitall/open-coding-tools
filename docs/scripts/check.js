// Checks the built site in _site/:
//   - every internal link and asset resolves to a built file
//   - nothing the page loads (scripts, styles, images, fonts) comes from another origin
//   - every diagram figure holds an SVG
//   - every page has its Markdown twin for agents
import fs from "node:fs";
import path from "node:path";

const site = path.resolve(import.meta.dirname, "../_site");
const errors = [];
const pages = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".html")) pages.push(full);
  }
};
walk(site);

const resolves = (from, ref) => {
  const target = ref.split("#")[0].split("?")[0];
  if (!target) return true;
  const file = target.startsWith("/") ? path.join(site, target) : path.join(path.dirname(from), target);
  return fs.existsSync(file.endsWith("/") ? path.join(file, "index.html") : file)
    || fs.existsSync(path.join(file, "index.html"));
};

// A class on a diagram node: a role (docs/colours.json), a statechart hue or mark, or a modifier.
const roles = Object.keys(JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../colours.json"), "utf8")));
const known = new Set([...roles, "blue", "teal", "orange", "purple", "pink", "tan", "breaks", "mayBreak", "bugPath", "repeats", "new"]);

let diagrams = 0;
for (const page of pages) {
  const html = fs.readFileSync(page, "utf8");
  const rel = path.relative(site, page);
  for (const [, tag, attr, ref] of html.matchAll(/<(a|link|script|img|source|iframe)\b[^>]*?\b(href|src)="([^"]+)"/g)) {
    if (/^(mailto:|tel:)/.test(ref)) continue;
    if (/^(https?:)?\/\//.test(ref)) {
      if (tag !== "a") errors.push(`${rel}: <${tag} ${attr}> loads from another origin: ${ref}`);
      continue;
    }
    if (!resolves(page, ref)) errors.push(`${rel}: broken ${tag} ${attr}="${ref}"`);
  }
  if (/url\(\s*["']?(https?:)?\/\//.test(html)) errors.push(`${rel}: a CSS url() loads from another origin`);
  for (const [, figure] of html.matchAll(/<figure class="diagram[^"]*"[^>]*>([\s\S]*?)<\/figure>/g)) {
    diagrams++;
    if (!figure.includes("<svg")) errors.push(`${rel}: a diagram figure has no SVG`);
    if (!figure.includes("<title id=")) errors.push(`${rel}: a diagram has no accTitle`);
    for (const [, name] of figure.matchAll(/data-icon="([^"]+)"[^>]*>\s*<\/svg>/g))
      errors.push(`${rel}: no drawing for icon "${name}" (packages/design/eleventy/icons.js)`);
    for (const [, cls] of figure.matchAll(/class="pele-node ([^"]*)"/g))
      for (const c of cls.split(" ").filter((c) => c && !c.startsWith("pele-") && !known.has(c)))
        errors.push(`${rel}: diagram class "${c}" is not in docs/colours.json`);
  }
  const twin = page.replace(/\.html$/, ".md");
  if (!fs.existsSync(twin)) errors.push(`${rel}: no Markdown twin at ${path.relative(site, twin)}`);
}

const styles = [];
const findCss = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findCss(full);
    else if (entry.name.endsWith(".css")) styles.push(full);
  }
};
findCss(path.join(site, "assets"));
for (const css of styles) {
  if (/url\(\s*["']?(https?:)?\/\/|@import\s+["']?(https?:)?\/\//.test(fs.readFileSync(css, "utf8")))
    errors.push(`${path.relative(site, css)}: loads from another origin`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`ok: ${pages.length} pages, ${diagrams} diagrams, every link resolves, nothing loads from another origin`);
