import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { shape } from "../packages/design/eleventy/index.js";
import { escapeHtml, frontMatter } from "../packages/design/kit/header.ts";
import { body } from "../packages/design/kit/page.ts";
import type { SidebarSubView } from "../packages/design/kit/sidebar.ts";

export type BundleEntry = { name: string; kind: "file" | "dir"; count?: number; children?: string[] };

export type SkillRecord = {
  id: string;
  group: "jstack";
  homeLabel: string;
  name: string;
  title: string;
  hasH1: boolean;
  file: string;
  dir: string;
  relPath: string;
  specRelPath: string;
  summary: string;
  manualOnly: boolean;
  duplicateOf: string | null;
  lineCount: number;
  wordCount: number;
  bundle: BundleEntry[];
  stripped: string;
  raw: string;
};

const BUNDLE_DIRS: Record<string, true> = { assets: true, example: true, scripts: true, playbooks: true, references: true };

function readBundle(dir: string, dirsOnly: boolean): BundleEntry[] {
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && entry.name !== "SKILL.md")
    .filter((entry) => entry.isDirectory()
      ? Boolean(BUNDLE_DIRS[entry.name])
      : !dirsOnly && /\.(md|txt|sh|swift|html)$/.test(entry.name))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const list: BundleEntry[] = [{ name: "SKILL.md", kind: "file" }];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const children = readdirSync(join(dir, entry.name)).filter((n) => !n.startsWith(".")).sort();
      list.push({ name: `${entry.name}/`, kind: "dir", count: children.length, children: children.slice(0, 12) });
    } else {
      list.push({ name: entry.name, kind: "file" });
    }
  }
  return list;
}

/** Reads every specified SKILL.md bundle in deterministic order by title. */
export function discoverSkills(
  repoRoot: string,
  specBase = join(repoRoot, "specifications"),
  manifest: readonly string[] = [],
): SkillRecord[] {
  const skills: SkillRecord[] = [];
  const seenContent = new Map<string, string>();
  const usedIds = new Set<string>();

  for (const entry of manifest) {
    const relPath = entry.replaceAll("\\", "/");
    const file = join(repoRoot, relPath);
    if (!existsSync(file)) throw new Error(`Missing skill listed in specifications/skills/README.md: ${relPath}`);
    const dir = join(file, "..");
    const specRelPath = relative(specBase, file).replaceAll("\\", "/");
    const raw = readFileSync(file, "utf8");
    const { data, rest } = frontMatter(raw);
    const name = String(data.name ?? basename(dir));
    const h1 = /^\s*#\s+(.+?)\s*(?:\r?\n|$)/.exec(rest);
    const title = h1 ? h1[1].trim() : name;
    const stripped = h1 ? rest.slice(h1[0].length) : rest;
    const duplicateOf = seenContent.get(raw) ?? null;
    if (!duplicateOf) seenContent.set(raw, relPath);

    const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    let id = `spec-skills-${baseSlug}`;
    let suffix = 2;
    while (usedIds.has(id)) id = `spec-skills-${baseSlug}-${suffix++}`;
    usedIds.add(id);

    const parts = relPath.split("/");
    const homeLabel = parts.length > 2 ? parts.slice(0, -2).join("/") : parts[0];
    const isSingle = parts.length <= 3 && !relPath.includes("/skills/");

    skills.push({
      id,
      group: "jstack",
      homeLabel,
      name,
      title,
      hasH1: Boolean(h1),
      file,
      dir,
      relPath,
      specRelPath,
      summary: String(data.description ?? "").trim(),
      manualOnly: data["disable-model-invocation"] === true,
      duplicateOf,
      lineCount: raw.split(/\r?\n/).length,
      wordCount: rest.trim().split(/\s+/).filter(Boolean).length,
      bundle: readBundle(dir, isSingle),
      stripped,
      raw,
    });
  }
  return skills.sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }) || a.name.localeCompare(b.name));
}

function renderCard(skill: SkillRecord): string {
  const extraDirs = skill.bundle.filter((entry) => entry.kind === "dir");
  const footNote = extraDirs.length
    ? extraDirs.map((dir) => `${dir.name} (${dir.count})`).join(", ")
    : `${skill.lineCount} lines`;
  const searchBlob = `${skill.title} ${skill.name} ${skill.summary} ${skill.relPath}`.toLowerCase();
  return `<a class="sk skill-card" href="#${escapeHtml(skill.id)}" data-group="${skill.group}" data-manual="${skill.manualOnly}" data-search="${escapeHtml(searchBlob)}">
    <div class="skill-card-top">
      <span class="skill-card-title">${escapeHtml(skill.title)}</span>
      <span class="skill-card-badges">
        <span class="skill-pill ${skill.manualOnly ? "manual" : "auto"}">${skill.manualOnly ? "Manual only" : "Auto + /"}</span>${skill.duplicateOf ? `
        <span class="skill-pill duplicate">Duplicate</span>` : ""}
      </span>
    </div>
    <p class="skill-card-desc">${escapeHtml(skill.summary)}</p>
    <div class="skill-card-foot">
      <span>/${escapeHtml(skill.name)}</span>
      <span${extraDirs.length ? ' class="skill-bundle-note"' : ""}>${escapeHtml(footNote)}</span>
    </div>
  </a>`;
}

/** Interactive Sketchbook catalogue appended to specifications/skills/README.md. */
export function renderSkillsCatalogue(skills: readonly SkillRecord[]): string {
  const manual = skills.filter((s) => s.manualOnly).length;
  const auto = skills.length - manual;
  const section = skills.length ? `<section class="skills-group" data-skill-group="jstack">
      <div class="skills-group-head">
        <h2>Shipped jstack <span class="swipe">skills</span></h2>
        <span class="skills-group-path"><span class="skills-group-count">${skills.length}</span> skills</span>
      </div>
      <div class="skills-grid">${skills.map(renderCard).join("\n")}</div>
    </section>` : "";

  return `<div data-skills-catalogue>
  <div class="skills-toolbar">
    <div class="skills-search">
      <span class="skills-search-icon" aria-hidden="true">⌕</span>
      <input type="search" placeholder="Filter skills by name, path or trigger…" aria-label="Filter skills">
    </div>
    <div class="skills-filters" role="group" aria-label="Filter by trigger">
      <button type="button" class="skills-filter" data-skill-filter="all" aria-pressed="true">All (${skills.length})</button>
      <button type="button" class="skills-filter" data-skill-filter="auto" aria-pressed="false">Auto + / (${auto})</button>
      <button type="button" class="skills-filter" data-skill-filter="manual" aria-pressed="false">Manual only (${manual})</button>
    </div>
  </div>
  <p class="skills-empty" hidden>No skills match that filter.</p>
  ${section}
</div>`;
}

function renderBundleRail(bundle: readonly BundleEntry[]): string {
  const items = bundle.map((entry) => `<li${entry.name === "SKILL.md" ? ' class="active"' : ""}>${entry.kind === "dir" ? "▸ " : "• "}${escapeHtml(entry.name)}${entry.count != null ? ` (${entry.count})` : ""}${entry.children?.length ? `<ul class="skill-bundle-sub">${entry.children.map((child) => `<li>${escapeHtml(child)}</li>`).join("")}</ul>` : ""}</li>`).join("");
  return `<div class="skill-bundle"><h2>Bundle files</h2><ul class="skill-bundle-tree">${items}</ul></div>`;
}

/** One rendered specification sheet for a live SKILL.md bundle, hidden from the left sidebar. */
export function renderSkillSheet(
  skill: SkillRecord,
  opts: { indexId: string; ownerId: string; ownerTitle: string; rewriteLinks: (html: string, skill: SkillRecord) => string },
): { id: string; title: string; html: string; subpage: boolean; nav: boolean } {
  const trail = `<nav aria-label="Breadcrumb"><ol class="spec-breadcrumbs">
    <li><a href="#${escapeHtml(opts.indexId)}">Specifications</a></li>
    <li><span aria-hidden="true">›</span> <a href="#${escapeHtml(opts.ownerId)}">${escapeHtml(opts.ownerTitle)}</a></li>
    <li aria-current="page"><span aria-hidden="true">›</span> ${escapeHtml(skill.title)}</li>
  </ol></nav>`;
  const notice = skill.duplicateOf
    ? `<p class="skill-notice warn"><strong>Duplicate source:</strong> byte-for-byte identical to <code>${escapeHtml(skill.duplicateOf)}</code>.</p>`
    : "";
  const renderedBody = opts.rewriteLinks(body(skill.stripped, skill.dir), skill);
  const content = `<div class="skill-title-row"><h1>${escapeHtml(skill.title)}</h1><code>/${escapeHtml(skill.name)}</code></div>
${notice}
<div class="skill-meta">
  <div><span class="skill-meta-k">Home</span><span class="skill-meta-v">${escapeHtml(skill.homeLabel)}</span></div>
  <div><span class="skill-meta-k">Trigger</span><span class="skill-meta-v"><span class="skill-pill ${skill.manualOnly ? "manual" : "auto"}">${skill.manualOnly ? "Manual only" : "Auto + /"}</span></span></div>
  <div><span class="skill-meta-k">Source</span><span class="skill-meta-v"><code>${escapeHtml(skill.relPath)}</code></span></div>
</div>
<div class="skill-desc-box"><span class="skill-meta-k">Description seen by the model before loading</span>${escapeHtml(skill.summary)}</div>
<section class="sk skill-doc-card" data-skill-doc>
  <div class="skill-doc-head">
    <span class="skill-doc-meta">SKILL.md · ${skill.lineCount} lines · ${skill.wordCount} words</span>
    <div class="skill-toggle" role="group" aria-label="Document view">
      <button type="button" data-skill-view="rendered" aria-pressed="true">Rendered</button>
      <button type="button" data-skill-view="raw" aria-pressed="false">Raw SKILL.md</button>
    </div>
  </div>
  <div class="skill-rendered">${renderedBody}</div>
  <pre class="skill-raw" hidden><code>${escapeHtml(skill.raw)}</code></pre>
</section>`;
  const toc = '<nav class="toc" aria-label="On this page"><h2>On this page</h2><!--toc--></nav>';
  const shaped = shape(`<main>${trail}${content}</main>${toc}`, `${skill.id}-`)
    .replace("<main>", `<article id="${escapeHtml(skill.id)}" data-nav-owner="${escapeHtml(opts.ownerId)}">`)
    .replace("</main>", "</article>");
  const bundleRail = renderBundleRail(skill.bundle);
  const html = shaped.includes('<nav class="toc"')
    ? shaped.replace('<nav class="toc" aria-label="On this page">', `<nav class="toc" aria-label="On this page">${bundleRail}`)
    : `${shaped}<nav class="toc" aria-label="Skill files">${bundleRail}</nav>`;
  return { id: skill.id, title: skill.title, html, subpage: true, nav: false };
}

/** Builds the shared Skills sidebar sub-view for the specified shipped jstack skills. */
export function skillsSidebarView(skills: readonly SkillRecord[], ownerId: string, ownerTitle: string): SidebarSubView {
  return {
    id: "skills",
    label: ownerTitle,
    overviewHref: `#${ownerId}`,
    overviewTitle: "Skills catalogue",
    groups: [
      {
        name: "Shipped jstack skills",
        items: skills.map((s) => ({
          href: `#${s.id}`,
          title: s.title,
          slug: s.name.toLowerCase(),
        })),
      },
    ],
  };
}
