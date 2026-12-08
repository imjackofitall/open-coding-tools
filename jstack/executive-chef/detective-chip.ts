import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { renderPage } from "../../packages/design/kit/page.ts";
import { type Card, ID, scalar } from "../dashboard/core/cards/card.ts";
import { holdOldSource, refuseBound } from "../dashboard/core/cards/binding.ts";
import { clean, git } from "../dashboard/core/cards/proof.ts";
import { oneLine } from "../dashboard/core/cards/rules.ts";
import { create, DIR, loadCards } from "../dashboard/core/cards/store.ts";
import { MENU_ID, parseMenu } from "../dashboard/modules/board/work-items.ts";
import { landings } from "./kitchen.ts";

const CATEGORIES = ["architecture", "performance", "tests", "standards", "consolidation", "cleanup", "bug", "security"] as const;
type Finding = {
  key: string; category: typeof CATEGORIES[number]; title: string; origins: string[];
  impact: string; correction: string; check: string;
  evidence: { source: string; line: number; observation: string };
};
type Report = { menu: string; area: string; revision: string; origins: string[]; findings: Finding[] };
type Projection = { menu: string; digest: string; cards: Map<string, Card>; findings: (Finding & { excerpt: string; card?: Card })[] };
type LocalBoard = { board: string; history: string; menus: string; prefix: string };

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const tag = "<!-- jstack:detective ";
const stat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });
const run = (root: string, ...args: string[]) => git(root, ["--no-replace-objects", "--no-lazy-fetch", "--literal-pathspecs", ...args]);
const inline = (text: string) => text.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!).replace(/[\\`*_\[\]]/g, "\\$&");
const literal = (text: string) => text.split("\n").map(line => `    ${line}`).join("\n");

function fields(value: unknown, keys: readonly string[], name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)))
    throw new Error(`${name} must contain ${keys.join(", ")}`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Error(`${name} must be non-empty text`);
  return value;
}

function matching(value: unknown, name: string, format: RegExp): string {
  const s = text(value, name);
  if (s !== s.trim() || !format.test(s)) throw new Error(`Invalid ${name}`);
  return s;
}

function ids(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || !value.length) throw new Error(`${name} must name at least one origin card`);
  const cards = value.map(id => matching(id, name, ID)).sort();
  if (new Set(cards).size !== cards.length) throw new Error(`${name} repeats an origin card`);
  return cards;
}

function reportOf(input: unknown): Report {
  const r = fields(input, ["menu", "area", "revision", "origins", "findings"], "Report");
  const menu = matching(r.menu, "menu ID", MENU_ID);
  const area = matching(r.area, "card area", slug);
  if (area === "menus") throw new Error("Use a card area, not menus");
  const revision = matching(r.revision, "full landed revision", sha);
  const origins = ids(r.origins, "Report origins");
  if (!Array.isArray(r.findings)) throw new Error("Report findings must be a list");
  const seen = new Set<string>();
  const findings = r.findings.map((input: unknown) => {
    const f = fields(input, ["key", "category", "title", "origins", "impact", "correction", "check", "evidence"], "Finding");
    const key = matching(f.key, "finding key", slug);
    if (seen.has(key)) throw new Error(`Repeated finding key: ${key}`);
    seen.add(key);
    const category = CATEGORIES.find(c => c === f.category);
    if (!category) throw new Error(`${key}: choose a Detective category`);
    const linked = ids(f.origins, `${key} origins`);
    if (linked.some(id => !origins.includes(id))) throw new Error(`${key}: a finding origin is outside the report`);
    const e = fields(f.evidence, ["path", "line", "observation"], `${key} evidence`);
    const source = text(e.path, `${key} source path`);
    if (/[\\\n\t]/.test(source) || source.split("/").some(p => !p || p === "." || p === ".." || p.toLowerCase() === ".git"))
      throw new Error(`${key}: use a literal repository-relative source path`);
    if (typeof e.line !== "number" || !Number.isSafeInteger(e.line) || e.line < 1) throw new Error(`${key}: use a positive evidence line`);
    return {
      key, category, origins: linked, title: oneLine(text(f.title, `${key} title`), "Title", 120),
      impact: oneLine(text(f.impact, `${key} impact`), "Impact"), correction: oneLine(text(f.correction, `${key} correction`), "Correction"),
      check: oneLine(text(f.check, `${key} check`), "Check"), evidence: { source, line: e.line, observation: text(e.observation, `${key} observation`) },
    };
  });
  return { menu, area, revision, origins, findings };
}

const directory = (file: string) => { if (!stat(file)?.isDirectory()) throw new Error(`Expected a private directory without links: ${file}`); };
const regular = (file: string) => { const s = stat(file); if (!s?.isFile() || s.nlink !== 1) throw new Error(`Expected a regular unlinked file: ${file}`); };

function localBoard(root: string, area: string) {
  const meta = path.join(root, ".git");
  directory(meta);
  const registered = path.join(meta, "jstack");
  if (stat(registered)) directory(registered);
  if (stat(path.join(registered, "spec-card-checkout.json"))) throw new Error("Use the registered project writer after the owner admits the findings; no direct managed writes");
  const board = path.join(root, DIR);
  directory(board);
  const top = run(root, "rev-parse", "--show-toplevel", "--absolute-git-dir", "--show-superproject-working-tree");
  const tracked = run(root, "ls-files", "-z", "--", DIR);
  if (top.status !== 0 || top.stdout.trimEnd() !== `${root}\n${meta}` || tracked.status !== 0 || tracked.stdout || git(root, ["check-ignore", "-q", "--", `${DIR}/`]).status !== 0)
    throw new Error("Use a local kitchen with an ignored private plans board, not an external plans checkout or station");
  const history = path.join(board, ".git");
  directory(history);
  const privateGit = run(board, "rev-parse", "--show-toplevel", "--absolute-git-dir");
  if (privateGit.status !== 0 || privateGit.stdout.trimEnd() !== `${board}\n${history}`)
    throw new Error("The private board must keep its own Git history");
  const menus = path.join(board, "menus");
  if (stat(menus)) directory(menus);
  // The shared reader scans all areas, even when the proposal targets just one.
  for (const entry of fs.readdirSync(board, { withFileTypes: true })) {
    const folder = path.join(board, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Unexpected link in the private board: ${entry.name}`);
    if (!entry.isDirectory()) continue;
    const cards = path.join(folder, "cards");
    if (!stat(cards)) continue;
    directory(cards);
    for (const name of fs.readdirSync(cards)) if (name.endsWith(".md")) regular(path.join(cards, name));
  }
  const readme = path.join(board, area, "README.md");
  directory(path.dirname(readme));
  regular(readme);
  const front = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(readme, "utf8"));
  const prefix: unknown = front && parseYaml(front[1]!)?.prefix;
  if (typeof prefix !== "string" || !/^[A-Z][A-Z0-9]*$/.test(prefix)) throw new Error(`${area} needs a card prefix`);
  const keys = path.join(history, "jstack");
  if (stat(keys)) directory(keys);
  const key = path.join(keys, "card.key");
  if (stat(key)) regular(key);
  return { board, history, menus, prefix };
}

function sourceLine(root: string, revision: string, { source, line }: Finding["evidence"]): string {
  const tree = run(root, "ls-tree", "-z", revision, "--", source);
  const blob = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(tree.stdout)?.[1];
  if (tree.status !== 0 || !blob) throw new Error(`${source}: evidence must name a committed regular file`);
  const file = run(root, "cat-file", "blob", blob);
  const lines = file.stdout.replace(/\n$/, "").split("\n");
  if (file.status !== 0 || file.stdout.includes("\0") || !lines[line - 1]?.trim()) throw new Error(`${source}:${line}: no source evidence at ${revision}`);
  return lines[line - 1]!;
}

const pin = (r: Report, digest: string, key: string) => `${tag}${r.menu} ${key} ${digest} -->`;
const link = (id: string, file: string, from: string) => `[${id}](${path.relative(from, file).split(path.sep).map(segment => encodeURIComponent(segment).replaceAll("(", "%28").replaceAll(")", "%29")).join("/")})`;
const cardLinks = (ids: string[], cards: Map<string, Card>, from: string) => ids.map(id => link(id, cards.get(id)!.file, from)).join(", ");
const boardLink = (id: string) => `[${id}](#board/${id})`;

async function project(root: string, r: Report, { board, menus, prefix }: LocalBoard): Promise<Projection> {
  const deck = await loadCards(root);
  if (deck.problems.length) throw new Error(`${deck.problems[0]!.file}: ${deck.problems[0]!.why}`);
  const cards = new Map<string, Card>();
  for (const card of deck.cards) {
    if (card.file !== `${DIR}/${card.area}/cards/${card.id}.md` || cards.has(card.id) || (card.area !== r.area && card.id.startsWith(`${prefix}-`)))
      throw new Error(`Resolve the board identity or area conflict for ${card.id}`);
    cards.set(card.id, card);
  }
  if (run(root, "cat-file", "-t", r.revision).stdout.trim() !== "commit" || run(root, "merge-base", "--is-ancestor", r.revision, "refs/heads/main").status !== 0)
    throw new Error("Pin the report to a full landed commit on main");
  const landed = landings(root).filter(l => l.card && r.origins.includes(l.card) && sha.test(l.to));
  if (!landed.some(l => l.to === r.revision)) throw new Error("Pin the report to a recorded landing of an origin card");
  for (const id of r.origins) {
    const card = cards.get(id);
    if (!card || card.status !== "done" || !clean(board, path.relative(DIR, card.file)) ||
        !landed.some(l => l.card === id && run(root, "merge-base", "--is-ancestor", l.to, r.revision).status === 0))
      throw new Error(`${id}: origin must be a committed Done card landed by the pinned revision`);
  }
  const name = `${r.menu}-detective.md`;
  if (stat(menus) && fs.readdirSync(menus).some(f => f !== name && f.startsWith(`${r.menu}-`) && f.endsWith(".md")))
    throw new Error(`A different menu already uses ${r.menu}`);
  const menu = `${DIR}/menus/${name}`;
  const digest = createHash("sha256").update(JSON.stringify(r)).digest("hex");
  const byKey = new Map<string, Card>();
  for (const card of cards.values()) {
    for (const line of card.body.split("\n")) {
      if (!line.startsWith(`${tag}${r.menu} `)) continue;
      const key = line.slice(tag.length + r.menu.length + 1).split(" ", 1)[0]!;
      if (byKey.has(key) || card.area !== r.area || line !== pin(r, digest, key) || !r.findings.some(f => f.key === key) || !clean(board, path.relative(DIR, card.file)))
        throw new Error(`Report ${r.menu} conflicts with existing card ${card.id}`);
      byKey.set(key, card);
    }
  }
  const findings = r.findings.map(f => ({ ...f, excerpt: sourceLine(root, r.revision, f.evidence), card: byKey.get(f.key) }));
  return { menu, digest, cards, findings };
}

const summary = (f: Finding) => `detective:${f.category}\n\nImpact: ${inline(f.impact)}\n\nSmallest correction: ${inline(f.correction)}\n\nObservable check: ${inline(f.check)}`;

function render(r: Report, p: Projection, ids: string[]) {
  const index = r.findings.length ? `cards:\n${r.findings.map((f, i) => `  - id: ${ids[i]}\n    title: ${scalar(f.title)}\n    slices: []`).join("\n")}` : "cards: []";
  const header = `---\nkey: ${r.menu}\ntitle: Detective Chip investigation\nsummary: Private evidence and proposed improvements.\nswipe: investigation\n${index}\n---\n\nPinned landing: \`${r.revision}\`.\n\nOriginating implementation cards: ${cardLinks(r.origins, p.cards, path.dirname(p.menu))}.`;
  const details = p.findings.map((f, i) => {
    const where = `${f.evidence.source}:${f.evidence.line}`;
    const proposal = f.card ? link(ids[i]!, f.card.file, path.dirname(p.menu)) : ids[i];
    return `## ==${f.category}==: ${inline(f.title)}\n\nIdea: ${proposal}. Origins: ${cardLinks(f.origins, p.cards, path.dirname(p.menu))}.\n\n${summary(f)}\n\nEvidence at ${inline(where)}:\n\n${literal(f.excerpt)}\n\n${literal(f.evidence.observation)}`;
  });
  const doc = `${[header, ...(details.length ? details : ["No evidenced findings. No remediation cards proposed."])].join("\n\n")}\n`;
  const parsed = parseMenu(doc, p.menu);
  if ("why" in parsed) throw new Error(`Invalid Detective menu: ${parsed.why}`);
  return doc;
}

async function report(mode: string, root: string, r: Report, scope: LocalBoard) {
  const p = await project(root, r, scope);
  const html = `${p.menu.slice(0, -3)}.html`;
  const files = [path.join(root, p.menu), path.join(root, html)];
  const menus = path.dirname(files[0]!);
  const ids = p.findings.map((f, i) => f.card?.id ?? `DRAFT-${i + 1}`);
  const documents = () => {
    const markdown = render(r, p, ids);
    // Sketchbook expands drawing tags before parsing Markdown, even inside literal evidence.
    let n = 0;
    let marker = "\uE0000\uE001";
    while (markdown.includes(marker)) marker = `\uE000${++n}\uE001`;
    const rendered = renderPage(markdown.replaceAll("{%", marker), { base: menus }).replaceAll(marker, "{%");
    return [markdown, rendered];
  };
  const missing = (views: string[]) => files.flatMap((file, i) => {
    if (!stat(file)) return [i];
    regular(file);
    if (p.findings.some(f => !f.card) || fs.readFileSync(file, "utf8") !== views[i]) throw new Error(`Private report conflict at ${path.relative(root, file)}`);
    return [];
  });
  const preview = documents();
  const needed = missing(preview);
  if (mode === "draft") return {
    menu: p.menu, html, markdown: preview[0], revision: r.revision, origins: r.origins,
    findings: p.findings.map(({ key, category, title, card }) => ({ key, category, title, card: card?.id ?? null })),
  };
  const created: string[] = [];
  for (const [i, f] of p.findings.entries()) {
    if (f.card) continue;
    const body = `${summary(f)}\n\nOrigins: ${f.origins.map(boardLink).join(", ")}.\n\nPrivate evidence report: ${boardLink(r.menu)}.\n\n${pin(r, p.digest, f.key)}\n`;
    f.card = await create(root, { area: r.area, title: f.title, body, ...(f.category === "bug" || f.category === "security" ? { kind: f.category } : {}) }, { kind: "agent", name: "Detective Chip" });
    ids[i] = f.card.id;
    created.push(f.card.id);
  }
  if (needed.length) {
    const views = created.length ? documents() : preview;
    const pending = missing(views);
    if (!stat(menus)) fs.mkdirSync(menus, { mode: 0o700 });
    directory(menus);
    const temp = fs.mkdtempSync(path.join(menus, ".detective-"));
    const file = path.join(temp, "menu");
    try {
      // Publish the HTML first so a new menu is already readable when the board indexes its Markdown.
      for (const i of pending.reverse()) {
        fs.writeFileSync(file, views[i]!, { flag: "wx", mode: 0o600 });
        fs.linkSync(file, files[i]!);
        fs.unlinkSync(file);
      }
    } finally {
      if (stat(file)) fs.unlinkSync(file);
      fs.rmdirSync(temp);
    }
  }
  return { menu: p.menu, html, cards: ids, created };
}

try {
  const [mode, kitchen, extra] = process.argv.slice(2);
  if ((mode !== "draft" && mode !== "publish") || !kitchen || extra !== undefined)
    throw new Error("Usage: bun jstack/executive-chef/detective-chip.ts draft|publish KITCHEN < private-report.json");
  const root = fs.realpathSync(kitchen);
  // Publishing writes the in-repo board, the old source: a bound kitchen files findings as reports instead.
  const route = "detective-chip.ts publish";
  // Requirement: DETECTIVE-1 Publishing in a bound kitchen is refused for its binding
  // publish SHALL refuse a bound kitchen by its binding before it reads the report or looks for the old board, since
  // the cutover takes the old .plans/ away, and MUST NOT send the writer to fix a report it cannot publish.
  // Scenario: WHEN a live kitchen has no .plans/ folder and publish runs THEN it is refused as bound.
  // Relied on: DETECTIVE-1 after the cutover took the old board away, publish names the binding before it reads the report
  if (mode === "publish") refuseBound(root, route, "Findings come through report filing and fault rows through jstack itself, from jstack level 4.");
  const input = reportOf(JSON.parse(fs.readFileSync(0, "utf8")));
  const scope = localBoard(root, input.area);
  if (mode === "draft") console.log(JSON.stringify(await report(mode, root, input, scope)));
  else {
    const release = holdOldSource(root, route);
    try {
      const lock = path.join(scope.history, "jstack-detective.lock");
      if (stat(lock)) throw new Error(`A Detective publication holds ${lock}; clear it only after confirming no writer is active`);
      fs.mkdirSync(lock);
      try {
        console.log(JSON.stringify(await report(mode, root, input, scope)));
      } finally {
        fs.rmdirSync(lock);
      }
    } finally {
      release();
    }
  }
} catch (error) {
  const { code } = error as { code?: string };
  console.error(`Detective Chip: ${code ? `${code}: ` : ""}${(error as Error).message}`);
  process.exitCode = 3;
}
