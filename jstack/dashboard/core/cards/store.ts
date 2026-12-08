// Reading and writing card files on the server. The lock and the save follow jstack/cli/fixtures/README.md,
// and jstack's CLI (cli/jstack.ts) writes through here too, so the page and an agent never lose each other's changes:
//   take `<ID>.md.lock` (exclusive create; wait up to 2 s; one older than 30 s was left behind), read the card,
//   apply the change, and save it (temp file, then rename) only if the file still holds the bytes read.
// A write may name `seen`, the `updated` its caller showed. If the card has moved on since, the write
// re-reads it and tries once more, the rules checked again on the newer card; then it refuses.
// In a Git kitchen, every write is its own commit with its proof (proof.ts); when Git refuses it,
// the card goes back to what it was. `owner` is the owner key's seed, when the human's page sent it.
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parse as parseYaml } from "yaml";
import { type Card, type Confidence, ID, parseCard, serialiseCard } from "./card.ts";
import { holdOldSource, refuseBound } from "./binding.ts";
import { cardRepo, clean, commitCard, git } from "./proof.ts";
import { type Action, type Actor, apply, type Check, checkSet, estimateBy, estimated, oneLine, partsChanged, Refused, revert, undoOf } from "./rules.ts";

export const DIR = ".plans";
const WAIT = 2_000;
const LEFT_BEHIND = 30_000;
// Every card write is a write of the old source, the in-repo board, so it holds the old source lock to its commit.
// A bound kitchen is told first which route writes its cards instead.
const ROUTE = "Writing a card on the in-repo board";
/** Refuses a card write in a bound kitchen, naming the route that writes its cards instead. */
export function refuseBoardWrite(root: string): void {
  refuseBound(root, ROUTE, "The chef writes cards on the kitchen display and Chiperus through its tools, from jstack level 1; a cook's claim, suggest and log go over its card channel from jstack level 2.");
}
function holdBoard(root: string): () => void {
  refuseBoardWrite(root);
  return holdOldSource(root, ROUTE);
}
async function withBoard<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const release = holdBoard(root);
  try {
    return await fn();
  } finally {
    release();
  }
}

/** `check`: called holding the lock with the card as read, before the change; it may throw to refuse. `made`: a new
 *  card this write made, its file not yet committed, to land in the same commit (a split's new card). */
export type Options = { dir?: string; seen?: string; now?: () => Date; check?: (card: Card) => void; owner?: string; made?: Card };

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
export async function loadCards(root: string, dir = DIR, namespace?: string): Promise<{ cards: Card[]; problems: { file: string; why: string }[] }> {
  const cards: Card[] = [];
  const problems: { file: string; why: string }[] = [];
  // The cards live in the kitchen, not in the app: nothing here is for the build to trace.
  const areas = namespace === undefined ? await fs.readdir(path.join(/* turbopackIgnore: true */ root, dir)).catch(() => []) : [namespace];
  for (const area of areas) {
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

/** Who signs a write: the owner's seed the page sent, or the executive chef by name. */
const signer = (who: Actor, owner?: string) => ({ owner, chef: who.kind === "chef" ? who.name : undefined });

/** Runs `fn` holding every card's lock, taken in ID order so two writers never wait on each other. */
function lockedAll<T>(files: readonly { file: string; id: string }[], fn: () => Promise<T>): Promise<T> {
  const sorted = [...files].sort((a, b) => a.id.localeCompare(b.id));
  const hold = (n: number): Promise<T> => (n === sorted.length ? fn() : locked(sorted[n]!.file, sorted[n]!.id, () => hold(n + 1)));
  return hold(0);
}

/** Applies `action` by `who` to card `id` and saves it: several actions apply in turn and land as one write, one
 *  commit with one proof, as one press of a button. Throws Refused with the reason. */
export async function change(root: string, id: string, action: Action | readonly Action[], who: Actor, options: Options = {}): Promise<Card> {
  const actions: readonly Action[] = Array.isArray(action) ? action : [action as Action];
  return (await changeCards(root, [id], () => [actions], who, options))[0]!;
}

/** Changes several cards in one write and one commit (a merge): `plan` gets the cards as read, holding all their
 *  locks, and gives each its actions. `seen` and `check` are the first card's. Throws Refused with the reason. */
export async function changeCards(
  root: string,
  ids: readonly string[],
  plan: (cards: Card[]) => readonly (readonly Action[])[],
  who: Actor,
  { dir = DIR, seen, now = () => new Date(), check, owner, made }: Options = {},
): Promise<Card[]> {
  if (new Set(ids).size !== ids.length) throw new Refused(`${ids.join(" and ")} name one card twice`);
  const files = await Promise.all(ids.map(async (id) => ({ id, rel: await locate(root, dir, id) })));
  const held = files.map((f) => ({ ...f, file: path.join(/* turbopackIgnore: true */ root, f.rel) }));
  // Before the card locks, the first thing this write leaves on disk.
  const release = holdBoard(root);
  try {
    for (let attempt = 0; ; attempt++) {
      const out = await lockedAll(held, async () => {
        const read1 = await Promise.all(held.map((f) => read(root, f.rel)));
        const cards = read1.map((r) => r.card);
        if (seen !== undefined && cards[0]!.updated !== seen) return { stale: cards[0]!.updated };
        check?.(cards[0]!);
        const repo = cardRepo(root, dir, true);
        const inRepo = (rel: string) => path.relative(repo, path.join(root, rel));
        const untracked = held.map((f) => inRepo(f.rel)).filter((rel) => !clean(repo, rel));
        const at = stamp(now());
        const actions = plan(cards);
        if (!actions.some((a) => a.length)) throw new Refused(`nothing to change on ${ids.join(", ")}`);
        const next = cards.map((c, n) => (actions[n] ?? []).reduce((x, a) => apply(x, a, who, at), c));
        const changed = held.map((f, n) => ({ ...f, was: read1[n]!.text, bytes: serialiseCard(next[n]!), card: next[n]!, said: next[n]!.log.slice(cards[n]!.log.length).map((l) => l.text).join("; ") })).filter((f) => f.said);
        // Give an existing private card a before-image so its first edit can be undone.
        if (repo !== root && untracked.length) await commitCard(repo, untracked, "cards: record existing cards", {}, root);
        const done: typeof changed = [];
        const undoSaves = () => Promise.all(done.map((f) => save(f.file, f.bytes, f.was)));
        for (const f of changed) {
          if (!(await save(f.file, f.was, f.bytes))) return (await undoSaves(), { stale: cards[0]!.updated });
          done.push(f);
        }
        try {
          // Cards that did the same, as each card an undo changes does, are named together: the subject says it once.
          const alike = new Map<string, string[]>();
          for (const f of changed) alike.set(f.said, [...(alike.get(f.said) ?? []), f.id]);
          const said = [...[...alike].map(([s, ids]) => `${ids.join(", ")} ${s}`), ...(made ? [`${made.id} ${made.log[0]!.text}`] : [])];
          await commitCard(repo, [...changed.map((f) => inRepo(f.rel)), ...(made ? [inRepo(made.file)] : [])], `card: ${said.join("; ")}`, signer(who, owner), root);
        } catch (e) {
          await undoSaves();
          throw e;
        }
        return { cards: next };
      });
      if (out.cards) return out.cards;
      if (attempt) throw new Refused(`${ids.join(", ")} changed while saving; reload and try again`, "card-changed");
      seen = out.stale;
    }
  } finally {
    release();
  }
}

/** Merges card `from` into card `into`, one write: `into` takes its words and checks, and `from` is archived,
 *  saying where it went. Returns both. */
export const merge = (root: string, into: string, from: string, who: Actor, options: Options = {}) =>
  changeCards(root, [into, from], ([a, b]) => [[{ do: "absorb", from: b! }], [{ do: "archive", archived: true }, { do: "log", text: `merged into ${a!.id}` }]], who, options);

/** Splits card `id` in two, one write and one commit: a new card in its area, owned by `id`'s owner, takes `title`
 *  and `body` and says where it came from, and `id` keeps `keep.to` in place of its words (unchanged when no `keep`)
 *  and says where the rest went. Its undo puts `id` back and archives the new card. Returns both, `id` first. */
export async function split(root: string, id: string, input: { title: string; body?: string; keep?: { was: string; to: string } }, who: Actor, options: Options = {}): Promise<Card[]> {
  // Held across the new card and the commit that lands it, so a cutover never sees the new card alone.
  return withBoard(root, async () => {
    const { area, owner } = await loadCard(root, id, options.dir);
    const made = await make(root, { area, title: input.title, body: input.body, from: id, owner }, who, options);
    const kept: Action[] = input.keep ? [{ do: "edit", field: "body", was: input.keep.was, to: input.keep.to }] : [];
    try {
      const [was] = await changeCards(root, [id], () => [[...kept, { do: "log", text: `split into ${made.id}` }]], who, { ...options, made });
      return [was!, made];
    } catch (e) {
      await fs.rm(path.join(root, made.file), { force: true });
      throw e;
    }
  });
}

/** Undoes the card commit `sha`: each part of each card it changed (a field, an acceptance item, a suggestion) goes
 *  back to what it held before, in one write, every other part kept as it is now, and its log keeping every line.
 *  A card the commit made is archived, since a card is never deleted. The log line names the change itself, never
 *  an undo: `undid <sha> (…)`, or `put back <sha> (…)` when `sha` was an undo of it. Refused when a later change
 *  still in force holds a part `sha` made (undo that first): the refusal names that commit, in `first` and in words.
 *  Returns the cards. */
export async function undo(root: string, sha: string, who: Actor, options: Options = {}): Promise<Card[]> {
  const dir = options.dir ?? DIR;
  const repo = cardRepo(root, dir);
  const run = (...args: string[]) => git(repo, args);
  const prefix = repo === root ? `${dir.replace(/\/+$/, "")}/` : "";
  const commit = (rev: string) => (/^[0-9a-f]{7,64}$/.test(rev) ? run("rev-parse", "--verify", "-q", `${rev}^{commit}`).stdout.trim() : "");
  const subject = (rev: string) => run("log", "-1", "--format=%s", rev).stdout.trim().replace(/^card: /, "");
  const short = (rev: string) => rev.slice(0, 7);
  const full = commit(sha);
  if (!full) throw new Refused(`${short(sha)} is not a commit here`, "no-commit");
  const rels = run("show", "--format=", "--name-only", full).stdout.split("\n").filter((r) => r.startsWith(prefix) && /^[^/]+\/cards\/[^/]+\.md$/.test(r.slice(prefix.length)));
  if (!rels.length) throw new Refused(`${short(full)} changed no card`, "no-card");
  const ids = rels.map((r) => path.basename(r, ".md"));
  const version = (rev: string, rel: string) => {
    const r = run("show", `${rev}:${rel}`);
    const p = r.status === 0 ? parseCard(r.stdout, rel) : null;
    return p?.ok ? p.card : null;
  };
  // The change this undo is about, and how often it has turned: each undo turns it once, and a put back names it
  // as turned twice. An older undo of an undo (`undid <undo> (…)`) is followed back to the change.
  let about = full;
  let turns = 1;
  for (let u = undoOf(subject(about)); u && commit(u.sha); u = undoOf(subject(about))) {
    turns += u.verb === "put back" ? 2 : 1;
    about = commit(u.sha);
  }
  const said = `${turns % 2 ? "undid" : "put back"} ${short(about)} (${subject(about)})`;
  // The newest commit after `full` that changed one of `held` on the card at `rel`: the one to undo first.
  const blocker = (rel: string, held: string[]) =>
    run("log", "--format=%H", `${full}..HEAD`, "--", rel)
      .stdout.split("\n")
      .filter(Boolean)
      .find((c) => {
        const [was, now] = [version(`${c}^`, rel), version(c, rel)];
        return !!was && !!now && partsChanged(was, now).some((p) => held.includes(p));
      });
  const named = (p: string) => (/^a\d+$/.test(p) ? `check ${p}` : /^s\d+$/.test(p) ? `suggestion ${p}` : p === "body" ? "words" : p === "approvedAt" ? "idea approval" : p);
  return changeCards(
    root,
    ids,
    (cards) =>
      cards.map((c, n) => {
        const before = version(`${full}^`, rels[n]!);
        if (!before) return [{ do: "restore", to: null, said }];
        const after = version(full, rels[n]!);
        if (!after) throw new Refused(`${c.id} as ${short(full)} left it cannot be read`, "card-changed");
        const { card, held } = revert(before, after, c);
        if (!held.length) return [{ do: "restore", to: card, said }];
        const what = `${c.id}'s ${held.map(named).join(" and ")}`;
        const by = blocker(rels[n]!, held);
        if (!by) throw new Refused(`${what} changed since ${short(full)}`, "card-changed");
        throw new Refused(`${what} changed again after ${short(full)}, in ${short(by)} (${subject(by)}); undo ${short(by)} first`, "card-changed", short(by), subject(by));
      }),
    who,
    options,
  );
}

/** A new card in `area`, status idea, owned by whoever made it (by `owner`, for a split: the owner of the card it
 *  came from). An agent's card is a proposal: its `agent` is the
 *  agent, so git's gate lets it in without the owner key, and the human refines it, sets its priority and moves it
 *  on. `checks` (five, each with its metric) become its maker's suggested checks, open for the human to accept or
 *  reject; `estimate` is its maker's estimate of its size, logged. Its ID takes the next free number after the
 *  area's prefix (the `prefix` in `<dir>/<area>/README.md`'s front matter). */
export async function create(root: string, input: NewCard, who: Actor, options: Options = {}): Promise<Card> {
  return withBoard(root, async () => {
    const made = await make(root, input, who, options);
    try {
      const repo = cardRepo(root, options.dir ?? DIR, true);
      const rel = path.relative(repo, path.join(root, made.file));
      await commitCard(repo, rel, `card: ${made.id} ${made.log[0]!.text}`, signer(who, options.owner), root);
    } catch (e) {
      await fs.rm(path.join(root, made.file), { force: true });
      throw e;
    }
    return made;
  });
}

export type NewCard = { area: string; title: string; kind?: Card["kind"]; body?: string; from?: string; owner?: string; checks?: Check[]; estimate?: { range: string; confidence?: Confidence | null; why?: string | null } };

/** Prepares a new Idea without writing it. The managed writer reserves the number under the plans lock. */
export async function prepareCard(root: string, input: NewCard, who: Actor, { dir = DIR, now = () => new Date() }: Options = {}): Promise<Card> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(input.area)) throw new Refused(`${input.area} is not an area`);
  const readme = await fs.readFile(path.join(root, dir, input.area, "README.md"), "utf8").catch(() => "");
  const names = await fs.readdir(path.join(root, dir, input.area, "cards")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return newCard(input, who, { dir, readme, names, at: stamp(now()) });
}

/** A new Idea in `input.area`, from that area's README and the names of its card files: its ID takes the next free
 *  number after the README's `prefix`. Pure, so the Plans writer prepares one from the plans branch alone. */
export function newCard(input: NewCard, who: Actor, { dir, readme, names, at }: { dir: string; readme: string; names: readonly string[]; at: string }): Card {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(input.area)) throw new Refused(`${input.area} is not an area`);
  const front = /^---\n([\s\S]*?)\n---/.exec(readme)?.[1];
  const prefix = (front ? (parseYaml(front) as { prefix?: unknown } | null)?.prefix : undefined) ?? null;
  if (typeof prefix !== "string" || !/^[A-Z][A-Z0-9]*$/.test(prefix)) throw new Refused(`${dir}/${input.area}/README.md names no prefix (like prefix: PS)`);
  const numbered = new RegExp(`^${prefix}-(\\d+)\\.md$`);
  let last = 0;
  for (const name of names) last = Math.max(last, Number(numbered.exec(name)?.[1] ?? 0));
  const id = `${prefix}-${last + 1}`;
  const estimate = input.estimate ? estimateBy(input.estimate, who, at) : null;
  return {
    id,
    file: `${dir}/${input.area}/cards/${id}.md`,
    title: oneLine(input.title, "The title", 120),
    area: input.area,
    status: "idea",
    ...(input.kind ? { kind: input.kind } : {}),
    owner: input.owner ?? who.name,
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
}

/** Writes a new card's file, not yet committed: the caller commits it, or removes it when it cannot. */
async function make(root: string, input: NewCard, who: Actor, options: Options): Promise<Card> {
  const first = await prepareCard(root, input, who, options);
  const dir = path.dirname(first.file);
  const cardsDir = path.join(root, dir);
  await fs.mkdir(cardsDir, { recursive: true });
  const split = first.id.indexOf("-");
  const prefix = first.id.slice(0, split);
  const number = Number(first.id.slice(split + 1));
  // Written to a temp file, then linked to its name: a reader never sees half a card, and two makers
  // never get the same ID (link fails when the name is taken, so the loser takes the next number).
  for (let n = number; ; n++) {
    const id = n === number ? first.id : `${prefix}-${n}`;
    const full: Card = n === number ? first : { ...first, id, file: `${dir}/${id}.md` };
    const tmp = path.join(cardsDir, `.${id}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
    await fs.writeFile(tmp, serialiseCard(full));
    try {
      await fs.link(tmp, path.join(root, full.file));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      continue;
    } finally {
      await fs.rm(tmp, { force: true });
    }
    return full;
  }
}
