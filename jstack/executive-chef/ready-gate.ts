// The ready gate: open-cook starts a cook only on a card marked Ready (worker.md rule 8, card decision 1), and
// takes it for the cook as it starts. The card is read and written through the board's own card verbs
// (cli/jstack.ts card, over dashboard/core/cards/store.ts), so the take is the board's own commit: the chef sees it
// in his History and undoes it there.
//
// Requirement: READY-1 A cook starts only from a card marked Ready
// open-cook MUST refuse to start a cook unless --card names a card in Ready, saying the card's title and lane and
// what to do, and make nothing. On a start it SHALL move the card to Doing, the cook its agent, by the board's own
// write. A taster, or a fix a taster found, names the card it serves with --serves instead: that card MUST be in
// Doing or Review, and nothing moves.
// Scenario: WHEN --card names a Ready card THEN the cook starts and the card is in Doing, the cook its agent.
// Scenario: WHEN --card names an Idea card THEN open-cook refuses, naming its title and lane, and the card stays.
// Relied on: READY-1 a Ready card starts and moves to Doing, the cook its agent
// Relied on: READY-1 an Idea card is refused with its title and lane, and stays in Idea
// Relied on: READY-1 an unknown card is refused
// Relied on: READY-1 a taster names the card it serves, in Doing or Review, and nothing moves
// Relied on: READY-1 a cook that names no card is refused
import path from "node:path";
import { fileURLToPath } from "node:url";
import { card } from "../cli/jstack.ts";

/** The card a cook names: `card`, the Ready card it works; `serves`, the card a taster or its fix serves. */
export type Named = { card?: string; serves?: string };
/** Whether the cook may start: when not, why and what to do; when so, what will happen to the card. */
export type Gate = { ok: false; why: string } | { ok: true; says: string };

const lane = (status: string) => status[0].toUpperCase() + status.slice(1);
const cli = (root: string) => `node ${path.relative(root, fileURLToPath(new URL("../cli/jstack.ts", import.meta.url)))}`;

/** Reads the named card and says whether `holder` may start on it. Changes nothing. */
export async function check(root: string, n: Named, holder: string): Promise<Gate> {
  const ready = `${cli(root)} card list --ready`;
  if (n.card && n.serves) return { ok: false, why: `name one card: --card ${n.card} for the Ready card the cook works, or --serves ${n.serves} for the card a taster serves` };
  const id = n.card ?? n.serves;
  if (!id)
    return {
      ok: false,
      why: `no card named: a cook works only a card marked Ready (worker.md rule 8). Name it with --card <ID> (${ready}); a taster, or a fix a taster found, names the card it serves with --serves <ID>`,
    };
  const shown = await card("show", root, { id });
  if (!shown.ok) return { ok: false, why: `--${n.card ? "card" : "serves"} ${id}: ${shown.errors.map((e) => `${e.message}\n  fix: ${e.fix}`).join("\n")}` };
  const { title, status, agent, archived } = shown.data ?? {};
  const worked = !archived && (status === "doing" || status === "review");
  const what = `${id} "${title}" is in ${archived ? "the archive" : lane(status)}`;
  if (n.serves)
    return worked
      ? { ok: true, says: `${id} "${title}", in ${lane(status)}: served, moved nowhere` }
      : { ok: false, why: `${what}: a taster serves a card being worked, in Doing or Review. A cook on it names it with --card once it is Ready` };
  if (!archived && status === "ready") return { ok: true, says: `${id} "${title}", in Ready: moves to Doing, taken by ${holder}, as the cook starts` };
  if (worked) return { ok: false, why: `${what}, worked by ${agent ?? "no one"}: a taster, or a fix a taster found, names it with --serves ${id}; any other cook takes a Ready card (${ready})` };
  return {
    ok: false,
    why: `${what}, not Ready: the chef moves it to Ready on the board, or the executive chef does once its checks are complete (${cli(root)} card move ${id} ready --chef <name>, in the chef's History with Undo). Or pick a Ready card: ${ready}`,
  };
}

/** Takes the named card for `holder`, Ready to Doing, as the board's own write; a served card moves nowhere.
 *  Returns what it did. Throws when the board refuses, as when the card moved since check(). */
export async function take(root: string, n: Named, holder: string): Promise<string> {
  if (!n.card) return `${n.serves}: served, moved nowhere`;
  const took = await card("take", root, { id: n.card, agent: holder });
  if (!took.ok) throw new Error(`--card ${n.card}: ${took.errors.map((e) => `${e.message}\n  fix: ${e.fix}`).join("\n")}`);
  return `${n.card}: ${took.data?.did}`;
}
