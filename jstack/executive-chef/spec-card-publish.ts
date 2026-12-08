import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { type Card, ID, parseCard, scalar, serialiseCard } from "../dashboard/core/cards/card.ts";
import { cardKey, cardWriteLine, clean, git } from "../dashboard/core/cards/proof.ts";
import { oneLine } from "../dashboard/core/cards/rules.ts";
import { create, DIR, loadCards, prepareCard } from "../dashboard/core/cards/store.ts";
import { admit, type Admission, type ManagedAdmission } from "./spec-card-admission.ts";

const originTag = "jstack:spec-card-origin";
const requirementTag = "jstack:spec-card-requirement";
const marker = (tag: string, fields: Record<string, string>) =>
  `<!-- ${tag} ${JSON.stringify(fields).replaceAll(">", "\\u003e")} -->`;
const hasMarker = (card: Card, line: string) => card.body.split("\n").includes(line);
const stat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });
type Proposal = { menu: string; item: string; words: string; title: string; checkText: string };

function proposal(code: string, plans: string, file: string) {
  const absolute = path.resolve(file);
  if (![code, plans].some((root) => absolute.startsWith(root + path.sep)) ||
      fs.realpathSync(absolute) !== absolute || !stat(absolute)?.isFile()) {
    throw new Error("Proposal must be a regular file inside the authorised code or plans checkout");
  }
  return parseProposal(JSON.parse(fs.readFileSync(absolute, "utf8")));
}

function parseProposal(parsed: unknown): Proposal {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length !== 5) {
    throw new Error("Proposal must contain menu, item, title, words and checkText");
  }
  const field = (key: string) => {
    const value: unknown = Reflect.get(parsed, key);
    if (typeof value !== "string" || !value.trim() || /[\0]/.test(value)) throw new Error(`Invalid proposal ${key}`);
    return value;
  };
  const menu = field("menu");
  const item = field("item");
  const words = field("words").trim();
  if (!/^[A-Z][A-Z0-9]*[0-9](?![\s\S])/.test(menu)) throw new Error("Invalid proposal menu ID (expected e.g. MSP001)");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(?![\s\S])/.test(item)) throw new Error("Invalid proposal item key");
  if (words.includes("<!-- jstack:spec-card-")) throw new Error("Proposal words contain a reserved spec-card marker");
  return { menu, item, words, title: oneLine(field("title"), "The title", 120), checkText: oneLine(field("checkText"), "The check text") };
}

function checkCardPaths(board: string, project: string, managed: boolean) {
  const area = path.join(board, project);
  if (!stat(area)?.isDirectory() || !stat(path.join(area, "README.md"))?.isFile())
    throw new Error("The project area and README must be a plain directory and file");
  if (!managed) {
    for (const entry of fs.readdirSync(board, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error(`Unexpected link in the plans board: ${entry.name}`);
      if (entry.isDirectory() && entry.name !== project && stat(path.join(board, entry.name, "cards")))
        throw new Error(`The pilot allows only its registered card area: ${project}`);
    }
  }
  const cards = path.join(area, "cards");
  const directory = stat(cards);
  if (!directory) return;
  if (!directory.isDirectory()) throw new Error(`Expected a cards directory: ${cards}`);
  for (const entry of fs.readdirSync(cards, { withFileTypes: true })) {
    if (entry.name.endsWith(".md") && !entry.isFile()) throw new Error(`Expected a regular card file: ${path.join(cards, entry.name)}`);
  }
}

function committed(plans: string, card: Card, base = "HEAD") {
  const head = git(plans, ["--no-replace-objects", "show", `${base}:${card.file}`]);
  if (head.status !== 0 || !clean(plans, card.file) || head.stdout !== fs.readFileSync(path.join(plans, card.file), "utf8")) {
    throw new Error(`${card.id} must be a committed, unmodified card`);
  }
}

function linkMenu(file: string, text: string) {
  const current = stat(file);
  if (current) {
    if (!current.isFile() || fs.readFileSync(file, "utf8") !== text) throw new Error(`Menu conflict at ${file}; the card is already saved`);
    return;
  }
  const temp = fs.mkdtempSync(path.join(path.dirname(file), ".spec-card-"));
  const draft = path.join(temp, "menu");
  try {
    fs.writeFileSync(draft, text, { flag: "wx" });
    fs.linkSync(draft, file);
  } finally {
    if (stat(draft)) fs.unlinkSync(draft);
    fs.rmdirSync(temp);
  }
}

type Scope = Admission | ManagedAdmission;

function acceptedPolicy(code: string, revision: string) {
  const read = (...args: string[]) => git(code, ["--no-replace-objects", "--no-lazy-fetch", "--literal-pathspecs", ...args]);
  const file = "jstack-checks.json";
  const tree = read("ls-tree", "-z", revision, "--", file);
  const blob = /^100644 blob ([a-f0-9]+)\tjstack-checks\.json\0$/.exec(tree.stdout)?.[1];
  if (tree.status !== 0 || !blob) throw new Error(`Commit a regular ${file} at the accepted check revision`);
  const body = read("cat-file", "blob", blob);
  if (body.status !== 0 || Buffer.byteLength(body.stdout) > 32 << 10) throw new Error(`Cannot read ${file} at the accepted check revision`);
  const policy = JSON.parse(body.stdout);
  if (!policy || typeof policy.bundle !== "string" || !policy.bundle || typeof policy.frozen !== "string" ||
      !Array.isArray(policy.checks) || policy.checks.length === 0 || !policy.checks.every((entry: unknown) =>
        Array.isArray(entry) && entry.length > 0 && entry.every(arg => typeof arg === "string"))) {
    throw new Error(`Invalid accepted ${file} policy`);
  }
  return `Accepted check policy: \`${file}\` at \`${revision}\` (blob \`${blob}\`).`;
}

export function planManagedPublication(scope: ManagedAdmission, input: unknown, base: string) {
  return applyPublication(scope.code, scope.project, () => scope, () => parseProposal(input), base);
}

export type ManagedPublicationRecord = { path: string; text: string; subject: string; card: string };

// Verify the bytes that will be committed, not the working files or a
// claim made by the proposal. Only the fixed installed writer calls this.
export function proveManagedPublication(scope: ManagedAdmission, base: string, tree: string, record: ManagedPublicationRecord) {
  const ids = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  if (!ids.test(base) || !ids.test(tree) || base.length !== tree.length) throw new Error("Expected an exact plans base and staged tree");
  const read = (revision: string, file: string) => {
    const run = (...args: string[]) => git(scope.plans, ["--no-replace-objects", "--no-lazy-fetch", "--literal-pathspecs", ...args]);
    const item = run("ls-tree", "-z", revision, "--", file);
    const raw = /^100644 blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(item.stdout);
    if (item.status !== 0 || !raw || raw[2] !== file || !ids.test(raw[1]!)) throw new Error(`Expected a regular plans blob at ${file}`);
    const blob = raw[1]!;
    const bytes = run("cat-file", "blob", blob);
    if (bytes.status !== 0) throw new Error(`Cannot read the plans blob at ${file}`);
    return { blob, text: bytes.stdout };
  };
  const prefix = `${DIR}/${scope.project}/`;
  const id = path.basename(record.card, ".md");
  if (!ID.test(id) || record.card !== `${prefix}cards/${id}.md`) throw new Error("Publication card is outside the admitted project");
  const menu = record.path === record.card ? null : new RegExp(`^${prefix}menus/([A-Z][A-Z0-9]*[0-9])-spec-card\\.md$`).exec(record.path);
  if (record.path !== record.card && !menu) throw new Error("Publication menu is outside the admitted project");
  const staged = read(tree, record.path);
  if (staged.text !== record.text) throw new Error("Staged publication bytes do not match the prepared record");
  // The menu's card is read from the staged tree, which holds it whether it was committed before (the settled route)
  // or is committed with the menu (a bound kitchen's one Plans writer commit).
  const parsed = parseCard(menu ? read(tree, record.card).text : staged.text, record.card);
  const pinned = marker(requirementTag, { requirement: scope.requirement, digest: scope.requirementDigest });
  if (!parsed.ok || parsed.card.id !== id || parsed.card.area !== scope.project || parsed.card.archived || !hasMarker(parsed.card, pinned)) {
    throw new Error("Publication does not cover the admitted requirement with an in-scope committed card");
  }
  if (menu) {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(staged.text);
    const meta = front && parseYaml(front[1]!);
    if (meta?.key !== menu[1] || !Array.isArray(meta.cards) || meta.cards.length !== 1 || meta.cards[0]?.id !== id ||
        !staged.text.endsWith(`\n[Open ${id}](../cards/${id}.md).\n`) || !staged.text.split("\n").includes(pinned)) {
      throw new Error("Staged menu does not link its admitted committed card");
    }
    return { blob: staged.blob, message: `${record.subject}\n` };
  }
  if (parsed.card.status !== "idea" || parsed.card.agent !== "Chiperus" || parsed.card.priority !== null || parsed.card.acceptance.length) {
    throw new Error("Managed publication only proposes an unapproved Idea");
  }
  const key = cardKey(scope.plans, true);
  if (!key) throw new Error("The admitted plans checkout has no valid card write key");
  return { blob: staged.blob, message: `${record.subject}\n\n${cardWriteLine(key, record.path, "0".repeat(base.length), staged.blob)}\n` };
}

async function applyPublication(code: string, project: string, current: () => Scope, readProposal: (plans: string) => Proposal, base?: string) {
  const initial = current();
  const { plans, spec, revision, requirement } = initial;
  const managed = "checkRevision" in initial ? initial : undefined;
  const policy = managed && acceptedPolicy(code, managed.checkRevision);
  const input = readProposal(plans);
  const recheck = () => {
    if (base) {
      if (git(plans, ["rev-parse", "--verify", "HEAD"]).stdout.trim() !== base) throw new Error("The plans ref moved while preparing publication");
    } else if (JSON.stringify(current()) !== JSON.stringify(initial)) throw new Error("Spec-card admission changed; retry with the current decision");
  };
  const board = path.join(plans, DIR);
  const lock = path.join(plans, ".git", "jstack-spec-card.lock");
  recheck();
  if (!managed) {
    try {
      fs.mkdirSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new Error(`Spec-card publication is locked at ${lock}; clear it only after confirming no writer is active`);
    }
  }
  try {
    // Keep the shared writer in the admitted Git repo, not a nested or ignored board repo.
    if (stat(path.join(board, ".git")) || git(plans, ["check-ignore", "-q", "--", `${DIR}/`]).status !== 1) {
      throw new Error("The plans board must use the admitted checkout's Git history");
    }
    const keys = path.join(plans, ".git", "jstack");
    const keyDir = stat(keys);
    if (keyDir && (!keyDir.isDirectory() || stat(path.join(keys, "card.key"))?.isFile() === false)) {
      throw new Error("The plans checkout's card key must stay inside its Git directory");
    }
    checkCardPaths(board, project, !!managed);
    const area = `${DIR}/${project}/cards/`;
    if (git(plans, ["diff", "--quiet", "HEAD", "--", area]).status !== 0) throw new Error(`Commit or restore changes in ${area} before publishing`);
    const { cards, problems } = await loadCards(plans, DIR, managed ? project : undefined);
    const problem = problems.find((p) => p.file.startsWith(area));
    if (problem) throw new Error(`${problem.file}: ${problem.why}`);
    const origin = marker(originTag, { project, menu: input.menu, item: input.item });
    const pinned = marker(requirementTag, managed ? { requirement, digest: managed.requirementDigest } : { spec, revision, requirement });
    const local = cards.filter((card) => card.file.startsWith(area));
    if (local.some((card) => card.area !== project)) throw new Error(`A card in ${area} names a different project`);
    const originated = local.filter((card) => hasMarker(card, origin));
    if (originated.length > 1) throw new Error("More than one card has this spec-card origin");
    const covers = (card: Card) => !card.archived && hasMarker(card, pinned);
    let card = originated[0];
    if (card && !covers(card)) throw new Error(`${card.id} no longer covers this pinned requirement`);
    if (!card) {
      const covering = local.filter(covers);
      if (covering.length > 1) throw new Error("More than one card covers this pinned requirement; resolve the conflict before publishing");
      card = covering[0];
    }

    const menu = `${DIR}/${managed ? `${project}/` : ""}menus/${input.menu}-spec-card.md`;
    const destination = path.join(plans, menu);
    const menus = path.dirname(destination);
    const directory = stat(menus);
    if (directory && !directory.isDirectory()) throw new Error(`Expected a menu directory: ${menus}`);
    if (directory && fs.readdirSync(menus).some((name) => name.startsWith(`${input.menu}-`) && name.endsWith(".md") && name !== path.basename(menu))) {
      throw new Error(`A different menu already uses ${input.menu}`);
    }
    if (managed && git(plans, ["check-ignore", "-q", "--", menu]).status !== 1) throw new Error(`Track the managed menu at ${menu}`);
    if (!card && stat(destination)) throw new Error(`Menu conflict at ${menu}; no matching card was found`);

    const reference = (dir: string) => {
      const source = path.relative(dir, path.join(code, spec));
      const url = source.split(path.sep).map((segment) => encodeURIComponent(segment).replaceAll("(", "%28").replaceAll(")", "%29")).join("/");
      return `[Requirement ${requirement}](${url}) at \`${revision}\`.`;
    };
    const created = !card;
    const title = (c: Card) => scalar(managed ? input.title : c.title);
    const menuText = (c: Card) => `---\nkey: ${input.menu}\ntitle: ${title(c)}\ncards:\n  - id: ${c.id}\n    title: ${title(c)}\n    slices: []\n---\n\n${origin}\n${pinned}\n\n${reference(menus)}\n\n${policy ? `${policy}\n\n` : ""}[Open ${c.id}](${path.relative(menus, path.join(plans, c.file))}).\n`;
    const menuRecord = (c: Card) => ({ path: menu, text: menuText(c), subject: `plans: link ${path.basename(menu, ".md")}`, card: c.file });
    if (!card) {
      const checkLine = policy ? `Focused check: ${input.checkText}\n\n${policy}` : `Focused check: ${input.checkText}\n\n    ${"check" in initial ? initial.check.replaceAll("\n", "\n    ") : ""}`;
      recheck();
      // Publication records the check policy without accepting an executable card check or moving to Ready.
      const draft = {
        area: project, title: input.title,
        body: `${origin}\n${pinned}\n\n${reference(path.join(plans, area))}\n\n${checkLine}\n\n${input.words}\n`,
      };
      const actor = { kind: "agent", name: managed ? "Chiperus" : "Chiperus pilot" } as const;
      if (base) {
        const card = await prepareCard(plans, draft, actor);
        recheck();
        // `then` is the menu linking the new card, for a writer that commits both at once (a bound kitchen's Plans
        // writer). The settled route commits the card first and plans the menu again at the new tip.
        return { card: card.id, menu, created, record: { path: card.file, text: serialiseCard(card), subject: `card: ${card.id} ${card.log[0]!.text}`, card: card.file }, then: menuRecord(card) };
      }
      card = await create(plans, draft, actor);
      if (git(plans, ["check-ignore", "-q", "--", card.file]).status === 0) {
        const orphan = path.join(plans, card.file);
        if (stat(orphan)?.isFile() && fs.readFileSync(orphan, "utf8") === serialiseCard(card)) fs.unlinkSync(orphan);
        throw new Error(`The plans checkout ignores ${card.file}; track card files before publishing`);
      }
    }
    recheck();
    if (!stat(path.join(plans, card.file))?.isFile()) throw new Error(`${card.id} is not a regular card file`);
    committed(plans, card, base);

    const text = menuText(card);
    if (managed) recheck();
    if (base) {
      const saved = git(plans, ["--no-replace-objects", "show", `${base}:${menu}`]);
      if (saved.status === 0) {
        if (saved.stdout !== text || !clean(plans, menu)) throw new Error(`Menu conflict at ${menu}`);
        return { card: card.id, menu, created };
      }
      if (stat(destination)) throw new Error(`Menu conflict at ${menu}; the card is already saved`);
      return { card: card.id, menu, created, record: menuRecord(card) };
    }
    if (!stat(menus)) fs.mkdirSync(menus);
    linkMenu(destination, text);
    return { card: card.id, menu, created };
  } finally {
    if (!managed) fs.rmdirSync(lock);
  }
}

if (path.basename(process.argv[1] ?? "") === "spec-card-publish.ts") {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 3) throw new Error("Usage: spec-card-publish.ts CODE_ROOT PROJECT PROPOSAL.json");
    const [code, project, file] = args as [string, string, string];
    console.log(JSON.stringify(await applyPublication(code, project, () => admit(code, project), (plans) => proposal(code, plans, file))));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 3;
  }
}
