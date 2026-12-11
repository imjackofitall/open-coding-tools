import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { shape } from "../packages/design/eleventy/index.js";
import { escapeHtml, frontMatter, header } from "../packages/design/kit/header.ts";
import { body, renderPage } from "../packages/design/kit/page.ts";
import { discoverSkills, renderSkillsCatalogue, renderSkillSheet, skillsSidebarView } from "./skills.ts";

// One folder per component. A folder's README.md is its overview; every other page sits under the nearest README
// above it, so a component's decisions/ folder needs no README of its own.
// Drawings and prototypes sit beside the page that uses them, and every link is a plain relative Markdown link.
const base = import.meta.dirname;
const walk = (dir: string): string[] => readdirSync(join(base, dir), { withFileTypes: true }).flatMap((entry) => {
  const path = dir ? `${dir}/${entry.name}` : entry.name;
  return entry.isDirectory() ? walk(path) : entry.name.endsWith(".md") ? [path] : [];
});
const idOf = (path: string) => `spec-${path === "README.md" ? "README" : path.replace(/\/README\.md$/, "").replace(/\.md$/, "").replaceAll("/", "-")}`;
const pages = walk("").map((path) => {
  const markdown = readFileSync(join(base, path), "utf8");
  const { data, rest } = frontMatter(markdown);
  const folder = dirname(path) === "." ? "" : dirname(path);
  const overview = path === "README.md" || path.endsWith("/README.md");
  return { path, folder, overview, id: idOf(path), title: String(data.title ?? path), data, rest, order: Number(data.order ?? Infinity) };
});
const repo = dirname(base);
const byPagePath = new Map(pages.map((page) => [page.path, page]));
const skillsOverview = byPagePath.get("skills/README.md");
const skillManifest = Array.isArray(skillsOverview?.data.skills) ? skillsOverview.data.skills.map(String) : [];
const liveSkills = discoverSkills(repo, base, skillManifest);
const byPath = new Map<string, { id: string }>(pages.map((page) => [page.path, page]));
for (const skill of liveSkills) byPath.set(skill.specRelPath, { id: skill.id });
const ownerOf = (folder: string): string => byPagePath.has(folder ? `${folder}/README.md` : "README.md") || !folder ? folder : ownerOf(dirname(folder) === "." ? "" : dirname(folder));

// Overviews in order, each followed by the other pages in its folder.
const byOrder = (a: { order: number; path: string }, b: { order: number; path: string }) => a.order - b.order || a.path.localeCompare(b.path);
const overviews = pages.filter((page) => page.overview).sort(byOrder);
const book = overviews.flatMap((owner) => [owner, ...pages.filter((page) => !page.overview && ownerOf(page.folder) === owner.folder).sort(byOrder)]);
const strays = pages.filter((page) => !book.includes(page));
if (strays.length) throw new Error(`no README.md beside ${strays.map((page) => page.path).join(", ")}`);

// A relative link to another specification becomes a jump inside the one-file preview.
const jump = (from: string, url: string) => {
  const [path, anchor] = url.split("#");
  if (!path.endsWith(".md")) return null;
  const target = byPath.get(normalize(join(dirname(from), path)));
  return target ? `#${target.id}${anchor ? `-${anchor}` : ""}` : null;
};
const index = byPagePath.get("README.md")!;
const rewriteRelative = (html: string, fromPath: string, folderFromSpec: string) => html
  // Another specification (or live skill) becomes a jump inside the preview; any other relative link is
  // re-based on the preview file, which sits at the top of specifications/, not in the page's folder.
  .replace(/(<img[^>]* src=")([^"#:]+)"/g, (_, lead, path) => `${lead}${relative(".", join(folderFromSpec, path))}"`)
  .replace(/href="([^"#:]+)(#[^"]*)?"/g, (link, path, anchor = "") => {
    const target = jump(fromPath, path + anchor);
    if (target) return `href="${target}"`;
    return path.startsWith("/") ? link : `href="${relative(".", join(folderFromSpec, path)) || "."}${anchor}"`;
  });
const sheets: { id: string; title: string; html: string; subpage?: boolean; nav?: boolean }[] = book.map((page) => {
  const { mascot, ...metadata } = page.data;
  const home = ownerOf(page.folder);
  const owner = page.overview ? undefined : byPagePath.get(home ? `${home}/README.md` : "README.md");
  const trail = page.path === "README.md" ? "" : `<nav aria-label="Breadcrumb"><ol class="spec-breadcrumbs">
    <li><a href="#${escapeHtml(index.id)}">Specifications</a></li>${owner ? `
    <li><span aria-hidden="true">›</span> <a href="#${escapeHtml(owner.id)}">${escapeHtml(owner.title)}</a></li>` : ""}
    <li aria-current="page"><span aria-hidden="true">›</span> ${escapeHtml(page.title)}</li>
  </ol></nav>`;
  const dir = join(base, page.folder);
  const portrait = typeof mascot === "string" ? readFileSync(join(dir, mascot), "utf8") : "";
  const extra = page.path === "skills/README.md" ? `\n${renderSkillsCatalogue(liveSkills)}` : "";
  const content = rewriteRelative(`${portrait}${header({ ...metadata, title: page.title })}\n${body(page.rest, dir)}${extra}`, page.path, page.folder);
  const toc = '<nav class="toc" aria-label="On this page"><h2>On this page</h2><!--toc--></nav>';
  // Requirement rows are link targets too, prefixed like headings so each stays unique in the one-file preview.
  const html = shape(`<main>${trail}${content}</main>${toc}`, `${page.id}-`)
    .replace(/<tr id="(r-[a-z]+-\d+)"/g, (_, id) => `<tr id="${page.id}-${id}"`)
    .replace("<main>", `<article id="${escapeHtml(page.id)}">`)
    .replace("</main>", "</article>");
  return { id: page.id, title: page.title, html, subpage: !page.overview || page.folder.includes("/") };
});
if (skillsOverview) {
  for (const skill of liveSkills) {
    sheets.push(renderSkillSheet(skill, {
      indexId: index.id,
      ownerId: skillsOverview.id,
      ownerTitle: skillsOverview.title,
      rewriteLinks: (html, s) => rewriteRelative(html, s.specRelPath, relative(base, s.dir)),
    }));
  }
}

// The preview opens on the architecture page. The renderer supplies the look, so pages need not repeat it.
const entry = byPagePath.get("architecture/README.md")!;
const look = "---\nappearance: sketchbook-light\nsidebar: contents\n---\n";
const subViews = skillsOverview ? [skillsSidebarView(liveSkills, skillsOverview.id, skillsOverview.title)] : [];
writeFileSync(join(base, "index.html"), renderPage(look + entry.rest, { base: join(base, entry.folder), title: entry.title, book: { start: entry.id, pages: sheets, subViews } }));
console.log(`Rendered ${sheets.length} specifications (${liveSkills.length} live skills) in one preview.`);
// Every relative link must reach a file. A broken link fails the build.
const broken = [
  ...pages.flatMap((page) => [...page.rest.matchAll(/\]\(([^)#\s:]+)(?:#[^)]*)?\)/g)].map((m) => m[1])
    .filter((url) => !url.startsWith("/") && !existsSync(normalize(join(base, page.folder, decodeURI(url)))))
    .map((url) => `${page.path}: ${url}`)),
  ...liveSkills.flatMap((skill) => [...skill.stripped.matchAll(/\]\(([^)#\s:]+)(?:#[^)]*)?\)/g)].map((m) => m[1])
    .filter((url) => !url.startsWith("/") && !existsSync(normalize(join(skill.dir, decodeURI(url)))))
    .map((url) => `${skill.relPath}: ${url}`)),
];
// A jump must land on a heading that exists.
const ids = new Set(sheets.flatMap((sheet) => [...sheet.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])));
for (const sheet of sheets) for (const m of sheet.html.matchAll(/href="#(spec-[^"]+)"/g)) if (!ids.has(m[1])) broken.push(`${sheet.id}: #${m[1]}`);
if (broken.length) { console.error(`Broken links:\n  ${broken.join("\n  ")}`); process.exit(1); }
