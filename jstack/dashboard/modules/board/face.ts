// What a card's face and the board around it say, worked out from the card and the kitchen's records. Pure and
// safe for the page: no fs, no clock. index.ts reads the records; view.tsx draws what this file says.
//
// Requirement: BOARD-1 Waiting on you holds only the chef's decisions, each card also in its own lane
// The board SHALL draw, above the lanes and never as a lane, each card that needs the chef: one in Review (to mark
// Done), one with a claimed check to sign off, one with an open suggestion, and an idea with a check (to mark
// Ready). Each such card SHALL also stay in its own lane, and say on its head how many things are for the chef.
// Nothing else is drawn there. Cards it cannot read MUST show as Missing, never as nothing needed.
// Scenario: WHEN one card is in Review, one idea has a check and one Doing card has two open suggestions THEN the strip holds 3 cards.
// Relied on: BOARD-1 the strip holds cards to mark Ready or Done, checks to sign off and suggestions to answer, and nothing else
//
// Requirement: BOARD-6 A card's live line is generated from the kitchen's records, never typed
// A card's live line SHALL be made only from records: the cook whose to-do list is named for the card, the lane
// verdict for it, its claims and verdicts, and the last entry its log verbs wrote. No field an agent types MAY
// appear in it.
// Relied on: BOARD-6 the live line says the card's cook, lane verdict and last logged step, from records only
//
// Requirement: BOARD-7 Typing a card's id anywhere on the board jumps to it
// Typing a card's id (PS-12, or PS12) while no field has the keyboard SHALL jump to that card; Enter on an id in
// the search SHALL do the same. Keys that begin no card's id MUST be left to the rest of the display.
// Relied on: BOARD-7 a typed id finds its card, waits while a longer id could follow, and leaves other keys alone
//
// Requirement: BOARD-5 The board is the display's first screen, and opens as the board
// Every kitchen's config SHALL list the board first, so the display opens on it. The board SHALL open as its
// lanes; the list MUST be reached only by the List switch in the top bar. The chef's choices (sort, filters,
// Compact, Done, List) SHALL be kept per browser, with Compact on and Done and List off until changed.
// Relied on: BOARD-5 the board opens as lanes with Compact on and Done and the list off, and keeps the chef's choices
import { type Card, type Entry, STATUSES, type Status, waiting } from "../../core/cards";
import type { Cook, CookState, Plate, Verdict } from "./line";

/** The lanes' names, in STATUSES order. */
export const LANE_NAMES: Record<Status, string> = { idea: "Ideas", ready: "Ready", doing: "Doing", review: "Review", done: "Done" };

/** How many of its "done when" items the human has passed. */
export const passed = (c: Card) => c.acceptance.filter((i) => i.verified?.result === "pass").length;

export type Ask = { what: string; n: number; rank: number };

/** What a card asks of the chef, most pressing first. Pure. */
export function asksOf(c: Card): Ask[] {
  const check = waiting(c).length;
  const open = c.suggestions.filter((s) => s.state === "open").length;
  const asks: (Ask | false)[] = [
    c.status === "review" && { what: "mark Done", n: 1, rank: 0 },
    check > 0 && { what: `${check} ${check === 1 ? "check" : "checks"} to sign off`, n: check, rank: 1 },
    open > 0 && { what: `${open} ${open === 1 ? "suggestion" : "suggestions"} to answer`, n: open, rank: 2 },
    c.status === "idea" && c.acceptance.length > 0 && { what: "mark Ready", n: 1, rank: 3 },
  ];
  return asks.filter((a): a is Ask => !!a);
}

/** How many things on the card are for the chef: the "n for you" on its head. */
export const forYou = (c: Card) => asksOf(c).reduce((n, a) => n + a.n, 0);

/** The cards that need the chef, most pressing first, then by id. Pure. */
export function waitingOnYou(cards: readonly Card[]): Card[] {
  const rank = (c: Card) => asksOf(c)[0]?.rank ?? Infinity;
  return cards.filter((c) => asksOf(c).length).sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/** What the agents are doing with a card, in one plain line, from its own claims and verdicts, or null. */
export function agentLine(c: Card): string | null {
  const check = waiting(c).length;
  const fails = c.acceptance.filter((i) => i.claim?.result === "fail" && !i.verified).length;
  const tail = [check && `${check} to check`, fails && `${fails} failing`].filter(Boolean).join(", ");
  const then = tail ? `. ${tail}.` : ".";
  if (c.status === "doing") return c.agent ? `${c.agent} is on it${then}` : "No agent has it yet.";
  if (c.status === "review") return c.agent ? `${c.agent} says it's done${then}` : `Waiting on you to check it${then}`;
  if (c.status === "ready" && !c.agent) return "Ready for an agent to take.";
  return tail ? `${c.agent ?? "An agent"}: ${tail}.` : null;
}

/** A cook's state and a verdict, in plain words. */
export const COOK_WORD: Record<CookState, string> = { working: "working", idle: "idle", stuck: "stuck", done: "done", ended: "ended", failed: "can't read its list" };
export const VERDICT_WORD: Record<Verdict, string> = { PASS: "passed", ISSUES: "issues", BLOCKED: "blocked" };

export type Live = { text: string | null; last: Entry | null };

/** The card's live line: its cook (the to-do list named for it), its lane verdict, else what its claims say; and
 *  the last step its log verbs wrote. Pure. */
export function liveOf(c: Card, cooks: readonly Cook[], plates: readonly Plate[]): Live {
  const id = c.id.toUpperCase();
  const cook = cooks.find((k) => k.name.toUpperCase() === id);
  const plate = plates.find((p) => p.slice.toUpperCase() === id);
  const parts = [
    cook ? `${cook.name} ${COOK_WORD[cook.state]}${cook.doing ? `: ${cook.doing}` : ""} (${cook.done} of ${cook.total})` : agentLine(c),
    plate && `lane ${VERDICT_WORD[plate.verdict]} at ${plate.commit ?? "no commit named"}`,
  ].filter((p): p is string => !!p);
  return { text: parts.join(" · ") || null, last: c.log.at(-1) ?? null };
}

const SIZE_RANK = { L: 0, M: 1, S: 2 } as const;
/** The Sort menu: each applies within each lane; ties fall to the newest change, then the id. */
export const SORTS = {
  changed: { name: "Last changed", by: (a: Card, b: Card) => b.updated.localeCompare(a.updated) },
  forYou: { name: "For you", by: (a: Card, b: Card) => forYou(b) - forYou(a) },
  title: { name: "Title", by: (a: Card, b: Card) => a.title.localeCompare(b.title) },
  size: { name: "Size", by: (a: Card, b: Card) => (a.size ? SIZE_RANK[a.size] : 3) - (b.size ? SIZE_RANK[b.size] : 3) },
  id: { name: "Id", by: (a: Card, b: Card) => a.id.localeCompare(b.id, undefined, { numeric: true }) },
} as const;
export type SortKey = keyof typeof SORTS;

export const sortCards = (cards: readonly Card[], sort: SortKey) =>
  [...cards].sort((a, b) => SORTS[sort].by(a, b) || b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));

/** The search's words, lower case. */
export const wordsOf = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);
/** A card matches when its text holds every word, in any order. */
export function matches(c: Card, words: readonly string[]): boolean {
  if (!words.length) return true;
  const text = [c.id, c.title, c.area, c.agent ?? "", c.body, ...c.acceptance.map((i) => i.text), ...c.suggestions.map((s) => s.text)].join("\n").toLowerCase();
  return words.every((w) => text.includes(w));
}

const bare = (id: string) => id.toUpperCase().replace(/[-\s]/g, "");

/** The card a text names, with or without its hyphen, or null. */
export function cardIdOf(text: string, ids: readonly string[]): string | null {
  const t = bare(text.trim());
  return (t && ids.find((id) => bare(id) === t)) || null;
}

/** Keys typed outside a field, as they build towards an id: the card they name, and whether a longer id could
 *  still follow (PS-1 while PS-12 exists), so the jump waits a moment. `begins`: the keys start some card's id. */
export function typedId(keys: string, ids: readonly string[]): { id: string | null; more: boolean; begins: boolean } {
  const t = bare(keys);
  if (!t) return { id: null, more: false, begins: false };
  const starts = ids.filter((id) => bare(id).startsWith(t));
  return { id: starts.find((id) => bare(id) === t) ?? null, more: starts.some((id) => bare(id).length > t.length), begins: starts.length > 0 };
}

/** How the chef last set the board, kept per browser. The board is always the default; the list only by choice. */
export type Prefs = { view: "board" | "list"; sort: SortKey; area: string; needs: boolean; compact: boolean; done: boolean };
export const DEFAULT_PREFS: Prefs = { view: "board", sort: "changed", area: "", needs: false, compact: true, done: false };

/** The saved choices, each checked; anything unreadable falls back to the default. */
export function readPrefs(raw: string | null): Prefs {
  let s: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(raw ?? "{}");
    if (v && typeof v === "object") s = v as Record<string, unknown>;
  } catch {}
  return {
    view: s.view === "list" ? "list" : "board",
    sort: typeof s.sort === "string" && Object.hasOwn(SORTS, s.sort) ? (s.sort as SortKey) : DEFAULT_PREFS.sort,
    area: typeof s.area === "string" ? s.area : "",
    needs: s.needs === true,
    compact: s.compact !== false,
    done: s.done === true,
  };
}

/** The lane `by` steps from a card's own, if there is one. */
export const beside = (c: Card, by: -1 | 1): Status | undefined => STATUSES[STATUSES.indexOf(c.status) + by];

/** A time as the chef's own clock reads it: "14:02" today, "1 Nov, 14:02" before. */
export function clockTime(ms: number, now: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString("en-AU", { day: "numeric", month: "short" })}, ${time}`;
}
