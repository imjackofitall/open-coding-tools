import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { stringify } from "yaml";
import manifest from "../../package.json" with { type: "json" };
import { ID as cardId } from "../dashboard/core/cards/card.ts";
import { escapeHtml, frontMatter } from "../../packages/design/kit/header.ts";

const kit = new URL("../../packages/design/kit/page.ts", import.meta.url);
const requireKit = createRequire(kit);
type Token = { type: string; tag: string; level: number; content: string; map: [number, number] | null; info: string };
const MarkdownIt = requireKit("markdown-it") as new (options: { html: boolean }) => { parse: (source: string, env: object) => Token[] };
const markdown = new MarkdownIt({ html: true });

const description = {
  paragraph: "In one ==paragraph==",
  problem: "The ==problem==",
  design: "The ==design==",
  changes: "What changes for ==you==",
  changeover: "==Changeover==",
  success: "How we'll ==know== it works",
  outOfScope: "What this ==apricot:doesn't== cover",
  deferred: "What we're deliberately ==not== building yet",
};
const implementation = {
  proposedCards: "Proposed ==cards==",
  toolContract: "The tool ==contract==",
  counted: "What we ==counted==",
  proposedVerifications: "Proposed ==verifications==",
  speedCheck: "The speed ==check==",
};
const implementationHeading = "==Implementation==";

function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown, at: string, fields: string): Record<string, unknown> {
  requireThat(value && typeof value === "object" && !Array.isArray(value), `${at}: expected an object`);
  const allowed = fields.split(" ");
  for (const key of Object.keys(value)) requireThat(allowed.includes(key), `${at}.${key}: not an input field`);
  return value as Record<string, unknown>;
}

function line(value: unknown, at: string): string {
  requireThat(typeof value === "string" && value && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value), `${at}: expected one non-empty line`);
  return value;
}

function block(value: unknown, at: string): string {
  requireThat(typeof value === "string" && value.trim() && !/[\r\x00]/.test(value), `${at}: expected non-empty Markdown with LF line endings`);
  return value.trimEnd();
}

function list(value: unknown, at: string): unknown[] {
  requireThat(Array.isArray(value) && value.length, `${at}: expected a non-empty list`);
  return value;
}

function author(value: unknown, at: string) {
  const a = record(value, at, "by model effort");
  const by = line(a.by, `${at}.by`);
  if (a.model === undefined) {
    requireThat(a.effort === undefined, `${at}.effort: requires a model`);
    return by;
  }
  const model = line(a.model, `${at}.model`);
  return a.effort === undefined ? { by, model } : { by, model, effort: line(a.effort, `${at}.effort`) };
}

function checks(value: unknown, at: string) {
  const commands = new Set<string>();
  return list(value, at).map((item, i) => {
    const check = record(item, `${at}[${i}]`, "text command");
    const command = line(check.command, `${at}[${i}].command`);
    requireThat(!commands.has(command), `${at}: duplicate command ${command}`);
    commands.add(command);
    return { id: `a${i + 1}`, text: line(check.text, `${at}[${i}].text`), how: "command", command };
  });
}

function sections(value: unknown, at: string, headings: Record<string, string>, level: string) {
  const fields = Object.keys(headings);
  const text = record(value, at, fields.join(" "));
  return fields.map((key) => `${level} ${headings[key]}\n\n${block(text[key], `${at}.${key}`)}`);
}

function draft(value: unknown) {
  const m = record(value, "menu", "id shortname title swipe summary author description implementation cards");
  const id = line(m.id, "menu.id");
  const shortname = line(m.shortname, "menu.shortname");
  const title = line(m.title, "menu.title");
  const swipe = line(m.swipe, "menu.swipe");
  requireThat(/^M[A-Z]{2}[0-9]{3}$/.test(id), `invalid menu ID: ${id}`);
  requireThat(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(shortname), `invalid menu shortname: ${shortname}`);
  requireThat(title.includes(swipe), "menu.swipe: must appear in the title");
  const by = author(m.author, "menu.author");
  const cardIds = new Set<string>();
  const sliceIds = new Set<string>();
  const cards = list(m.cards, "menu.cards").map((item, i) => {
    const c = record(item, `cards[${i}]`, "id title count outcome proof checks slices author");
    const cid = line(c.id, `cards[${i}].id`);
    requireThat(cardId.test(cid), `invalid card ID: ${cid}`);
    requireThat(!cardIds.has(cid), `duplicate card ID: ${cid}`);
    cardIds.add(cid);
    const cardAuthor = c.author === undefined ? by : author(c.author, `${cid}.author`);
    const slices = list(c.slices, `${cid}.slices`).map((item, j) => {
      const s = record(item, `${cid}.slices[${j}]`, "id title phase work outcome cook reader chef owns merges checks author");
      const sid = line(s.id, `${cid}.slices[${j}].id`);
      requireThat(/^[A-Z][A-Z0-9]*-[1-9][0-9]*-S[1-9][0-9]*$/.test(sid), `invalid slice ID: ${sid}`);
      requireThat(sid.startsWith(`${cid}-S`), `orphan slice ID: ${sid} is not a slice of ${cid}`);
      requireThat(!sliceIds.has(sid), `duplicate slice ID: ${sid}`);
      const merges = s.merges === undefined ? [] : list(s.merges, `${sid}.merges`).map((ref) => {
        const dep = line(ref, `${sid}.merges`);
        requireThat(sliceIds.has(dep), `${sid}: merge target ${dep} is not an earlier slice`);
        return dep;
      });
      requireThat(new Set(merges).size === merges.length, `${sid}: duplicate merge target`);
      sliceIds.add(sid);
      return {
        id: sid, title: line(s.title, `${sid}.title`), phase: line(s.phase, `${sid}.phase`),
        work: block(s.work, `${sid}.work`), outcome: line(s.outcome, `${sid}.outcome`),
        cook: line(s.cook, `${sid}.cook`), reader: line(s.reader, `${sid}.reader`), chef: line(s.chef, `${sid}.chef`),
        owns: list(s.owns, `${sid}.owns`).map((p) => line(p, `${sid}.owns`)), merges,
        checks: checks(s.checks, `${sid}.checks`), author: s.author === undefined ? cardAuthor : author(s.author, `${sid}.author`),
      };
    });
    return {
      id: cid, title: line(c.title, `${cid}.title`), count: line(c.count, `${cid}.count`),
      outcome: line(c.outcome, `${cid}.outcome`), proof: block(c.proof, `${cid}.proof`),
      checks: checks(c.checks, `${cid}.checks`), slices, author: cardAuthor,
    };
  });
  return {
    id, shortname, meta: { title, swipe, summary: line(m.summary, "menu.summary") }, author: by, cards,
    description: sections(m.description, "menu.description", description, "##"),
    implementation: sections(m.implementation, "menu.implementation", implementation, "###"),
  };
}

type Draft = ReturnType<typeof draft>;
const yaml = (value: unknown) => stringify(value, { lineWidth: 0 });
const flow = (value: unknown) => stringify(value, { collectionStyle: "flow", lineWidth: 0 }).trimEnd();
const doc = (meta: object, body: string) => `---\n${yaml(meta)}---\n\n${body}\n`;
const inline = (text: string) => text.replace(/[\\`*_[\]<>]/g, "\\$&");
const indent = (text: string, spaces: string) => text.replace(/\n(?=.)/g, `\n${spaces}`);
const command = (text: string) => `<code>${escapeHtml(text)}</code>`;

function cardProposal(card: Draft["cards"][number]) {
  const lines: string[] = [];
  for (const [i, slice] of card.slices.entries()) {
    const { id, title, phase, work } = slice;
    if (phase !== card.slices[i - 1]?.phase) lines.push(`- **${inline(phase)} slice${phase === card.slices[i + 1]?.phase ? "s" : ""}**`);
    lines.push(`  - **${inline(title)}.** <code id="${id}">${id}</code> ${indent(work, "    ")}`);
  }
  return `<details class="plan-card" id="${card.id}">
<summary><span class="plan-card-title">${escapeHtml(card.title)} <code>${card.id}</code></span><span class="plan-card-count">${escapeHtml(card.count)}</span><span class="plan-card-result">${escapeHtml(card.outcome)}</span></summary>

${lines.join("\n")}
- **Proof:** ${indent(card.proof, "  ")}

</details>`;
}

function menuSections(body: string, generated = false) {
  const tokens = markdown.parse(body, {});
  const headings = tokens.flatMap((t, i) => t.type === "heading_open" && t.tag === "h2" && t.level === 0 && t.map
    ? [{ line: t.map[0], text: tokens[i + 1].content }] : []);
  const boundaries = headings.filter(({ text }) => /^(?:implementation|==implementation==)$/i.test(text));
  requireThat(boundaries.length <= 1 && (!generated || boundaries.length === 1), "menu must have exactly one Implementation section");
  if (generated) {
    requireThat(isDeepStrictEqual(headings.map(({ text }) => text), [...Object.values(description), implementationHeading]), "menu sections must use the approved Description and Implementation headings");
    // These renderer blocks take files from the output directory instead of from the draft.
    requireThat(!/\{%\s*drawing\s+"/.test(body) && !tokens.some((t) => t.type === "fence" && t.info.trim() === "prototype"), "menu cannot load drawings or prototypes from disk; use inline diagrams");
  }
  const lines = body.split("\n");
  const at = boundaries[0]?.line ?? lines.length;
  return { description: lines.slice(0, at).join("\n").trim(), implementation: lines.slice(at).join("\n").trimEnd() };
}

function menuDocument(m: Draft, saved: string | undefined) {
  const [proposed, ...rest] = m.implementation;
  const body = [...m.description, `## ${implementationHeading}`, proposed, ...m.cards.map(cardProposal), ...rest].join("\n\n");
  const next = menuSections(body, true);
  const cards = m.cards.map(({ id, title, slices }) => ({ id, title, slices: slices.map(({ id, title, phase }) => ({ id, title, phase })) }));
  const previous = saved === undefined ? undefined : frontMatter(saved);
  let approved = { description: false, implementation: false };
  if (previous) {
    const { data } = previous;
    requireThat(data.key === m.id, `saved menu key must be ${m.id}`);
    if (data.approvals !== undefined) {
      const a = record(data.approvals, "saved approvals", "description implementation");
      for (const key of Object.keys(a)) requireThat(typeof a[key] === "boolean", `saved approvals.${key}: expected a boolean`);
      approved = { description: a.description === true, implementation: a.implementation === true };
    }
    requireThat(!approved.implementation || approved.description, "saved Implementation approval requires Description approval");
    if (approved.description) {
      const old = menuSections(previous.rest);
      requireThat(old.description === next.description && Object.entries(m.meta).every(([k, v]) => data[k] === v), "refusing to change approved text in Description");
      requireThat(!approved.implementation || (old.implementation === next.implementation && isDeepStrictEqual(data.cards, cards)), "refusing to change approved text in Implementation");
    }
  }
  const index = cards.map((c) => `  - ${yaml({ id: c.id, title: c.title }).trimEnd().replace("\n", "\n    ")}\n    slices:\n${c.slices.map((s) => `      - ${flow(s)}`).join("\n")}`).join("\n");
  const revised = previous?.data.revised;
  return `---\n${yaml({ ...m.meta, status: approved.implementation ? "Approved" : "Draft", key: m.id })}approvals: ${flow(approved)}
cards:
${index}
author: ${flow(m.author)}
${revised === undefined ? "" : yaml({ revised })}---\n\n${body}\n`;
}

function rejectBoard(path: string) {
  requireThat(!path.split(sep).some((part) => part.toLowerCase() === ".plans"), `refusing live board destination: ${path}`);
}

function draftRoot(path: string): string {
  rejectBoard(path);
  if (!lstatSync(path, { throwIfNoEntry: false })) return join(draftRoot(dirname(path)), basename(path));
  const real = realpathSync(path);
  rejectBoard(real);
  requireThat(lstatSync(real).isDirectory(), `output is not a directory: ${path}`);
  return real;
}

async function writeDraft(m: Draft, destination: string) {
  const out = draftRoot(resolve(destination));
  const dirs = [join(out, "cards"), join(out, "slices")];
  for (const dir of dirs) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    requireThat(!stat || stat.isDirectory(), `draft directory is not a real directory (no links to a live board): ${dir}`);
  }
  const name = `${m.id}-${m.shortname}`;
  const menu = join(out, `${name}.md`);
  const html = join(out, `${name}.html`);
  const files: [string, string][] = [];
  for (const card of m.cards) {
    const { id, title, author, outcome, checks, slices } = card;
    const body = `${outcome}\n\n## ==Slices==\n\n${slices.map((s) => `- ${s.id} · ${inline(s.phase)}: ${inline(s.title)}.`).join("\n")}\n\n## ==Proof==\n\n${card.proof}`;
    files.push([join(dirs[0], `${id}.md`), doc({ id, title, status: "Draft", menu: m.id, author, acceptance: checks }, body)]);
    for (const s of slices) {
      const brief = `# ${inline(s.title)}

Cook: ${inline(s.cook)}. Menu ${m.id}, Card ${id}, ${inline(s.phase)} slice ${s.id}.
Reader: ${inline(s.reader)}
Chef: ${inline(s.chef)}
Owns: ${s.owns.map(inline).join(", ")}${s.merges.length ? `\nMerges: ${s.merges.map((dep) => `slice/${dep}`).join(", ")}` : ""}

${s.work}

## ==Outcome==

${inline(s.outcome)}

## ==Verification==

${s.checks.map((check) => `- ${inline(check.text)} ${command(check.command)}`).join("\n")}`;
      files.push([join(dirs[1], `${s.id}.md`), doc({ id: s.id, title: s.title, status: "Draft", menu: m.id, card: id, phase: s.phase, author: s.author }, brief)]);
    }
  }
  for (const file of [menu, html, ...files.map(([file]) => file)]) {
    requireThat(basename(file).length <= 255, `output filename too long: ${basename(file)}`);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    requireThat(!stat || (stat.isFile() && stat.nlink === 1), `draft file is not a regular unlinked file (no links to a live board): ${file}`);
  }
  const existing = lstatSync(out, { throwIfNoEntry: false });
  if (existing) {
    const other = readdirSync(out).find((file) => file !== `${name}.md` && file.toLowerCase().startsWith(`${m.id.toLowerCase()}-`) && file.toLowerCase().endsWith(".md"));
    requireThat(!other, `saved menu ${other} already uses ${m.id}; keep its shortname`);
  }
  // Load the renderer at runtime like `jstack doc`; this station's older kit has a type error of its own.
  const { renderPage }: { renderPage: (markdown: string, options: { base: string }) => string } = await import(kit.href);
  const saved = lstatSync(menu, { throwIfNoEntry: false }) ? readFileSync(menu, "utf8") : undefined;
  const md = menuDocument(m, saved);
  files.push([menu, md], [html, renderPage(md, { base: out })]);
  for (const dir of dirs) mkdirSync(dir, { recursive: true });
  for (const [file, text] of files) {
    const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW);
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
  }
}

try {
  requireThat(`bun@${process.versions.bun}` === manifest.packageManager, `Document writer needs ${manifest.packageManager}`);
  const [input, flag, out, ...extra] = process.argv.slice(2);
  requireThat(input && flag === "--out" && out?.trim() && !extra.length, "Usage: bun jstack/cli/doc-author.ts <menu.json> --out <dir>");
  await writeDraft(draft(JSON.parse(readFileSync(input, "utf8"))), out);
} catch (error) {
  console.error(`doc-author: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
