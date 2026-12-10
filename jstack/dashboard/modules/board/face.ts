// What a card's face and the board around it say, worked out from the card and the kitchen's records. Pure and
// safe for the page: no fs, no clock. index.ts reads the records; view.tsx draws what this file says.
//
// Requirement: BOARD-1 Waiting on you holds only the chef's decisions, each card also in its own lane
// The board SHALL draw, above the lanes and never as a lane, each card that needs the chef: one in Review ready for
// Done or with a look check ready for a verdict (VERIFY-5), one with suggested checks to accept, one with an open suggestion,
// an unapproved idea with a check, and an idea an agent proposed that the chef has not
// given a priority (to refine or approve). Each such card SHALL also stay in its own lane, and say on its head how
// many things are for the chef, and in the strip what they are. Nothing else is drawn there: an archived card asks
// nothing, and is drawn only when the chef shows the archive or searches. Cards it cannot read MUST show as Missing,
// never as nothing needed.
// Scenario: WHEN one card is in Review, one idea has a check and one Doing card has two open suggestions THEN the strip holds 3 cards.
// Scenario: WHEN an agent proposed an idea and the chef set no priority THEN it waits on the chef to refine or approve.
// Relied on: BOARD-1 the strip holds only cards with a pending decision
//
// Requirement: BOARD-6 A card's live line is generated from the kitchen's records, never typed
// A card's live line SHALL show a current cook task, unresolved check issue, or cook-reported failure.
// Historical hand-offs and actors belong in card history, not on the tile.
// Relied on: BOARD-6 the tile shows current work or an exception, not a replay of card history
//
// Requirement: BOARD-7 Typing a card's id anywhere on the board jumps to it
// Typing a card's id (PS-12, or PS12) while no field has the keyboard SHALL jump to that card; Enter on an id in
// the search SHALL do the same. Keys that begin no card's id MUST be left to the rest of the display.
// Relied on: BOARD-7 a typed id finds its card, waits while a longer id could follow, and leaves other keys alone
//
// Overview is first and Board is key 2. On first visit Kanban shows Done; an explicit saved choice wins.
//
// Requirement: BOARD-10 A write's result shows at once, from its reply
// A card write's reply SHALL carry the card as written, and the board SHALL draw that card at once, never waiting
// for the stream's next tick. The stream's copy MUST take over once it is as new or newer.
// Scenario: WHEN a write approves an idea before the stream updates THEN its Ideas card shows the approval.
// Relied on: BOARD-10 a card a write returned is drawn until the stream's copy is as new
//
// Requirement: VERIFY-5 Review asks only for a due look or a Done move the executive chef cannot make
// A card in Review SHALL ask for a look only once its commands are signed as passed and no matching command
// is running or failed. Once every item passes, the executive chef closes it unless they worked on it.
// Relied on: VERIFY-5 the human only closes the executive chef's own fully verified cards
import { canMove, type Card, type Item, type Priority, PRIORITIES, STATUSES, type Status, suggestedChecks, waiting } from "../../core/cards/index.ts";
import type { VerificationRun } from "../../core/cards/verification.ts";

/** The lanes' names, in STATUSES order. */
export const LANE_NAMES: Record<Status, string> = { idea: "Ideas", ready: "Ready", doing: "Doing", review: "Review", done: "Done" };
/** A work item's state in the singular, as its pill says it. */
export const STATE_NAMES: Record<Status, string> = { ...LANE_NAMES, idea: "Idea" };

/** Real passes on the current run, or the verdict on a check without a newer result. */
export const passed = (c: Card, runs?: VerificationRuns) =>
  c.acceptance.filter((i) => checkState(i, publishedCheck(c, i, runs)?.state, 0) === "passed").length;

export type VerificationRuns = Record<string, VerificationRun>;

export function publishedCheck(c: Card, i: Item, runs?: VerificationRuns) {
  if (c.status !== "review") return;
  const run = runs?.[c.id];
  if (run?.card !== c.id || i.how !== "command") return;
  const check = run.checks[i.id];
  if (check?.command === i.command) return check;
}

function automaticBlocked(c: Card, runs?: VerificationRuns) {
  return c.acceptance.some((i) => {
    const state = publishedCheck(c, i, runs)?.state;
    return state === "running" || state === "failed";
  });
}

export function doneBlocked(c: Card, runs?: VerificationRuns) {
  if (automaticBlocked(c, runs)) return "Independent checks are running or failed.";
  return canMove(c, "done", { kind: "human", name: c.owner });
}

function needsHumanClose(c: Card) {
  const executiveChef = "executive-chef";
  return c.agent === executiveChef || c.acceptance.some((i) => i.claim?.by === executiveChef);
}

function looksDue(c: Card, runs?: VerificationRuns) {
  if (c.status !== "review" || c.archived || automaticBlocked(c, runs) ||
    c.acceptance.some((i) => i.how === "command" && i.verified?.result !== "pass")) return 0;
  return c.acceptance.filter((i) => i.how === "look" && i.verified?.result !== "pass").length;
}

export const CHECK_WORD = { queued: "Queued", running: "Running", passed: "Passed", failed: "Failed", waiting: "Waiting", look: "Needs a look" } as const;

export function checkState(i: Item, state: VerificationRun["checks"][string]["state"] | undefined, looks: number): keyof typeof CHECK_WORD {
  if (state === "running" || state === "failed") return state;
  if (i.verified) return i.verified.result === "pass" ? "passed" : "failed";
  return state ?? (i.how === "look" && looks ? "look" : "waiting");
}

/** Where a card's checks stand: looks due, how many passed, the outcome in words and the tone that colours it. */
export type Verification = { looks: number; passed: number; outcome: string | null; tone: "failed" | "running" | "passed" | "queued" | undefined };

export function verificationOf(c: Card, runs?: VerificationRuns): Verification {
  const looks = looksDue(c, runs);
  let failed = false, running = false, pending = false, unsigned = false, count = 0;
  for (const i of c.acceptance) {
    const state = checkState(i, publishedCheck(c, i, runs)?.state, looks);
    if (state === "passed") {
      count++;
      if (!i.verified && i.how === "command") unsigned = true;
    }
    if (state === "failed") failed = true;
    if (state === "running") running = true;
    if (state === "queued" || (i.how === "command" && state === "waiting")) pending = true;
  }
  const ready = c.status === "review" && !c.archived && !failed && !running && !doneBlocked(c, runs);
  const awaitingLanding = c.status === "review" && unsigned && !pending && runs?.[c.id]?.landed === false;
  // A Done card has no live run to count: every pass must be signed on the card.
  const complete = c.status === "done" && c.acceptance.length > 0 && count === c.acceptance.length;
  const outcome = failed ? "A check failed" : running ? "Verifying automatically…"
    : ready ? (needsHumanClose(c) ? "Ready for you to mark Done" : "Ready for executive chef")
    : complete ? "All checks passed" : looks ? "Your look is needed"
    : c.status !== "review" ? null
    : pending ? "Waiting for independent checks"
    : awaitingLanding ? "Awaiting landing"
    : c.acceptance.length ? "Recording results automatically…" : null;
  return { looks, passed: count, outcome, tone: failed ? "failed" : running ? "running" : ready || complete ? "passed" : awaitingLanding ? "queued" : undefined };
}

/** The cards to draw: the stream's, each replaced by the copy a write's reply returned while that copy is newer,
 *  and a card a write made that the stream has not shown yet. */
export function latest(streamed: readonly Card[], fresh: ReadonlyMap<string, Card>): Card[] {
  const seen = new Set(streamed.map((c) => c.id));
  const mine = (c: Card) => {
    const f = fresh.get(c.id);
    return f && f.updated > c.updated ? f : c;
  };
  return [...streamed.map(mine), ...[...fresh.values()].filter((f) => !seen.has(f.id))];
}

export type Ask = { what: string; n: number; rank: number };

/** What a card asks of the chef, most pressing first. Pure. */
export function asksOf(c: Card, runs?: VerificationRuns): Ask[] {
  // An archived card is put away: it asks the chef nothing.
  if (c.archived) return [];
  const check = looksDue(c, runs);
  const checks = suggestedChecks(c).length;
  const open = c.suggestions.filter((s) => s.state === "open" && s.kind !== "check").length;
  const asks: (Ask | false)[] = [
    c.status === "review" && needsHumanClose(c) && !doneBlocked(c, runs) && { what: "mark Done", n: 1, rank: 0 },
    check > 0 && { what: `${check} ${check === 1 ? "check" : "checks"} to sign off`, n: check, rank: 1 },
    checks > 0 && { what: `${checks} ${checks === 1 ? "check" : "checks"} to accept`, n: checks, rank: 2 },
    open > 0 && { what: `${open} ${open === 1 ? "suggestion" : "suggestions"} to answer`, n: open, rank: 3 },
    c.status === "idea" && !c.approvedAt && c.acceptance.length > 0 && { what: "approve the idea", n: 1, rank: 4 },
    // An agent proposal that needs a decision and has nothing yet to review on it.
    c.status === "idea" && !c.approvedAt && !!c.agent && !c.priority && !c.acceptance.length && !checks && !open && { what: `proposed by ${c.agent}, to refine or approve`, n: 1, rank: 5 },
  ];
  return asks.filter((a): a is Ask => !!a);
}

/** How many things on the card are for the chef: the "n for you" on its head. */
export const forYou = (c: Card, runs?: VerificationRuns) => asksOf(c, runs).reduce((n, a) => n + a.n, 0);

/** The cards that need the chef, most pressing first, then by priority (P0 first), then by id in number order. Pure. */
export function waitingOnYou(cards: readonly Card[], runs?: VerificationRuns): Card[] {
  const rank = (c: Card) => asksOf(c, runs)[0]?.rank ?? Infinity;
  return cards.filter((c) => asksOf(c, runs).length).sort((a, b) => rank(a) - rank(b) || rankOf(a) - rankOf(b) || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** Everything these cards ask of the chef, summed by kind, as one plain sentence; null when nothing does. Pure. */
export function todoOf(cards: readonly Card[], runs?: VerificationRuns): string | null {
  const n = [0, 0, 0, 0, 0, 0];
  for (const c of cards) for (const a of asksOf(c, runs)) n[a.rank]! += a.n;
  const s = (k: number, one: string, many: string) => (k === 1 ? one : many.replace("#", String(k)));
  const parts = [
    n[0] && s(n[0], "mark 1 card Done", "mark # cards Done"),
    n[1] && s(n[1], "sign off 1 check", "sign off # checks"),
    n[2] && s(n[2], "accept or reject 1 suggested check", "accept or reject # suggested checks"),
    n[3] && s(n[3], "answer 1 suggestion", "answer # suggestions"),
    n[4] && s(n[4], "approve 1 idea", "approve # ideas"),
    n[5] && s(n[5], "refine or approve 1 proposed card", "refine or approve # proposed cards"),
  ].filter((p): p is string => !!p);
  if (!parts.length) return null;
  const said = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** The card's priority: the chef's, else the one the executive chef proposed in its words ("Proposed priority:
 *  P1"), marked as proposed; null when it has neither. Pure. */
export function priorityOf(c: Card): { p: Priority; proposed: boolean } | null {
  if (c.priority) return { p: c.priority, proposed: false };
  const said = /\bProposed priority:\s*(P[0-3])\b/.exec(c.body)?.[1] as Priority | undefined;
  return said ? { p: said, proposed: true } : null;
}

/** The agent whose words an idea still is: its proposer, until the chef approves it, edits its words or accepts new
 *  ones. Then the words are his, and this is null. Pure. */
export function proposer(c: Card): string | null {
  if (c.status !== "idea" || c.approvedAt || !c.agent) return null;
  return c.log.some((l) => l.text === "edited the words" || /^accepted s\d+ as the words$/.test(l.text)) ? null : c.agent;
}

/** What the agents are doing with a card, in one plain line, from its own claims and verdicts, or null. */
export function agentLine(c: Card): string | null {
  const fails = c.acceptance.filter((i) => i.claim?.result === "fail" && !i.verified).length;
  if (c.status === "review") {
    const report = fails ? `${fails} reported failing.` : null;
    return c.agent ? `${c.agent} handed it back.${report ? ` ${report}` : ""}` : report;
  }
  const check = waiting(c).length;
  const tail = [check && `${check} to check`, fails && `${fails} failing`].filter(Boolean).join(", ");
  const then = tail ? `. ${tail}.` : ".";
  if (c.status === "doing") return c.agent ? `${c.agent} is on it${then}` : "No agent has it yet.";
  if (c.status === "ready" && !c.agent) return "Ready for an agent to take.";
  if (c.status === "idea" && c.agent && !tail) return `Proposed by ${c.agent}. Nobody is on it yet.`;
  return tail ? `${c.agent ?? "An agent"}: ${tail}.` : null;
}

export type CookState = "working" | "idle" | "stuck" | "done" | "ended" | "failed";
/** `since`: the list's or event's last change, ms; `doing`: the task in progress; `title`: its brief's, in words. */
export type Cook = { name: string; title: string | null; state: CookState; since: number | null; doing: string | null; done: number; total: number; note?: string };
export type Verdict = "PASS" | "ISSUES" | "BLOCKED";
/** `at`: the trail row's time, null for a verdict file with no row. `from`: the file it came from. `title`: what the
 *  plate is, in words. */
export type Plate = { slice: string; title: string | null; verdict: Verdict; commit: string | null; at: string | null; from: string };

/** A cook's state and a verdict, in plain words. */
export const COOK_WORD: Record<CookState, string> = { working: "working", idle: "idle", stuck: "stuck", done: "done", ended: "ended", failed: "can't read its list" };
export const VERDICT_WORD: Record<Verdict, string> = { PASS: "passed", ISSUES: "found issues", BLOCKED: "blocked" };

/** A log line in words: the verbs write a check or suggestion by its id (a1, s2), which means nothing on a face. */
export function plainLog(text: string): string {
  const n = (ids: string) => ids.split(",").length;
  return text
    .replace(/^claimed a\d+:? (pass|fail)$/, (_, r: string) => `claimed a check ${r === "pass" ? "passes" : "fails"}`)
    .replace(/^verified a\d+:? (pass|fail)$/, (_, r: string) => `${r === "pass" ? "passed" : "failed"} a check`)
    .replace(/^(added|edited|removed) a\d+$/, "$1 a check")
    .replace(/^suggested s\d+$/, "suggested a change")
    .replace(/^suggested check s\d+$/, "suggested a check")
    .replace(/^suggested checks (s\d+(?:, s\d+)*)(?:; replaced (s\d+(?:, s\d+)*))?$/, (_, made: string, old?: string) => `suggested ${n(made)} checks${old ? `, in place of ${n(old)} still open` : ""}`)
    .replace(/^accepted s\d+ as a\d+(, edited)?$/, (_, edited?: string) => `accepted a check${edited ? ", reworded" : ""}`)
    .replace(/^suggested new words s\d+(?:; replaced .*)?$/, "suggested new words")
    .replace(/^accepted s\d+ as the words$/, "accepted new words")
    .replace(/^(accepted|rejected) s\d+$/, "$1 a suggestion");
}

/** Current work or an exception, not a replay of the last log entry. */
export function liveOf(c: Card, cooks: readonly Cook[], plates: readonly Plate[], declaredSlices?: readonly { id: string }[]): string | null {
  if (c.archived || (c.status !== "doing" && c.status !== "review")) return null;
  const id = c.id.toUpperCase();
  const agent = c.agent?.toUpperCase();
  const slice = agent?.startsWith(`${id}-S`) ? agent : undefined;
  const matchesId = (name: string) => {
    const key = name.toUpperCase();
    return key === id || key === slice || declaredSlices?.some(item => item.id.toUpperCase() === key);
  };
  const issue = plates.find((p) => p.verdict !== "PASS" && matchesId(p.slice));
  if (issue) return `Independent check ${VERDICT_WORD[issue.verdict]}`;
  const cook = cooks.find((k) => matchesId(k.name));
  if (cook?.state === "stuck") return cook.doing ? `Stuck: ${cook.doing}` : "Cook is stuck";
  if (cook?.state === "working" && cook.doing) return cook.doing;
  const failed = c.acceptance.filter((i) => i.claim?.result === "fail" && !i.verified).length;
  return failed ? `${failed} ${failed === 1 ? "check" : "checks"} reported failing` : null;
}

/** The cards a card still waits on: each its menu or its own file says it depends on that is not Done, a missing one
 *  included. A Done card waits on nothing. Pure. */
export function blockedBy(c: Card | undefined, declared: readonly string[] | undefined, cards: ReadonlyMap<string, Card>) {
  if (c?.status === "done") return [];
  return [...new Set([...declared ?? [], ...c?.dependsOn ?? []])].filter((id) => cards.get(id)?.status !== "done");
}

/** An estimate's high end, for the Size sort: the largest first, unestimated cards last. */
const high = (c: Card) => (c.estimate ? Number(c.estimate.range.split("-").pop()) : -1);
/** P0 first, then P1 to P3, then cards with no priority. */
const rankOf = (c: Card) => {
  const p = priorityOf(c);
  return p ? PRIORITIES.indexOf(p.p) : PRIORITIES.length;
};
/** The Sort menu: each applies within each lane; ties fall to the newest change, then the id. */
export const SORTS = {
  priority: { name: "Priority", by: (a: Card, b: Card) => rankOf(a) - rankOf(b) },
  changed: { name: "Last changed", by: (a: Card, b: Card) => b.updated.localeCompare(a.updated) },
  forYou: { name: "For you", by: (a: Card, b: Card, runs?: VerificationRuns) => forYou(b, runs) - forYou(a, runs) },
  title: { name: "Title", by: (a: Card, b: Card) => a.title.localeCompare(b.title) },
  size: { name: "Size", by: (a: Card, b: Card) => high(b) - high(a) },
  id: { name: "Id", by: (a: Card, b: Card) => a.id.localeCompare(b.id, undefined, { numeric: true }) },
} as const;
export type SortKey = keyof typeof SORTS;

export const sortCards = (cards: readonly Card[], sort: SortKey, runs?: VerificationRuns) =>
  [...cards].sort((a, b) => SORTS[sort].by(a, b, runs) || b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));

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
export type Prefs = { view: "board" | "list"; sort: SortKey; area: string; needs: boolean; compact: boolean; done: boolean; archived: boolean };
export const PREFS_KEY = "dash.board.3";
export const LEGACY_PREFS_KEY = "dash.board.2";
export const DEFAULT_PREFS: Prefs = { view: "board", sort: "priority", area: "", needs: false, compact: true, done: true, archived: false };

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
    compact: typeof s.compact === "boolean" ? s.compact : DEFAULT_PREFS.compact,
    done: typeof s.done === "boolean" ? s.done : DEFAULT_PREFS.done,
    archived: s.archived === true,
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
