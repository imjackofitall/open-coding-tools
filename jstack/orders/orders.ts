#!/usr/bin/env node
// Orders: the check and the board for a kitchen's .plans/. Plain Node 24 or later runs it: no build, no deps.
//
//   orders.ts check              every breach of the cards and plan files, each with its fix; exit 1 if any
//   orders.ts board [--write]    the board, made from the cards and plans; --write puts it in .plans/README.md
//                                between <!-- board:start --> and <!-- board:end -->, so it never drifts
//   orders.ts stale [--days N]   doing and review cards not updated in N days (default 3); exit 1 if any
//   orders.ts new < card.yaml    a new card from YAML on stdin: title, area, owner (the human), and optional
//                                size, status (idea or shaping), acceptance and body; prints its id
//
// Every verb takes --kitchen DIR (default: the nearest folder up from here with a .plans/) and --json.
// It reads:
//   .plans/<area>/README.md                 front matter prefix (the area's id prefix), title and status
//   .plans/<area>/cards/<ID>.md             cards, through the one card library, dashboard/core/cards/
//   .plans/<area>/plans/<ID> - <title>.md   plan files: front matter id, title and status
// Exit codes and the --json envelope follow cli/CONTRACT.md.
import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = path.join(HERE, "orders.ts");
const DONE = 0, ISSUES = 1, COULD_NOT_RUN = 2, REFUSED = 3;
const START = "<!-- board:start -->", END = "<!-- board:end -->";
const PARKED = ["deferred", "parked", "done", "archived"];
const LANES = [["review", "Review"], ["doing", "Doing"], ["ready", "Ready"], ["shaping", "Shaping"], ["idea", "Ideas"]] as const;
const PLAN_NAME = /^([A-Z]+[0-9]+) - (.+)\.md$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const NEW_KEYS = ["title", "area", "owner", "size", "status", "acceptance", "body"];

// The card library sits beside jstack's orders/ in jstack (../dashboard) and a level up in a kitchen
// (kitchen/orders/ and dashboard/), as jstack.py sync lays them out. That choice is made at run time, and the
// resolve hook below must be in place first, so the library is loaded with import(), not a static import.
const LIB = [path.join(HERE, "../dashboard/core/cards"), path.join(HERE, "../../dashboard/core/cards")].find((d) => fs.existsSync(path.join(d, "index.ts")));
// Until the library's own imports name their .ts files, let Node find them. Remove once they do.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "ERR_MODULE_NOT_FOUND") || !/^\.\.?\//.test(spec) || path.extname(spec)) throw e;
      return next(`${spec}.ts`, ctx);
    }
  },
});

type Card = {
  id: string; title: string; area: string; status: string; owner: string; agent: string | null; size: string | null;
  created: string; updated: string; body: string; file: string;
  acceptance: { id: string; text: string; how: string; command: string | null; claim: { by: string } | null; verified: { result: string; by: string } | null }[];
  suggestions: { id: string; state: string }[];
  log: { at: string; by: string; text: string }[];
};
type Lib = {
  ID: RegExp; SIZES: readonly string[];
  parseCard(text: string, file: string): { ok: true; card: Card } | { ok: false; file: string; why: string };
  canMove(card: Card, to: string, who: { kind: string; name: string }): string | null;
};
type Store = {
  create(root: string, input: { area: string; title: string; body?: string }, who: { kind: string; name: string }): Promise<Card>;
  change(root: string, id: string, action: object, who: { kind: string; name: string }): Promise<Card>;
};
type Problem = { code: string; message: string; fix: string };
type Entry = { path: string; card: Card | null; why: string | null };
type Plan = { path: string; front: Record<string, string> | null };
type Area = { name: string; dir: string; readme: Record<string, string> | null | "bad"; prefix: string | null; status: string; title: string; parked: boolean; cards: Entry[]; plans: Plan[] };

class Failed extends Error {
  exit: number;
  error: Problem;
  constructor(exit: number, code: string, message: string, fix: string) {
    super(message);
    this.exit = exit;
    this.error = { code, message, fix };
  }
}

const stamp = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "Z");
const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
const s = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

let lib: Lib;

// --- reading the kitchen ------------------------------------------------------------------------------

/** The top-level `key: value` lines of a markdown file's front matter, or null when it has none. */
function front(file: string): Record<string, string> | null {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  if (lines[0]?.trim() !== "---") return null;
  const out: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") return out;
    const m = /^([A-Za-z_][\w-]*):[ \t]*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = /^(['"]).*\1$/.test(m[2]!) && m[2]!.length > 1 ? m[2]!.slice(1, -1) : m[2]!;
  }
  return null;
}

const mdFiles = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".md")).sort() : []);
const num = (id: string) => Number(id.slice(id.lastIndexOf("-") + 1)) || 0;

class Kitchen {
  root: string;
  arg: string | undefined;
  dir: string;
  areas: Area[] = [];

  constructor(root: string, arg: string | undefined) {
    this.root = root;
    this.arg = arg;
    this.dir = path.join(root, ".plans");
    for (const name of fs.readdirSync(this.dir).sort()) {
      const dir = path.join(this.dir, name);
      if (!fs.statSync(dir).isDirectory() || !["cards", "plans"].some((d) => fs.existsSync(path.join(dir, d)))) continue;
      const readmePath = path.join(dir, "README.md");
      const readme = fs.existsSync(readmePath) ? (front(readmePath) ?? "bad") : null;
      const fm = readme && readme !== "bad" ? readme : {};
      const cards = mdFiles(path.join(dir, "cards")).map((n): Entry => {
        const file = path.join(dir, "cards", n);
        const parsed = lib.parseCard(fs.readFileSync(file, "utf8"), this.rel(file));
        return parsed.ok ? { path: file, card: parsed.card, why: null } : { path: file, card: null, why: parsed.why };
      });
      cards.sort((a, b) => num(a.card?.id ?? path.basename(a.path, ".md")) - num(b.card?.id ?? path.basename(b.path, ".md")));
      const plans = mdFiles(path.join(dir, "plans")).map((n): Plan => ({ path: path.join(dir, "plans", n), front: front(path.join(dir, "plans", n)) }));
      const status = fm.status ?? "";
      this.areas.push({ name, dir, readme, prefix: fm.prefix || null, status, title: fm.title || name, parked: PARKED.includes(status.toLowerCase()), cards, plans });
    }
  }

  rel(p: string) {
    return path.relative(this.root, p).split(path.sep).join("/");
  }

  /** The exact command to run one of this script's verbs on this kitchen. */
  orders(verb: string) {
    return `node ${q(SELF)} ${verb}${this.arg === undefined ? "" : ` --kitchen ${q(this.arg)}`}`;
  }

  cards(parked = false): [Area, Card][] {
    return this.areas.filter((a) => a.parked === parked).flatMap((a) => a.cards.flatMap((e): [Area, Card][] => (e.card ? [[a, e.card]] : [])));
  }
}

function findKitchen(arg: string | undefined): Kitchen {
  let root = path.resolve(arg ?? ".");
  if (arg === undefined) {
    for (let d = root; ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, ".plans"))) {
        root = d;
        break;
      }
      if (d === path.dirname(d)) break;
    }
  }
  if (!fs.statSync(path.join(root, ".plans"), { throwIfNoEntry: false })?.isDirectory())
    throw new Failed(COULD_NOT_RUN, "no-plans", `${root} has no .plans/ folder`, "run it from the kitchen's root, or pass --kitchen <the kitchen's root>");
  return new Kitchen(root, arg);
}

// --- the check ----------------------------------------------------------------------------------------

function check(k: Kitchen): Problem[] {
  const out: Problem[] = [];
  const seen = new Map<string, string>();
  const breach = (code: string, file: string, message: string, fix: string) => out.push({ code, message: `${k.rel(file)}: ${message}`, fix });
  const unique = (id: string, file: string) => {
    const other = seen.get(id);
    if (other) breach("duplicate-id", file, `${id} is also the id of ${other}`, "give one of them the area's next free id; ids are never reused");
    else seen.set(id, k.rel(file));
  };
  for (const a of k.areas) {
    const readme = path.join(a.dir, "README.md");
    if (a.readme === null) breach("no-area-readme", readme, `the area ${a.name} has cards or plans but no README`, `write ${k.rel(readme)}, opening with front matter: title, prefix and status`);
    else if (a.readme === "bad") breach("bad-readme", readme, "the front matter does not open and close with a --- line", `open ${k.rel(readme)} with front matter between --- lines: title, prefix and status`);
    else if (!a.prefix) breach("no-prefix", readme, "the front matter has no prefix, the area's id prefix (like STU)", `add prefix: <LETTERS> to the front matter of ${k.rel(readme)}`);
    for (const e of a.cards) checkCard(k, a, e, breach, unique);
    for (const p of a.plans) checkPlan(k, a, p, breach, unique);
  }
  checkBoard(k, breach);
  return out;
}

type Breach = (code: string, file: string, message: string, fix: string) => void;

function checkCard(k: Kitchen, a: Area, e: Entry, breach: Breach, unique: (id: string, file: string) => void) {
  const rel = k.rel(e.path);
  const c = e.card;
  if (!c) return breach("bad-card", e.path, e.why ?? "not a card", `fix ${rel}: the card format is in dashboard/core/cards/card.ts`);
  unique(c.id, e.path);
  if (c.area !== a.name) breach("area-mismatch", e.path, `area is ${c.area} but the card is in ${a.name}/`, `set area: ${a.name} in ${rel}`);
  if (a.prefix && !c.id.startsWith(`${a.prefix}-`)) {
    const next = `${a.prefix}-${Math.max(0, ...a.cards.filter((x) => x.card?.id.startsWith(`${a.prefix}-`)).map((x) => num(x.card!.id))) + 1}`;
    breach("wrong-prefix", e.path, `${c.id} does not start with the area's prefix, ${a.prefix}-`, `set id: ${next} in ${rel}, then git mv ${q(rel)} ${q(`${k.rel(path.dirname(e.path))}/${next}.md`)}`);
  }
  if (!TIME.test(c.created) || !TIME.test(c.updated) || c.updated < c.created)
    breach("bad-time", e.path, "created and updated are UTC times like 2026-11-30T12:00:00Z, updated not before created", `set created: and updated: in ${rel}`);
  const human = { kind: "human", name: c.owner };
  // Ready and done must be where a human could have moved the card: the library's own rule.
  if (c.status === "ready" || c.status === "done") {
    const why = lib.canMove({ ...c, status: c.status === "ready" ? "shaping" : "review" }, c.status, human);
    if (why) breach(c.status === "done" ? "done-unverified" : "not-ready", e.path, `${c.id} is ${c.status}, but ${why}`, `a human finishes ${c.id} on the board, or moves it back to ${c.status === "done" ? "review" : "shaping"}`);
  }
  if ((c.status === "doing" || c.status === "review") && !c.agent)
    breach("no-agent", e.path, `${c.id} is ${c.status} but no agent has it`, `a human moves ${c.id} back to ready, so an agent can take it`);
  const workers = new Set([c.agent, ...c.acceptance.map((i) => i.claim?.by)].filter((w): w is string => !!w));
  for (const i of c.acceptance)
    if (i.verified && workers.has(i.verified.by))
      breach("self-verified", e.path, `${i.id} was verified by ${i.verified.by}, who did the work; agents never verify`, `a human, not ${i.verified.by}, verifies ${i.id} on the board`);
  for (const l of c.log) {
    const to = /^moved to (ready|done)$/.exec(l.text)?.[1];
    if (to && workers.has(l.by)) breach("agent-moved", e.path, `${l.by}, who did the work, moved ${c.id} to ${to} at ${l.at}; only a human does`, `a human moves ${c.id} on the board`);
  }
}

function checkPlan(k: Kitchen, a: Area, p: Plan, breach: Breach, unique: (id: string, file: string) => void) {
  const rel = k.rel(p.path);
  const dir = k.rel(path.dirname(p.path));
  const m = PLAN_NAME.exec(path.basename(p.path));
  if (!m) breach("bad-plan-name", p.path, "a plan's file is named '<ID> - <title>.md', like 'STU002 - Routing matrix.md'", `git mv ${q(rel)} ${q(`${dir}/<ID> - <title>.md`)}`);
  if (!p.front) return breach("bad-plan", p.path, "the front matter does not open and close with a --- line", `open ${rel} with front matter between --- lines: id, title and status`);
  const gaps = ["id", "title", "status"].filter((key) => !p.front![key]);
  if (gaps.length) breach("bad-plan", p.path, `the front matter has no ${gaps.join(", ")}`, `add ${gaps.join(", ")} to the front matter of ${rel}`);
  const id = p.front.id;
  if (!id) return;
  unique(id, p.path);
  if (m && id !== m[1]) breach("plan-id-mismatch", p.path, `the file says ${m[1]} but the front matter says ${id}`, `git mv ${q(rel)} ${q(`${dir}/${id} - ${m[2]}.md`)}`);
  if (a.prefix && !new RegExp(`^${a.prefix}[0-9]+$`).test(id))
    breach("wrong-prefix", p.path, `${id} is not the area's prefix, ${a.prefix}, and a number`, `give it the area's next free id in its front matter and file name`);
}

// --- the board ----------------------------------------------------------------------------------------

const linkText = (t: string) => t.replace(/[\\[\]]/g, (c) => `\\${c}`);

/** The board, made from the cards and plans alone: the same files always give the same bytes. */
function render(k: Kitchen): string {
  const lines = ["Made by `orders.ts board --write` from the cards and plans. Edit those, not this.", ""];
  const live = k.cards();
  for (const [status, heading] of LANES) {
    const rows = live.filter(([, c]) => c.status === status);
    if (!rows.length) continue;
    lines.push(`## ${heading}`, "");
    for (const [a, c] of rows) {
      const bits = [c.owner];
      if (c.size) bits.push(c.size);
      if (c.acceptance.length) bits.push(`${c.acceptance.filter((i) => i.verified?.result === "pass").length}/${c.acceptance.length} verified`);
      if (c.agent) bits.push(`agent ${c.agent}`);
      const open = c.suggestions.filter((x) => x.state === "open").length;
      if (open) bits.push(`${s(open, "suggestion")} open`);
      lines.push(`- \`${c.id}\` [${linkText(c.title)}](${a.name}/cards/${c.id}.md) · ${bits.join(" · ")}`);
    }
    lines.push("");
  }
  const plans = k.areas.filter((a) => !a.parked).flatMap((a) => a.plans.filter((p) => p.front?.id && p.front.status?.toLowerCase() !== "done").map((p) => [a, p] as const));
  if (plans.length) {
    lines.push("## Plans", "");
    for (const [a, p] of plans)
      lines.push(`- \`${p.front!.id}\` [${linkText(p.front!.title || p.front!.id!)}](<${a.name}/plans/${path.basename(p.path)}>) · ${p.front!.status || "no status"}`);
    lines.push("");
  }
  const done = live.filter(([, c]) => c.status === "done").length;
  if (done) lines.push("## Done", "", `${s(done, "card")}, kept in their areas.`, "");
  const parked = k.areas.filter((a) => a.parked);
  if (parked.length) {
    lines.push("## Parked", "");
    for (const a of parked) {
      const what = [a.cards.length ? s(a.cards.length, "card") : "", a.plans.length ? s(a.plans.length, "plan") : ""].filter(Boolean);
      lines.push(`- [${linkText(a.title)}](${a.name}/README.md) · ${a.status} · ${what.join(", ")}`);
    }
    lines.push("");
  }
  if (lines.length === 2) lines.push("No cards or plans yet. Make a card with `orders.ts new`.", "");
  return `${START}\n${lines.join("\n")}${END}`;
}

/** Where the board is in the README text: null when there is none, "broken" when the markers are. */
function region(text: string): [number, number] | null | "broken" {
  const starts = [...text.matchAll(/<!-- board:start\b/g)].map((m) => m.index);
  const ends = [...text.matchAll(new RegExp(END, "g"))].map((m) => m.index);
  if (!starts.length && !ends.length) return null;
  if (starts.length !== 1 || ends.length !== 1 || ends[0]! < starts[0]!) return "broken";
  return [starts[0]!, ends[0]! + END.length];
}

function markersFix(k: Kitchen, readme: string) {
  return `leave one ${START} line and one ${END} line after it in ${k.rel(readme)}, then ${k.orders("board --write")}`;
}

function checkBoard(k: Kitchen, breach: Breach) {
  const readme = path.join(k.dir, "README.md");
  const text = fs.existsSync(readme) ? fs.readFileSync(readme, "utf8") : "";
  const r = region(text);
  if (r === null) breach("no-board", readme, "there is no board", k.orders("board --write"));
  else if (r === "broken") breach("board-markers", readme, `the board needs one ${START} line and one ${END} line after it`, markersFix(k, readme));
  else if (text.slice(r[0], r[1]) !== render(k)) breach("board-stale", readme, "the board does not match the cards and plans", k.orders("board --write"));
}

/** Writes the board into .plans/README.md, adding the markers at the end when there are none. Words outside
 *  the markers are never touched. True when the file changed. */
function writeBoard(k: Kitchen): boolean {
  const readme = path.join(k.dir, "README.md");
  const had = fs.existsSync(readme);
  const text = had ? fs.readFileSync(readme, "utf8") : "# Plans\n";
  const r = region(text);
  if (r === "broken") throw new Failed(COULD_NOT_RUN, "board-markers", `${k.rel(readme)} needs one ${START} line and one ${END} line after it`, markersFix(k, readme));
  const board = render(k);
  const next = r === null ? `${text.replace(/\n*$/, "")}\n\n${board}\n` : text.slice(0, r[0]) + board + text.slice(r[1]);
  if (had && next === text) return false;
  const tmp = `${readme}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, next);
  fs.renameSync(tmp, readme);
  return true;
}

// --- stale cards --------------------------------------------------------------------------------------

function stale(k: Kitchen, days: number) {
  const rows = [], errors: Problem[] = [];
  for (const [a, c] of k.cards()) {
    const age = (Date.now() - Date.parse(c.updated)) / 86_400_000;
    if (!["doing", "review"].includes(c.status) || !(age > days)) continue;
    const d = Math.floor(age);
    rows.push({ id: c.id, status: c.status, agent: c.agent, owner: c.owner, updated: c.updated, days: d, path: `.plans/${a.name}/cards/${c.id}.md` });
    errors.push(
      c.status === "doing"
        ? { code: "stale", message: `${c.id} has been in doing for ${s(d, "day")} with no change`, fix: `${c.agent ?? "its agent"} logs on ${c.id} where it stands, or tells ${c.owner} it has stopped` }
        : { code: "stale", message: `${c.id} has waited ${s(d, "day")} for review`, fix: `tell ${c.owner}: ${c.id} waits for them to verify it on the board` },
    );
  }
  return { rows, errors };
}

// --- a new card ---------------------------------------------------------------------------------------

/** The spec on stdin: YAML (or JSON), optionally followed by a --- line and the body. */
function parseSpec(text: string): { spec: Record<string, unknown>; body: string | null } {
  const yaml = createRequire(path.join(LIB!, "card.ts"))("yaml") as { parse(t: string): unknown };
  const lines = text.split("\n");
  if (lines[0]?.trim() === "---") lines.shift();
  const cut = lines.findIndex((l) => l.trim() === "---");
  let spec: unknown;
  try {
    spec = yaml.parse(lines.slice(0, cut < 0 ? undefined : cut).join("\n"));
  } catch (e) {
    throw new Failed(COULD_NOT_RUN, "bad-spec", `the YAML on stdin does not parse: ${(e as Error).message.split("\n")[0]}`, "fix the input and run it again");
  }
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new Failed(COULD_NOT_RUN, "bad-spec", "stdin holds no card", "give title, area and owner, one per line, like title: <text>");
  const after = cut < 0 ? "" : lines.slice(cut + 1).join("\n").replace(/^\n+|\n+$/g, "");
  return { spec: spec as Record<string, unknown>, body: after || null };
}

async function newCard(k: Kitchen, text: string) {
  const { spec, body: after } = parseSpec(text);
  const bad = (message: string, fix = "fix the input and run it again") => new Failed(COULD_NOT_RUN, "bad-spec", message, fix);
  const extra = Object.keys(spec).filter((key) => !NEW_KEYS.includes(key));
  if (extra.length) throw bad(`unknown keys: ${extra.join(", ")}; a new card takes ${NEW_KEYS.join(", ")}`);
  const gaps = ["title", "area", "owner"].filter((key) => typeof spec[key] !== "string" || !spec[key]);
  if (gaps.length) throw bad(`the card needs ${gaps.join(", ")}`, "give title, area and owner, one per line, like title: <text>");
  const status = (spec.status as string | undefined) ?? "idea";
  if (status !== "idea" && status !== "shaping")
    throw new Failed(REFUSED, "human-only", `a new card starts as an idea or shaping, not ${status}; only a human moves it on, on the board`, "run it again with status: idea or status: shaping");
  const size = (spec.size as string | null | undefined) ?? null;
  if (size !== null && !lib.SIZES.includes(size)) throw bad(`size is ${size}; it is ${lib.SIZES.join(", ")}`);
  const items = (spec.acceptance ?? []) as { text?: unknown; how?: unknown; command?: unknown }[];
  if (!Array.isArray(items) || items.some((i) => typeof i?.text !== "string" || !i.text || ![undefined, "command", "look"].includes(i.how as string) || (i.how === "command" && !i.command)))
    throw bad("each acceptance item needs text, and how: command with its command, or how: look");
  const body = (spec.body as string | undefined) ?? after;
  const who = { kind: "human", name: spec.owner as string };
  const store = (await import(pathToFileURL(path.join(LIB!, "store.ts")).href)) as Store;
  let card: Card;
  try {
    card = await store.create(k.root, { area: spec.area as string, title: spec.title as string, body: body ? `${body}\n` : "" }, who);
    if (size) card = await store.change(k.root, card.id, { do: "size", size }, who);
    for (const i of items)
      card = await store.change(k.root, card.id, { do: "addItem", text: i.text, how: i.how ?? (i.command ? "command" : "look"), command: i.command ?? null }, who);
    if (status === "shaping") card = await store.change(k.root, card.id, { do: "move", to: "shaping" }, who);
  } catch (e) {
    throw new Failed(REFUSED, "refused", (e as Error).message, `fix the input and run ${k.orders("new")} again`);
  }
  let board: string;
  try {
    board = writeBoard(new Kitchen(k.root, k.arg)) ? "written" : "unchanged";
  } catch (e) {
    board = `not written: ${(e as Failed).error?.message ?? (e as Error).message}`;
  }
  return { id: card.id, path: card.file, board };
}

// --- the command line ---------------------------------------------------------------------------------

const VERBS: Record<string, string> = {
  check: "every breach of the cards and plan files, each with its fix",
  board: "the board; --write puts it in .plans/README.md",
  stale: "doing and review cards untouched for --days (3)",
  new: "a new card from YAML on stdin",
};

function args(argv: string[]) {
  const [verb, ...rest] = argv;
  const a = { verb: verb ?? "", kitchen: undefined as string | undefined, json: false, write: false, days: 3, help: false };
  for (let n = 0; n < rest.length; n++) {
    const f = rest[n];
    if (f === "--json") a.json = true;
    else if (f === "--write" && verb === "board") a.write = true;
    else if (f === "--kitchen" && rest[n + 1] !== undefined) a.kitchen = rest[++n];
    else if (f === "--days" && verb === "stale" && Number(rest[n + 1]) >= 0) a.days = Number(rest[++n]);
    else if (f === "--help" || f === "-h") a.help = true;
    else throw new Failed(COULD_NOT_RUN, "bad-args", `${f} is not an option of ${verb}`, `node ${q(SELF)} --help`);
  }
  if (!(a.verb in VERBS)) throw new Failed(COULD_NOT_RUN, "bad-args", a.verb ? `${a.verb} is not a verb` : "no verb given", `node ${q(SELF)} --help`);
  return a;
}

function summary(verb: string, env: { exit: number; data: Record<string, unknown> | null }) {
  const d = env.data as Record<string, never> | null;
  if (!d) return `${verb}: ${env.exit === REFUSED ? "refused" : "could not run"}`;
  if (verb === "check")
    return d.breaches ? `${s(d.breaches, "breach").replace("breachs", "breaches")} in ${s(d.cards, "card")} and ${s(d.plans, "plan")}` : `ok: ${s(d.cards, "card")} and ${s(d.plans, "plan")} in ${s(d.areas, "area")}, and the board matches`;
  if (verb === "board") return "written" in d ? (d.written ? "board written" : "board unchanged") : d.board;
  if (verb === "stale") return (d.stale as unknown[]).length ? `${s((d.stale as unknown[]).length, "card")} untouched for more than ${s(d.days, "day")}` : "no stale cards";
  return `${d.id} ${d.path} (board ${d.board})`;
}

async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.log(`node orders.ts <verb> [--kitchen DIR] [--json]\n${Object.entries(VERBS).map(([v, about]) => `  ${v.padEnd(6)} ${about}`).join("\n")}`);
    return DONE;
  }
  let verb = argv[0]!, json = argv.includes("--json");
  let data: Record<string, unknown> | null = null, errors: Problem[] = [], code = DONE, sources: { source: string; readAt: string }[] = [];
  try {
    const a = args(argv);
    verb = a.verb;
    json = a.json;
    if (!LIB) throw new Failed(COULD_NOT_RUN, "no-cards-lib", `the card library is in neither ../dashboard/core/cards nor ../../dashboard/core/cards from ${HERE}`, "run the kitchen's sync, which copies the display's core/");
    lib = (await import(pathToFileURL(path.join(LIB, "index.ts")).href)) as Lib;
    const k = findKitchen(a.kitchen);
    sources = [{ source: k.dir, readAt: stamp(new Date()) }];
    if (verb === "check") {
      errors = check(k);
      data = { areas: k.areas.length, cards: k.areas.reduce((n, x) => n + x.cards.length, 0), plans: k.areas.reduce((n, x) => n + x.plans.length, 0), breaches: errors.length };
      code = errors.length ? ISSUES : DONE;
    } else if (verb === "board") {
      data = { board: render(k) };
      if (a.write) data.written = writeBoard(k);
    } else if (verb === "stale") {
      const r = stale(k, a.days);
      data = { days: a.days, stale: r.rows };
      errors = r.errors;
      code = r.rows.length ? ISSUES : DONE;
    } else {
      data = await newCard(k, fs.readFileSync(0, "utf8"));
    }
  } catch (e) {
    if (!(e instanceof Failed)) throw e;
    data = null;
    errors = [e.error];
    code = e.exit;
  }
  if (json) console.log(JSON.stringify({ verb, exit: code, ok: code === DONE, data, errors, sources }, null, 2));
  else {
    for (const e of errors) console.error(`${e.message}\n  fix: ${e.fix}`);
    console.log(summary(verb, { exit: code, data }));
  }
  return code;
}

process.exitCode = await main(process.argv.slice(2));
