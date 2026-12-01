// Reading and writing card files on the server. The lock and the save follow jstack/cli/fixtures/README.md,
// and jstack's CLI (cli/jstack.ts) writes through here too, so the page and an agent never lose each other's changes:
//   take `<ID>.md.lock` (exclusive create; wait up to 2 s; one older than 30 s was left behind), read the card,
//   apply the change, and save it (temp file, then rename) only if the file still holds the bytes read.
// A write may name `seen`, the `updated` its caller showed. If the card has moved on since, the write
// re-reads it and tries once more, the rules checked again on the newer card; then it refuses.
// In a kitchen that keeps its cards in git, every write is then its own commit, with its proof (proof.ts); when
// git refuses it, the card goes back to what it was. `owner` is the owner key's seed, when the human's page sent it.
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parse as parseYaml } from "yaml";
import { type Card, type Confidence, ID, parseCard, serialiseCard } from "./card.ts";
import { clean, commitCard } from "./proof.ts";
import { type Action, type Actor, apply, type Check, checkSet, estimateBy, estimated, oneLine, Refused } from "./rules.ts";

export const DIR = ".plans";
const WAIT = 2_000;
const LEFT_BEHIND = 30_000;

/** `check`: called holding the lock with the card as read, before the change; it may throw to refuse. */
export type Options = { dir?: string; seen?: string; now?: () => Date; check?: (card: Card) => void; owner?: string };

/** UTC to the second, as cards write times: 2026-11-30T12:00:00Z. */
export const stamp = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "Z");

/** The card's file, relative to the root: `<dir>/<area>/cards/<id>.md`. */
async function locate(root: string, dir: string, id: string): Promise<string> {
  if (!ID.test(id)) throw new Refused(`${id} is not a card ID`, "bad-id");
  const areas = await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
  for (const a of areas) {
    const rel = `${dir}/${a.name}/cards/${id}.md`;
    if (a.isDirectory() && (await fs.stat(path.join(root, rel)).catch(() => null))?.isFile()) return rel;
  }
  throw new Refused(`there is no card ${id}`, "no-card");
}

async function read(root: string, rel: string): Promise<{ text: string; card: Card }> {
  const text = await fs.readFile(path.join(root, rel), "utf8");
  const parsed = parseCard(text, rel);
  if (!parsed.ok) throw new Refused(`${rel} ${parsed.why}`, "bad-card");
  return { text, card: parsed.card };
}

// Requirement: CARD-2 Writers to one card queue, and only a stuck holder refuses them
// A card write MUST wait while the card's lock changes hands, however many writers queue, and MUST be refused
// (card-locked) only when one holder keeps the lock for WAIT. Each holder commits, so on a loaded machine a queue of
// writers outlasts WAIT with no one stuck. A lock left behind past LEFT_BEHIND is cleared.
// Scenario: WHEN eight writers log to one card at once THEN all eight succeed and all eight lines are in its log.
// Relied on: CARD-2 concurrent writes lose nothing
/** Runs `fn` holding the card's lock. */
async function locked<T>(file: string, id: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  let start = Date.now();
  let holder = "";
  for (;;) {
    try {
      await fs.writeFile(lock, `${process.pid} ${stamp(new Date())}\n`, { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const held = await fs.stat(lock).catch(() => null);
    const seen = held ? `${held.ino} ${held.mtimeMs}` : "";
    if (seen !== holder) {
      holder = seen;
      start = Date.now();
    }
    if (held && Date.now() - held.mtimeMs > LEFT_BEHIND) await fs.rm(lock, { force: true });
    else if (Date.now() - start > WAIT) throw new Refused(`${id} is being saved by someone else; try again`, "card-locked");
    else await sleep(5 + Math.random() * 20);
  }
  try {
    return await fn();
  } finally {
    await fs.rm(lock, { force: true });
  }
}

/** Saves `text` over the card if it still holds `was`; false if it does not. Call it holding the lock. */
async function save(file: string, was: string, text: string): Promise<boolean> {
  if ((await fs.readFile(file, "utf8")) !== was) return false;
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
  return true;
}

export async function loadCard(root: string, id: string, dir = DIR): Promise<Card> {
  return (await read(root, await locate(root, dir, id))).card;
}

/** Every card under `<dir>/*\/cards/`, and the files that are not cards, with why. */
export async function loadCards(root: string, dir = DIR): Promise<{ cards: Card[]; problems: { file: string; why: string }[] }> {
  const cards: Card[] = [];
  const problems: { file: string; why: string }[] = [];
  // The cards live in the kitchen, not in the app: nothing here is for the build to trace.
  for (const area of await fs.readdir(path.join(/* turbopackIgnore: true */ root, dir)).catch(() => [])) {
    const names = await fs.readdir(path.join(root, dir, area, "cards")).catch(() => []);
    for (const name of names.filter((n) => n.endsWith(".md")).sort()) {
      const rel = `${dir}/${area}/cards/${name}`;
      const parsed = parseCard(await fs.readFile(path.join(root, rel), "utf8"), rel);
      if (parsed.ok) cards.push(parsed.card);
      else problems.push({ file: parsed.file, why: parsed.why });
    }
  }
  return { cards, problems };
}

/** Applies `action` by `who` to card `id` and saves it: several actions apply in turn and land as one write, one
 *  commit with one proof, as one press of a button. Throws Refused with the reason. */
export async function change(root: string, id: string, action: Action | readonly Action[], who: Actor, { dir = DIR, seen, now = () => new Date(), check, owner }: Options = {}): Promise<Card> {
  const actions: readonly Action[] = Array.isArray(action) ? action : [action as Action];
  if (!actions.length) throw new Refused(`nothing to change on ${id}`);
  const rel = await locate(root, dir, id);
  const file = path.join(/* turbopackIgnore: true */ root, rel);
  for (let attempt = 0; ; attempt++) {
    const out = await locked(file, id, async () => {
      const { text, card } = await read(root, rel);
      if (seen !== undefined && card.updated !== seen) return { stale: card.updated };
      check?.(card);
      clean(root, rel);
      const at = stamp(now());
      const next = actions.reduce((c, a) => apply(c, a, who, at), card);
      const bytes = serialiseCard(next);
      if (!(await save(file, text, bytes))) return { stale: card.updated };
      try {
        await commitCard(root, rel, `card: ${id} ${next.log.slice(card.log.length).map((l) => l.text).join("; ")}`, owner);
      } catch (e) {
        await save(file, bytes, text);
        throw e;
      }
      return { card: next };
    });
    if (out.card) return out.card;
    if (attempt) throw new Refused(`${id} changed while saving; reload it and try again`, "card-changed");
    seen = out.stale;
  }
}

/** A new card in `area`, status idea, owned by whoever made it. An agent's card is a proposal: its `agent` is the
 *  agent, so git's gate lets it in without the owner key, and the human refines it, sets its priority and moves it
 *  on. `checks` (five, each with its metric) become its maker's suggested checks, open for the human to accept or
 *  reject; `estimate` is its maker's estimate of its size, logged. Its ID takes the next free number after the
 *  area's prefix (the `prefix` in `<dir>/<area>/README.md`'s front matter). */
export async function create(
  root: string,
  input: { area: string; title: string; body?: string; from?: string; checks?: Check[]; estimate?: { range: string; confidence?: Confidence | null; why?: string | null } },
  who: Actor,
  { dir = DIR, now = () => new Date(), owner }: Options = {},
): Promise<Card> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(input.area)) throw new Refused(`${input.area} is not an area`);
  const readme = await fs.readFile(path.join(root, dir, input.area, "README.md"), "utf8").catch(() => "");
  const front = /^---\n([\s\S]*?)\n---/.exec(readme)?.[1];
  const prefix = (front ? (parseYaml(front) as { prefix?: unknown } | null)?.prefix : undefined) ?? null;
  if (typeof prefix !== "string" || !/^[A-Z][A-Z0-9]*$/.test(prefix)) throw new Refused(`${dir}/${input.area}/README.md names no prefix (like prefix: PS)`);
  const cardsDir = path.join(root, dir, input.area, "cards");
  await fs.mkdir(cardsDir, { recursive: true });
  const taken = (await fs.readdir(cardsDir)).map((n) => new RegExp(`^${prefix}-(\\d+)\\.md$`).exec(n)?.[1]).map(Number).filter(Boolean);
  const at = stamp(now());
  const estimate = input.estimate ? estimateBy(input.estimate, who, at) : null;
  const card: Omit<Card, "id" | "file"> = {
    title: oneLine(input.title, "The title", 120),
    area: input.area,
    status: "idea",
    owner: who.name,
    agent: who.kind === "agent" ? who.name : null,
    estimate,
    priority: null,
    created: at,
    updated: at,
    archived: null,
    acceptance: [],
    suggestions: (input.checks?.length ? checkSet(input.checks) : []).map((k, n) => ({ id: `s${n + 1}`, by: who.name, at, kind: "check", ...k, state: "open" })),
    log: [
      { at, by: who.name, text: who.kind === "agent" ? "proposed" : "created" },
      ...(input.from ? [{ at, by: who.name, text: `split from ${input.from}` }] : []),
      ...(estimate ? [{ at, by: who.name, text: estimated(estimate) }] : []),
    ],
    body: input.body ?? "",
  };
  // Written to a temp file, then linked to its name: a reader never sees half a card, and two makers
  // never get the same ID (link fails when the name is taken, so the loser takes the next number).
  for (let n = Math.max(0, ...taken) + 1; ; n++) {
    const id = `${prefix}-${n}`;
    const rel = `${dir}/${input.area}/cards/${id}.md`;
    const full: Card = { id, ...card, file: rel };
    const tmp = path.join(cardsDir, `.${id}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
    await fs.writeFile(tmp, serialiseCard(full));
    try {
      await fs.link(tmp, path.join(root, rel));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      continue;
    } finally {
      await fs.rm(tmp, { force: true });
    }
    try {
      await commitCard(root, rel, `card: ${id} ${card.log[0]!.text}`, owner);
    } catch (e) {
      await fs.rm(path.join(root, rel), { force: true });
      throw e;
    }
    return full;
  }
}
