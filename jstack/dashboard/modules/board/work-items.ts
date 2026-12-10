import remarkParse from "remark-parse";
import { unified } from "unified";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { ID as CARD_ID } from "../../core/cards/index.ts";
import type { CommandSpec, Ran } from "../../core/contract.ts";

export type WorkSlice = { id: string; title: string; phase: string };
export type WorkCard = { id: string; title: string; slices: WorkSlice[]; dependsOn?: string[] };
export type WorkMenu = { id: string; title: string; summary: string; file: string; described: boolean; implementation: boolean; approved: boolean; cards: WorkCard[] };
type Problem = { file: string; why: string };

export const MENU_COMMAND = "board-menus";
export const MENU_ID = /^[A-Z][A-Z0-9]*[0-9](?![\s\S])/;
const FILE = /^([A-Z][A-Z0-9]*[0-9])-[a-z0-9]+(?:-[a-z0-9]+)*\.md(?![\s\S])/;
export const menuFileId = (name: string) => FILE.exec(name)?.[1];

// Like cards, use fixed argv in the kitchen root. This reader keeps a record even for empty or unreadable files.
const readFiles = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[1];
const print = (record) => console.log(JSON.stringify(record));
try {
  const folder = path.resolve(dir);
  if (fs.realpathSync(folder) !== path.join(fs.realpathSync('.'), dir)) throw new Error('expected a directory without symlinks');
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!entry.name.endsWith('.md') || entry.isDirectory()) continue;
    const file = dir + '/' + entry.name;
    try {
      if (!entry.isFile()) throw new Error('expected a regular file');
      const fd = fs.openSync(path.join(folder, entry.name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        if (!fs.fstatSync(fd).isFile()) throw new Error('expected a regular file');
        print({ file, text: fs.readFileSync(fd, 'utf8') });
      } finally { fs.closeSync(fd); }
    } catch (e) { print({ file, why: e.message }); }
  }
} catch (e) {
  if (e.code !== 'ENOENT') print({ file: dir, why: e.message });
}`;
export function menuCommand(dir: string) {
  const d = dir.replace(/\/+$/, "");
  if (!d || d.startsWith("/") || d.startsWith("-") || d.split("/").includes("..")) throw new Error(`menus: dir "${dir}" must be a path inside the repo`);
  return { argv: ["bun", "--no-env-file", "-e", readFiles, `${d}/menus`] as const, ttl: 5_000 } satisfies CommandSpec;
}

/** The document route reads the same configured folder as the Board, including in sample mode. */
export function menuDirectory(spec: CommandSpec | undefined): string | undefined {
  return spec?.argv[3] === readFiles ? spec.argv[4] : undefined;
}

const words = z.string().trim().min(1);
const front = z.object({
  key: z.string().regex(MENU_ID),
  title: words.optional(),
  summary: words.optional(),
  approvals: z.object({ description: z.boolean().optional(), implementation: z.boolean().optional() }).strict().optional(),
  cards: z.array(z.object({
    id: z.string().regex(CARD_ID).refine((id) => id === id.trim(), "must not contain surrounding whitespace"),
    title: words,
    slices: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?![\s\S])/), title: words, phase: words })),
    dependsOn: z.array(z.string().regex(CARD_ID)).optional(),
  })).default([]),
});
const markdown = unified().use(remarkParse);
type MarkdownNode = { type: string; value?: string; alt?: string | null; children?: readonly MarkdownNode[] };
const plain = (node: MarkdownNode): string => node.value ?? node.alt ?? node.children?.map(plain).join("") ?? "";
function content(node: MarkdownNode): boolean {
  if (node.type === "heading" || node.type === "thematicBreak") return false;
  if (node.type === "image" || node.type === "imageReference") return true;
  if (node.children) return node.children.some(content);
  if (node.type !== "html") return !!node.value?.trim();
  const html = node.value?.replace(/<!--[\s\S]*?-->/g, "") ?? "";
  return /<(?:img|svg|video|iframe)\b/i.test(html) || !!html.replace(/<[^>]*>/g, "").trim();
}

export function parseMenu(text: string, file: string): WorkMenu | Problem {
  const bad = (why: string) => ({ file, why });
  const id = menuFileId(file.slice(file.lastIndexOf("/") + 1));
  if (!id) return bad("expected an ID-shortname.md file name");
  const matter = /^---\r?\n([\s\S]*?)^---[\t ]*(?:\r?\n|$)/m.exec(text);
  if (!matter || matter.index) return bad("expected opening and closing --- lines for front matter");
  let raw: unknown;
  try {
    raw = parseYaml(matter[1]!);
  } catch (e) {
    return bad(`invalid front matter: ${(e as Error).message.split("\n")[0]}`);
  }
  const result = front.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    return bad(`${issue.path.join(".") || "front matter"}: ${issue.message}`);
  }
  const { key, title, summary, approvals, cards } = result.data;
  if (key !== id) return bad(`key ${key} does not match the file name`);
  const body = markdown.parse(text.slice(matter[0].length)).children;
  const start = body.findIndex((node) => node.type === "heading" && node.depth === 2 && /^(?:implementation|==implementation==)$/i.test(plain(node).trim()));
  let implementation = false;
  for (let i = start + 1; start >= 0 && i < body.length; i++) {
    const node = body[i]!;
    if (node.type === "heading" && node.depth <= 2) break;
    if (content(node)) {
      implementation = true;
      break;
    }
  }
  const described = approvals?.description === true;
  if (approvals?.implementation && !described) return bad("approve Description before approving Implementation");
  if (approvals?.implementation && !implementation) return bad("write Implementation before approving it");
  // The original keyed menus kept their titles only in the first heading.
  const heading = body.find((node) => node.type === "heading" && node.depth === 1);
  const name = title ?? (heading && plain(heading).trim());
  if (!name) return bad("write a title in front matter or a level-one heading");
  return { id, title: name, summary: summary ?? "", file, described, implementation, approved: described && implementation && approvals?.implementation === true, cards };
}

export function readMenus(ran: Ran | undefined, dir: string): { menus: WorkMenu[]; menuProblems: Problem[] } {
  const menus: WorkMenu[] = [];
  const menuProblems: Problem[] = [];
  if (!ran?.done) return { menus, menuProblems };
  if (ran.code !== 0 || ran.stderr.trim()) menuProblems.push({ file: dir, why: ran.stderr.trim().split("\n")[0] || `menu reader exited ${ran.code}` });
  for (const line of ran.stdout.trimEnd().split("\n")) {
    if (!line) continue;
    let record: { file: string; text: string } | Problem;
    try {
      record = JSON.parse(line);
    } catch {
      menuProblems.push({ file: dir, why: "incomplete menu reader output" });
      continue;
    }
    const parsed = "why" in record ? record : parseMenu(record.text, record.file);
    if ("why" in parsed) menuProblems.push(parsed);
    else menus.push(parsed);
  }
  const owners = new Map<string, WorkMenu>();
  const conflicts = new Map<WorkMenu, Set<string>>();
  for (const menu of menus) {
    const claim = (type: string, id: string) => {
      const key = `${type} ${id}`;
      const owner = owners.get(key);
      if (!owner) {
        owners.set(key, menu);
        return;
      }
      for (const entry of [owner, menu]) {
        const keys = conflicts.get(entry) ?? new Set<string>();
        keys.add(key);
        conflicts.set(entry, keys);
      }
    };
    claim("menu", menu.id);
    for (const card of menu.cards) {
      claim("card", card.id);
      for (const slice of card.slices) claim("slice", slice.id);
    }
  }
  for (const [menu, keys] of conflicts) menuProblems.push({ file: menu.file, why: `repeated ${[...keys].sort().join(", ")}` });
  menuProblems.sort((a, b) => a.file.localeCompare(b.file));
  return { menus: menus.filter((menu) => !conflicts.has(menu)).sort((a, b) => a.id.localeCompare(b.id)), menuProblems };
}
