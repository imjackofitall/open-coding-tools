// The card rules of the Plans writer (specifications/jstack/plans.md, "One call, one commit"). jstack's broker holds
// the plans lock, reads every record a call names from the plans branch, checks each named version, and commits. This
// works out the records the call leaves, with the card library's own rules, from what the broker hands it. It is pure:
// it reads no file and writes nothing.
//
// In:  { dir, at, mutations, records: {path: text}, areas: {area: {readme, names}} }
//      dir is the namespace folder in the plans repository, such as .plans/demo; at is the signed request's time.
// Out: { files: [{path, text, kind, subject, outcome}] }, or { refused: {code, message} }.
//
// A mutation is one of (jstack/cli/CONTRACT.md, "plans write"):
//   { kind: "card", card, version, by, actor?, actions: [Action, ...] }   the display's actions on one card, in turn
//   { kind: "create", by, actor?, card: {area, title, kind?, body?} }      a new Idea in an area
//   { kind: "plan", by, actor: "chef", key, card? | area and title, plan }  a publish_cards card, made or rewritten
// actor is the kind of Actor `by` names: human (the default), chef, agent or jstack.
import { readSync } from "node:fs";
import { ID, parseCard, serialiseCard, SLICE_ID, type Card, type Item } from "../dashboard/core/cards/card.ts";
import { apply, oneLine, pathFault, Refused, type Action, type Actor } from "../dashboard/core/cards/rules.ts";
import { newCard, type NewCard } from "../dashboard/core/cards/store.ts";
import { isMain } from "./entry.ts";

type Kind = Actor["kind"];
/** What publish_cards sets on a card (specifications/chiperus/spec-to-cards.md, "Write the cards"). Each part given
 *  replaces the card's; a part left out keeps it, so a part the chef edited since stays his. `dependsOn` names cards
 *  by ID, or by the key of another plan in the same call. */
export type Plan = {
  title?: string;
  body?: string;
  owns?: string[];
  dependsOn?: string[];
  slices?: { id: string; title: string; words: string }[];
  checks?: { text: string; how: Item["how"]; command: string | null; why?: string; check: string; slice?: string }[];
};
export type Mutation =
  | { kind: "card"; card: string; version: string; by: string; actor?: Kind; actions: Action[] }
  | { kind: "create"; by: string; actor?: Kind; card: NewCard }
  | { kind: "plan"; by: string; actor: Kind; key: string; card?: string; area?: string; plan: Plan };
export type Call = { dir: string; at: string; mutations: Mutation[]; records: Record<string, string>; areas: Record<string, { readme: string; names: string[] }> };
export type Written = { path: string; text: string; kind: "card"; subject: string; outcome: "changed" | "created"; key?: string };

const no = (why: string, code: string): never => {
  throw new Refused(why, code);
};

/** A card's ID, its claims and their evidence are never changed or removed by anyone. */
function keep(was: Card, next: Card): void {
  const kept = was.acceptance.every((i) => !i.claim || JSON.stringify(next.acceptance.find((x) => x.id === i.id)?.claim) === JSON.stringify(i.claim));
  if (next.id !== was.id || !kept) no(`${was.id}'s ID, claims and evidence cannot change`, "record-rule");
}

/** A plan's parts on `card`, in Ideas only. Its checks are numbered in order, the one look check last (CARD-7). */
function planned(card: Card, p: Plan): Card {
  if (card.archived) no(`${card.id} is archived; bring it back from the archive first`, "archived");
  if (card.status !== "idea") no(`${card.id} is in ${card.status}; publish_cards writes only a card in Ideas`, "not-idea");
  const c: Card = { ...card };
  if (p.title !== undefined) c.title = oneLine(p.title, "The title", 120);
  if (p.body !== undefined) c.body = p.body;
  if (p.owns) {
    for (const path of p.owns) if (pathFault(path)) no(`${JSON.stringify(path)} ${pathFault(path)}`, "bad-path");
    c.owns = [...new Set(p.owns)].sort();
  }
  if (p.slices) {
    for (const s of p.slices) if (!SLICE_ID.test(s.id)) no(`${JSON.stringify(s.id)} is not a slice ID`, "bad-slice");
    if (p.slices.length) c.slices = p.slices.map((s) => ({ id: s.id, title: oneLine(s.title, "The slice title", 120), words: s.words, state: "open", allocation: null }));
    else delete c.slices;
  }
  if (p.checks) {
    const looks = p.checks.filter((k) => k.how === "look");
    if (looks.length > 1) no(`${card.id} would have ${looks.length} look checks; a card takes one`, "look-check");
    c.acceptance = [...p.checks.filter((k) => k.how !== "look"), ...looks].map((k, n) => ({
      id: `a${n + 1}`, text: oneLine(k.text, "The check"), how: k.how, command: k.how === "look" ? null : oneLine(k.command ?? "", "The command"),
      ...(k.why ? { why: oneLine(k.why, "The reason no command can prove it") } : {}), check: k.check, ...(k.slice ? { slice: k.slice } : {}), claim: null, verified: null,
    }));
  }
  return c;
}

/** The records a call leaves, or the first rule it breaks. */
export function applyCall(call: Call): { files: Written[] } | { refused: { code: string; message: string } } {
  const cards = new Map<string, { path: string; card: Card; created: boolean; plan?: { key: string; by: string } }>();
  const names = new Map(Object.entries(call.areas).map(([area, a]) => [area, [...a.names]]));
  const read = (id: string) => {
    const held = cards.get(id);
    if (held) return held;
    const path = Object.keys(call.records).find((p) => p.endsWith(`/cards/${id}.md`)) ?? no(`${id} is not a card in this kitchen's plans`, "no-card");
    const parsed = parseCard(call.records[path]!, path);
    if (!parsed.ok) throw new Refused(`${path} cannot be read: ${parsed.why}`, "bad-record");
    return { path, card: parsed.card, created: false };
  };
  const make = (input: NewCard, who: Actor) => {
    const area = call.areas[input.area] ?? no(`${input.area} is not an area of this kitchen's plans`, "no-area");
    const made = newCard(input, who, { dir: call.dir, readme: area.readme, names: names.get(input.area)!, at: call.at });
    names.get(input.area)!.push(`${made.id}.md`);
    return { path: made.file, card: made, created: true };
  };
  const keyed = new Map<string, string>();
  try {
    for (const m of call.mutations) {
      // The chef signs every display write, so each acts as the human the display names unless it names its actor:
      // the executive chef's edits, a cook's claims and jstack's takes go through the same rules.
      const kind = m.actor ?? "human";
      if (!["human", "chef", "agent", "jstack"].includes(kind)) no(`${kind} is not an actor`, "bad-actor");
      const who: Actor = { kind, name: m.by };
      if (m.kind === "plan") {
        if (kind !== "chef") no("only the executive chef's publish_cards writes a plan", "actor");
        const held = m.card ? read(m.card) : make({ area: m.area ?? "", title: m.plan.title ?? "", body: m.plan.body }, who);
        const card = planned(held.card, m.plan);
        keep(held.card, card);
        cards.set(card.id, { ...held, card, plan: { key: m.key, by: m.by } });
        keyed.set(m.key, card.id);
        continue;
      }
      if (m.kind === "create") {
        const made = make({ ...m.card, owner: undefined, from: undefined, checks: undefined }, who);
        cards.set(made.card.id, made);
        continue;
      }
      const held = read(m.card);
      const next = m.actions.reduce((c, a) => apply(c, a, who, call.at), held.card);
      keep(held.card, next);
      cards.set(m.card, { ...held, card: next });
    }
    // A plan's dependsOn may name a card this call makes, by its key, once every card has its ID.
    for (const m of call.mutations) {
      if (m.kind !== "plan" || !m.plan.dependsOn) continue;
      const held = cards.get(keyed.get(m.key)!)!;
      const on = m.plan.dependsOn.map((d) => (ID.test(d) ? d : keyed.get(d) ?? no(`${held.card.id} depends on ${d}, which is neither a card nor a key in this call`, "no-card")));
      const { dependsOn: _, ...rest } = held.card;
      held.card = on.length ? { ...rest, dependsOn: on } : rest;
    }
  } catch (e) {
    if (e instanceof Refused) return { refused: { code: e.code ?? "refused", message: e.message } };
    throw e;
  }
  const files: Written[] = [];
  for (const [id, { path, card, created, plan }] of cards) {
    let text = serialiseCard(card);
    if (!created && text === call.records[path]) {
      // A plan that changes nothing leaves its card as it is; any other mutation must change it.
      if (plan) continue;
      return { refused: { code: "nothing-to-change", message: `nothing to change on ${id}` } };
    }
    if (plan && !created) text = serialiseCard({ ...card, updated: call.at, log: [...card.log, { at: call.at, by: plan.by, text: "replanned" }] });
    files.push({ path, text, kind: "card", subject: id, outcome: created ? "created" : "changed", ...(plan ? { key: plan.key } : {}) });
  }
  return { files };
}

export function readStdin(limit: number): string {
  const data = Buffer.alloc(limit + 1);
  let size = 0;
  for (let n; size < data.length && (n = readSync(0, data, size, data.length - size, null)) > 0; ) size += n;
  if (size > limit) throw new Error(`the call exceeds ${limit} bytes`);
  return data.toString("utf8", 0, size);
}

// Requirement: PLANS-1 A board edit runs its card rules once, in the installed bundle too
// This main SHALL run only when plans-apply.ts is the program. Bundled into the installed jstack-project-read.js,
// this module's import.meta.url is the bundle's, so isMain alone would run it beside the bundle's own main, which
// then finds stdin already read and fails every plans write.
// Scenario: WHEN the chef's board edit runs through the installed bundle THEN it lands as one plans commit.
// Relied on: PLANS-1 the chef's board edit runs the card rules through the installed bundle, one plans commit beside a trail row
if (process.argv[1]?.endsWith("/plans-apply.ts") && isMain(import.meta.url)) console.log(JSON.stringify(applyCall(JSON.parse(readStdin(8 << 20)))));
