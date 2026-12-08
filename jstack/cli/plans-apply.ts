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
// actor is the kind of Actor `by` names: human (the default), chef, agent or jstack.
import { readSync } from "node:fs";
import { parseCard, serialiseCard, type Card } from "../dashboard/core/cards/card.ts";
import { apply, Refused, type Action, type Actor } from "../dashboard/core/cards/rules.ts";
import { newCard, type NewCard } from "../dashboard/core/cards/store.ts";
import { isMain } from "./entry.ts";

type Kind = Actor["kind"];
export type Mutation =
  | { kind: "card"; card: string; version: string; by: string; actor?: Kind; actions: Action[] }
  | { kind: "create"; by: string; actor?: Kind; card: NewCard };
export type Call = { dir: string; at: string; mutations: Mutation[]; records: Record<string, string>; areas: Record<string, { readme: string; names: string[] }> };
export type Written = { path: string; text: string; kind: "card"; subject: string; outcome: "changed" | "created" };

/** The records a call leaves, or the first rule it breaks. */
export function applyCall(call: Call): { files: Written[] } | { refused: { code: string; message: string } } {
  const cards = new Map<string, { path: string; card: Card; created: boolean }>();
  const names = new Map(Object.entries(call.areas).map(([area, a]) => [area, [...a.names]]));
  try {
    for (const m of call.mutations) {
      // The chef signs every display write, so each acts as the human the display names unless it names its actor:
      // the executive chef's edits, a cook's claims and jstack's takes go through the same rules.
      const kind = m.actor ?? "human";
      if (!["human", "chef", "agent", "jstack"].includes(kind)) throw new Refused(`${kind} is not an actor`, "bad-actor");
      const who: Actor = { kind, name: m.by };
      if (m.kind === "create") {
        const area = call.areas[m.card.area];
        if (!area) throw new Refused(`${m.card.area} is not an area of this kitchen's plans`, "no-area");
        const made = newCard({ ...m.card, owner: undefined, from: undefined, checks: undefined }, who, { dir: call.dir, readme: area.readme, names: names.get(m.card.area)!, at: call.at });
        names.get(m.card.area)!.push(`${made.id}.md`);
        cards.set(made.id, { path: made.file, card: made, created: true });
        continue;
      }
      let held = cards.get(m.card);
      if (!held) {
        const path = Object.keys(call.records).find((p) => p.endsWith(`/cards/${m.card}.md`));
        if (!path) throw new Refused(`${m.card} is not a card in this kitchen's plans`, "no-card");
        const parsed = parseCard(call.records[path]!, path);
        if (!parsed.ok) throw new Refused(`${path} cannot be read: ${parsed.why}`, "bad-record");
        held = { path, card: parsed.card, created: false };
      }
      const was = held.card;
      const next = m.actions.reduce((c, a) => apply(c, a, who, call.at), was);
      // A card's ID, its claims and their evidence are never changed or removed by anyone.
      const kept = was.acceptance.every((i) => !i.claim || JSON.stringify(next.acceptance.find((x) => x.id === i.id)?.claim) === JSON.stringify(i.claim));
      if (next.id !== was.id || !kept) throw new Refused(`${was.id}'s ID, claims and evidence cannot change`, "record-rule");
      cards.set(m.card, { ...held, card: next });
    }
  } catch (e) {
    if (e instanceof Refused) return { refused: { code: e.code ?? "refused", message: e.message } };
    throw e;
  }
  const files: Written[] = [];
  for (const [id, { path, card, created }] of cards) {
    const text = serialiseCard(card);
    if (!created && text === call.records[path]) return { refused: { code: "nothing-to-change", message: `nothing to change on ${id}` } };
    files.push({ path, text, kind: "card", subject: id, outcome: created ? "created" : "changed" });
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
