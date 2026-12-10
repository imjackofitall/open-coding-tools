// What may change a card, and who may change it: the blocks below and docs/jstack/board.md say it. Pure: a card and
// an action in, the new card or Refused out. The store (store.ts) and jstack's CLI (cli/jstack.ts) apply these rules.
//
// Requirement: CARD-4 Approval records the decision without moving the idea or accepting checks.
// Only the chef or executive chef can approve. Moving to Ready is a separate action and needs an accepted check.
// Relied on: CARD-4 approves an idea without moving it or accepting its proposed checks
//
// Requirement: CARD-5 The executive chef edits the board for the chef; cooks only take, claim and hand back
// An agent acting as the executive chef SHALL make every change the chef makes on the board (merge, split, archive,
// reword, priority, size, decide a suggestion, move between lanes, approve) except a verdict: only a human passes
// or fails a look check, and Done still needs every check passed. A cook (any other agent) MUST be refused these. Each
// executive chef change SHALL carry the executive chef's proof and name, so the chef sees it in the board's History
// and can undo it.
// Scenario: WHEN the executive chef merges two cards THEN one commit holds both, signed as the executive chef.
// Scenario: WHEN a cook archives a card THEN it is refused.
// Relied on: CARD-5 the executive chef may make the chef's changes but no verdict, and a cook may not
// Relied on: CARD-5 an executive chef's merge is one signed commit, and its undo puts both cards back
// Relied on: CARD-5 a split is one signed commit, and its undo puts the card back and archives the new one
// Relied on: CARD-5 an undone change or an undo never blocks undoing an earlier change, and a put back one undoes again
// Relied on: CARD-5 an undo takes back only what its change made: later changes to other fields or suggestions stay
// Relied on: CARD-5 a change still blocking an undo is named by its commit and words
// Relied on: CARD-5 undoing an undo puts the change back, and every undo names the change itself, never an undo
//
// Requirement: CARD-11 The card library's commit-time modules load with no packages installed
// jstack's installed commit gate loads cards/binding.ts and cards/proof.ts from its share folder, which has no
// node_modules. They, and every module they import at run time, MUST use only Node's own modules, so rules.ts takes
// only types from card.ts and `yaml` stays behind card.ts and store.ts.
// Scenario: WHEN a copy of dashboard/core with no node_modules above it loads binding.ts and proof.ts THEN both load.
// Relied on: CARD-11 binding.ts and proof.ts load from a copy of core with no packages
import type { Card, Confidence, Estimate, Item, Priority, Slice, Status } from "./card.ts";

/** Why `p` is not a repo-relative path a card may own, or null. A path out of the repo would let a cook's reservation
 *  reach files no card can own. */
export function pathFault(p: unknown): string | null {
  if (typeof p !== "string" || !p) return "must be a path";
  if (p.includes("\n")) return "must be one line";
  if (p.startsWith("/")) return "must be relative to the repo, not absolute";
  if (p.split("/").some((s) => !s || s === "." || s === "..")) return "must name a path inside the repo, with no empty, . or .. part";
  return null;
}

/** `chef`: an agent acting as the executive chef, for the human (CARD-5). `jstack`: the broker, which only takes a
 *  slice for a cook it launches. */
export type Actor = { kind: "human" | "chef" | "agent" | "jstack"; name: string; agentModel?: string };

/** A refusal, or a write that cannot land. `code` names it for a script; `first` is the commit to undo before
 *  this undo can land, and `what` its subject. */
export class Refused extends Error {
  code?: string;
  first?: string;
  what?: string;
  constructor(message: string, code?: string, first?: string, what?: string) {
    super(message);
    this.code = code;
    this.first = first;
    this.what = what;
  }
}

export type Action =
  | { do: "edit"; field: "title" | "body"; was: string; to: string }
  | { do: "estimate"; range: string; confidence?: Confidence | null; why?: string | null }
  | { do: "priority"; priority: Priority | null }
  | { do: "addItem"; text: string; how: Item["how"]; command?: string | null; why?: string | null }
  | { do: "editItem"; item: string; was: string; text: string; how: Item["how"]; command?: string | null; why?: string | null }
  /** How a check (`a2`) or an open suggested check (`s3`) is proved, its words kept: a new metric needs a new claim. */
  | { do: "metric"; check: string; how: Item["how"]; command?: string | null; why?: string | null }
  | { do: "removeItem"; item: string }
  | { do: "move"; to: Status }
  | { do: "claim"; item: string; result: "pass" | "fail"; evidence: string; note?: string | null }
  | { do: "suggest"; text: string }
  | { do: "suggestChecks"; checks: Check[] }
  | { do: "suggestWords"; text: string }
  /** On a check, `text`, `how`, `command` and `why` are the human's own words and metric. */
  | { do: "decide"; suggestion: string; state: "accepted" | "rejected"; text?: string; how?: Item["how"]; command?: string | null; why?: string | null }
  | { do: "verify"; item: string; result: "pass" | "fail"; note?: string | null }
  | { do: "log"; text: string }
  | { do: "approve" }
  | { do: "archive"; archived: boolean }
  /** A merge: the other card is archived in the same write. */
  | { do: "absorb"; from: Pick<Card, "id" | "title" | "body" | "acceptance"> }
  /** Undo. `to` is null when the undone write made the card: a card is never deleted, so it is archived. */
  | { do: "restore"; to: Card | null; said: string }
  /** jstack takes a slice for the cook it launches: `holder` the cook, `allocation` the launch. `was`: the launch a
   *  resume or replacement takes over, so the slice it held stays its own. */
  | { do: "take"; slice: string; holder: string; allocation: string; was?: string | null }
  /** Paths the card owns, added. */
  | { do: "scope"; paths: string[] };

const AGENT_MAY: Action["do"][] = ["move", "claim", "suggest", "suggestChecks", "suggestWords", "estimate", "verify", "log"];
const HUMAN_ONLY_MOVES: Status[] = ["idea", "ready", "done"];

const no = (why: string, code?: string): never => {
  throw new Refused(why, code);
};
export function oneLine(v: string, what: string, max = 300): string {
  const t = v.trim();
  if (!t) no(`${what} is empty`, "bad-text");
  if (/[\r\n]/.test(t)) no(`${what} must be one line`, "bad-text");
  if (t.length > max) no(`${what} is longer than ${max} characters`, "bad-text");
  return t;
}
const next = (ids: string[], letter: string) => `${letter}${Math.max(0, ...ids.map((id) => Number(id.slice(1)) || 0)) + 1}`;

export type Check = { text: string; how: Item["how"]; command?: string | null; why?: string | null };
/** The chef asked for five. */
export const CHECKS = 5;

// Requirement: CARD-7 Checks carry their metric: automatic first, at most one look check a card, kept last
// A check or suggested check the chef proves by looking MUST say why no command can prove it, shown on the card.
// A write MUST NOT give a card more look checks, or more open suggested look checks, than one (or than it had,
// for a card made before this rule), and its look check SHALL stay last, numbered last: a look check another check
// would follow, or a check or suggested check made the look check, takes the next id, so ids read in order and no
// check takes an id another check holds. The CLI and the board's form refuse otherwise, naming the rule.
// Scenario: WHEN a card has a look check and the chef adds another THEN it is refused, naming the rule.
// Scenario: WHEN a command check is added to a card with a look check THEN the look check stays last, numbered last.
// Scenario: WHEN an idea with a look suggestion third of five is approved THEN its checks read a1 to a5, the look check a5.
// Relied on: CARD-7 a look check needs its reason, a card takes one, and it stays last
// Relied on: CARD-7 the executive chef changes a check's metric in one signed commit, and its undo puts it back
// Relied on: CARD-7 the look check is numbered last: accepting a check, adding one and changing its metric keep ids in order
const RULE = "checks carry their metric: automatic first, at most one look check a card, kept last";

/** A check's metric (CARD-7). Throws Refused. */
function metric(k: { text: string; how?: Item["how"] | null; command?: string | null; why?: string | null }): Pick<Item, "how" | "command" | "why"> {
  const how = k.how ?? "look";
  if (how === "command") return { how, command: command({ how, command: k.command }) };
  if (!k.why?.trim()) no(`“${k.text}” is a look check with no reason: give the command that proves it, or why no command can (${RULE})`, "look-check");
  return { how, command: null, why: oneLine(k.why!, "The reason no command can prove it") };
}

/** An agent's suggested checks (CARD-7). Throws Refused. */
export function checkSet(checks: readonly Check[]): { text: string; how: Item["how"]; command: string | null; why?: string }[] {
  if (checks.length !== CHECKS) no(`Suggest ${CHECKS} checks, each with its metric; this has ${checks.length}`, "bad-checks");
  const set = checks.map((k) => {
    const text = oneLine(k.text, "A suggested check");
    return { text, ...metric({ ...k, text }) };
  });
  const looks = set.filter((k) => k.how === "look");
  if (looks.length > 1) no(`These checks have ${looks.length} look checks: give all but one the command that proves it (${RULE})`, "look-check");
  return [...set.filter((k) => k.how !== "look"), ...looks];
}

/** "0.3-0.7" or one number, in % of the chef's week; refused unless it reads as one. */
export function range(v: string): string {
  const m = /^(\d+(?:\.\d+)?)(?:\s*[-–]\s*(\d+(?:\.\d+)?))?\s*%?$/.exec(v.trim()) ?? no(`"${v}" is not a range in % of the week, like 0.3-0.7`, "bad-text");
  const [lo, hi] = [m[1]!, m[2] ?? m[1]!];
  if (Number(hi) > 100) no(`${hi}% is more than the whole week`, "bad-text");
  if (Number(lo) > Number(hi)) no(`${lo}-${hi} runs backwards; give the low end first`, "bad-text");
  return lo === hi ? lo : `${lo}-${hi}`;
}

/** An agent's estimate carries its confidence and reason; the chef's is the range alone. Throws Refused. */
export function estimateBy(e: { range: string; confidence?: Confidence | null; why?: string | null }, who: Actor, at: string): Estimate {
  if (who.kind !== "agent") return { range: range(e.range), confidence: null, why: null, by: who.name, at };
  if (!e.confidence) no("An estimate needs its confidence, 1 to 5", "bad-text");
  return { range: range(e.range), confidence: e.confidence!, why: oneLine(e.why ?? "", "The estimate's reason"), by: who.name, at };
}

export const sizeOf = (e: Estimate) => `${e.range.replace("-", "–")}% of the week`;
/** As the log keeps it, so the actual can be set beside it later. */
export const estimated = (e: Estimate) => (e.confidence ? `estimated ${sizeOf(e)}, confidence ${e.confidence}: ${e.why}` : `set the size to ${sizeOf(e)}`);

// Requirement: VERIFY-4 The executive chef moves a card whose checks all passed to Done
// The executive chef SHALL move a card whose every check is verified pass to Done, signed as him, so the chef sees
// it in the board's History and can undo it. A card with a check not verified pass MUST stay out of Done.
// Scenario: WHEN a card's command checks all verified pass THEN the executive chef moves it to Done, and its undo puts it back.
// Relied on: VERIFY-4 the executive chef moves a card whose checks all passed to Done, and its undo puts it back
/** null if `who` may move the card to `to`, else why not (a page greys out the lane with it). */
export function canMove(card: Card, to: Status, who: Actor): string | null {
  if (card.status === to) return `${card.id} is already in ${to}`;
  if (who.kind === "agent") {
    if (HUMAN_ONLY_MOVES.includes(to)) return `only a human moves a card to ${to}`;
    if (to === "doing" && card.status !== "ready") return `an agent takes only a ready card; ${card.id} is in ${card.status}`;
    if (to === "review" && (card.status !== "doing" || card.agent !== who.name)) return `only the agent working ${card.id} moves it to review, from doing`;
    return null;
  }
  if (to === "ready" && !card.acceptance.length) return `${card.id} needs at least one acceptance item before it is ready`;
  if (to === "done") {
    if (!card.acceptance.length) return `${card.id} has no acceptance items to verify`;
    const open = card.acceptance.filter((i) => i.verified?.result !== "pass");
    if (open.length) return `${card.id} needs every item verified pass first: ${open.map((i) => i.id).join(", ")} ${open.length > 1 ? "are" : "is"} not`;
  }
  return null;
}

// Requirement: VERIFY-3 Only a look check waits on the chef
// A claimed check SHALL wait on the chef (in Waiting on you and its sign-off count) only when it is a look check. A
// command check MUST NOT: its command, run by `jstack card verify` at a tasted commit, gives its verdict (VERIFY-1).
// Scenario: WHEN a card has a claimed command check and a claimed look check THEN only the look check waits on the chef.
// Relied on: VERIFY-3 only a claimed look check waits on the chef, never a claimed command check
export const waiting = (card: Card) => card.acceptance.filter((i) => i.how === "look" && i.claim && !i.verified);

export const suggestedChecks = (card: Card) => card.suggestions.filter((s) => s.kind === "check" && s.state === "open");

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A pass `card verify` wrote, which needs no owner key (VERIFY-1): a command check with no verdict before (`o`),
 *  its claim untouched, passed by a name that did not work the card or claim the check. */
const ran = (o: Item | undefined, i: Item, c: Card) =>
  i.how === "command" && i.verified?.result === "pass" && !o?.verified && same(o?.claim ?? null, i.claim) && ![c.agent, i.claim?.by].includes(i.verified.by);

/** A field, or an item or suggestion by its ID (a2, s3). */
const part = (c: Card, name: string): unknown =>
  /^a\d+$/.test(name) ? c.acceptance.find((i) => i.id === name) : /^s\d+$/.test(name) ? c.suggestions.find((s) => s.id === name) : c[name as keyof Card];

/** By ID, so a change to one suggestion is not a change to another. The log and `updated` are left out. */
export function partsChanged(was: Card, now: Card): string[] {
  const fields = Object.keys({ ...was, ...now }).filter((k) => !["id", "file", "log", "updated", "acceptance", "suggestions"].includes(k));
  const ids = (k: "acceptance" | "suggestions") => [...new Set([...was[k], ...now[k]].map((x) => x.id))];
  return [...fields, ...ids("acceptance"), ...ids("suggestions")].filter((p) => !same(part(was, p), part(now, p)));
}

/** `was` undefined removes the entry; one `now` lost goes back at `at`. */
function put<T extends { id: string }>(now: readonly T[], id: string, was: T | undefined, at: number): T[] {
  if (!was) return now.filter((x) => x.id !== id);
  if (now.some((x) => x.id === id)) return now.map((x) => (x.id === id ? was : x));
  return [...now.slice(0, at), was, ...now.slice(at)];
}

/** `now` with only the parts the change made taken back, so a later change elsewhere stays. `held`: the parts a
 *  later change still in force holds; the undo waits on it. */
export function revert(before: Card, after: Card, now: Card): { card: Card; held: string[] } {
  const made = partsChanged(before, after);
  const card: Card = { ...now };
  for (const p of made) {
    if (/^a\d+$/.test(p)) card.acceptance = put(card.acceptance, p, before.acceptance.find((i) => i.id === p), before.acceptance.findIndex((i) => i.id === p));
    else if (/^s\d+$/.test(p)) card.suggestions = put(card.suggestions, p, before.suggestions.find((s) => s.id === p), before.suggestions.findIndex((s) => s.id === p));
    else if (before[p as keyof Card] === undefined) delete (card as Record<string, unknown>)[p];
    else (card as Record<string, unknown>)[p] = before[p as keyof Card];
  }
  return { card, held: made.filter((p) => !same(part(now, p), part(after, p))) };
}

/** An undo's subject read: `undid` or `put back`, and the change's sha, never another undo's. Null for any other
 *  subject. */
export function undoOf(subject: string): { verb: "undid" | "put back"; sha: string } | null {
  const m = /^(?:card: )?\S+(?:, \S+)* (undid|put back) ([0-9a-f]{7,40}) \(/.exec(subject);
  return m ? { verb: m[1] as "undid" | "put back", sha: m[2]! } : null;
}

/** Why only a human makes this change, or null when an agent's verbs could have. Git's commit gate asks it of every
 *  card a commit changes; a human-only change needs the owner's key. `was` is null for a new card. */
export function humanOnly(was: Card | null, now: Card): string | null {
  // An agent's estimate has its confidence; the chef's has none, and no agent replaces it.
  const agents = (e: Estimate | null) => !!e && e.confidence !== null;
  if (!was) {
    if (now.status !== "idea" || !now.agent) return `it makes a new card in ${now.status}${now.agent ? "" : " with no agent proposing it"}`;
    if (now.agentModel !== undefined) return "it sets a model before the card is taken";
    if (now.agentRuntime !== undefined) return "it sets a runtime before the card is taken";
    if (now.approvedAt) return "it approves the idea";
    if (now.priority) return "it makes a new card with a priority";
    if (now.acceptance.length) return "it makes a new card with acceptance items";
    if (now.archived) return "it makes a new card archived";
    if (now.estimate && (!agents(now.estimate) || now.estimate.by !== now.agent)) return "it makes a new card with a size its agent did not estimate";
    // An agent's proposed checks stay open suggestions until a human accepts them.
    if (now.suggestions.some((s) => s.kind !== "check" || s.state !== "open" || s.by !== now.agent)) return "it makes a new card with suggestions other than its agent's open checks";
    return null;
  }
  if (was.approvedAt !== now.approvedAt) return "it changes whether the idea is approved";
  for (const k of ["id", "title", "area", "kind", "owner", "priority", "created", "body"] as const) if (was[k] !== now[k]) return `it changes the ${k}`;
  if (was.archived !== now.archived) return now.archived ? "it archives the card" : "it brings the card back from the archive";
  if (!same(was.estimate, now.estimate) && !(was.status === "idea" && agents(now.estimate) && (!was.estimate || agents(was.estimate)))) return "it changes the size";
  if (!same(was.owns, now.owns)) return "it changes the paths the card owns";
  if (!same(was.dependsOn, now.dependsOn)) return "it changes the cards it depends on";
  // jstack's take marks one slice taken for a launch, a resume moving it to the new launch; any other change to the
  // slices is the chef's.
  const taken = (o: Slice, s: Slice | undefined) => same(o, s) || (same({ ...o, state: "taken", allocation: s?.allocation }, s) && !!s?.allocation);
  if (!!was.slices !== !!now.slices || (was.slices && (was.slices.length !== now.slices!.length || !was.slices.every((o, n) => taken(o, now.slices![n]))))) return "it changes the card's slices";
  const tookSlice = (was.status === "ready" || was.status === "doing") && now.status === "doing" && !!now.agent && !same(was.slices, now.slices);
  const took = (was.status === "ready" && now.status === "doing" && !!now.agent) || tookSlice;
  if (was.status !== now.status && !took && !(was.status === "doing" && now.status === "review"))
    return `it moves ${now.id} from ${was.status} to ${now.status}`;
  if (!took && was.agent !== now.agent) return "it changes who has the card";
  if (!took && was.agentModel !== now.agentModel) return "it changes the assigned model";
  if (was.agentRuntime !== now.agentRuntime) return "it changes the recorded runtime";
  if (!same(was.acceptance.map((i) => i.id), now.acceptance.map((i) => i.id))) return "it adds or removes acceptance items";
  for (const [n, i] of now.acceptance.entries()) {
    const o = was.acceptance[n]!;
    if (o.text !== i.text || o.how !== i.how || o.command !== i.command || o.why !== i.why || o.check !== i.check || o.slice !== i.slice) return `it changes the words of ${i.id}`;
    // A new claim clears the verdict; nothing else an agent does touches it but a pass its command gave.
    if (!same(o.verified, i.verified) && !(i.verified === null && !same(o.claim, i.claim)) && !ran(o, i, now)) return `it gives the verdict on ${i.id}`;
  }
  // An agent's newer set closes its open suggestions of the same kind as replaced; nothing else changes one.
  const added = now.suggestions.slice(was.suggestions.length);
  for (const [n, s] of was.suggestions.entries()) {
    const t = now.suggestions[n];
    const replaced = s.state === "open" && same({ ...s, state: "replaced" }, t) && added.some((a) => a.kind === s.kind && a.by === s.by);
    if (!same(s, t) && !replaced) return "it decides or changes a suggestion";
  }
  // A suggestion added already replaced is one a later agent write in the same change replaced.
  const later = (s: (typeof added)[number], n: number) => s.state === "replaced" && added.slice(n + 1).some((a) => a.kind === s.kind && a.by === s.by);
  if (added.some((s, n) => s.state !== "open" && !later(s, n))) return "it adds a suggestion already decided";
  if (!same(was.log, now.log.slice(0, was.log.length))) return "it rewrites the log";
  return null;
}

/** Why not even the executive chef makes this change: a verdict. Git's gate asks it of a human-only change signed as
 *  him. */
export function ownerOnly(was: Card | null, now: Card): string | null {
  for (const i of now.acceptance) {
    const o = was?.acceptance.find((x) => x.id === i.id);
    if (i.verified && !same(o?.verified ?? null, i.verified) && !ran(o, i, now)) return `it gives the verdict on ${i.id}`;
  }
  return null;
}

/** The latest start of implementation, before any landing that can verify this round of work. */
export function latestWork(card: Card): number {
  const entry = card.log.findLast((line) => line.text === "took the card" || line.text === "moved to doing" || line.text.startsWith("took slice "));
  return entry ? Date.parse(entry.at) : -Infinity;
}

/** The card after `action` by `who` at `at`, its log line added. Throws Refused. */
export function apply(card: Card, action: Action, who: Actor, at: string): Card {
  if (who.kind === "agent" && !AGENT_MAY.includes(action.do))
    no(`agents may not ${action.do === "edit" ? "edit a card's words" : action.do === "decide" ? "decide a suggestion" : action.do === "archive" ? "archive a card" : action.do === "approve" ? "approve a card" : action.do === "take" ? "take a slice: jstack takes it for the cook it launches" : action.do === "scope" ? "change the paths a card owns" : "change acceptance items or priority"}`);
  // A slice is taken only for a cook jstack launches, so its reservation and the card agree; jstack does nothing else.
  if ((who.kind === "jstack") !== (action.do === "take")) no(who.kind === "jstack" ? `jstack only takes a slice; it may not ${action.do}` : "only jstack takes a slice, for the cook it launches", "actor");
  if (who.kind === "human" && action.do === "claim") no("claims are an agent's; a human verifies");
  if (who.kind === "chef" && (action.do === "verify" || action.do === "claim")) no("the executive chef never claims or gives a verdict: a cook claims, a human verifies");
  if (card.archived && !["archive", "log", "restore"].includes(action.do)) no(`${card.id} is archived; bring it back from the archive first`, "archived");
  const c: Card = { ...card, acceptance: card.acceptance.map((i) => ({ ...i })), suggestions: card.suggestions.map((s) => ({ ...s })) };
  const item = (id: string) => c.acceptance.find((i) => i.id === id) ?? no(`${card.id} has no acceptance item ${id}`);
  const unlocked = () => card.status === "done" && no(`${card.id} is done; move it back before changing its acceptance items`);
  let said: string;

  switch (action.do) {
    case "edit": {
      if (card[action.field] !== action.was) no(`the ${action.field} of ${card.id} changed since you opened it; reload it and try again`);
      c[action.field] = action.field === "title" ? oneLine(action.to, "The title", 120) : action.to;
      said = action.field === "title" ? `edited the title from “${card.title}” to “${c.title}”` : "edited the words";
      break;
    }
    case "archive":
      if (!!card.archived === action.archived) no(`${card.id} is ${action.archived ? "already archived" : "not archived"}`);
      c.archived = action.archived ? at : null;
      said = action.archived ? "archived" : "brought back from the archive";
      break;
    case "priority":
      c.priority = action.priority;
      said = action.priority ? `set the priority to ${action.priority}` : "cleared the priority";
      break;
    case "estimate": {
      if (who.kind === "agent") {
        if (card.status !== "idea") no(`${card.id} is ${card.status}; an agent estimates an idea card`);
        if (card.estimate && !card.estimate.confidence) no(`${card.estimate.by} set ${card.id}'s size; an agent's estimate no longer changes it`);
      }
      c.estimate = estimateBy(action, who, at);
      said = estimated(c.estimate);
      break;
    }
    case "addItem": {
      unlocked();
      const id = next(card.acceptance.map((i) => i.id), "a");
      const text = oneLine(action.text, "The item");
      c.acceptance.push({ id, text, ...metric({ ...action, text }), claim: null, verified: null });
      said = `added ${id}`;
      break;
    }
    case "editItem": {
      unlocked();
      const i = item(action.item);
      if (i.text !== action.was) no(`${action.item} of ${card.id} changed since you opened it; reload it and try again`);
      const text = oneLine(action.text, "The item");
      c.acceptance = c.acceptance.map((x) => (x.id === i.id ? { id: i.id, text, ...metric({ ...action, text }), claim: null, verified: null } : x));
      said = `edited ${i.id}`;
      break;
    }
    case "metric": {
      if (/^a\d+$/.test(action.check)) {
        unlocked();
        const i = item(action.check);
        // A new metric needs a new claim and verdict.
        const to: Item = { id: i.id, text: i.text, ...metric({ ...action, text: i.text }), claim: null, verified: null };
        c.acceptance = c.acceptance.map((x) => (x.id === i.id ? to : x));
        said = `changed how ${i.id} is checked from ${proof(i)} to ${proof(to)}`;
      } else {
        const s = c.suggestions.find((x) => x.id === action.check) ?? no(`${card.id} has no check or suggestion ${action.check}`);
        if (s.kind !== "check" || s.state !== "open") no(`${s.id} is not an open suggested check; only a check has a metric`);
        const to = { id: s.id, by: s.by, at: s.at, kind: s.kind, text: s.text, ...metric({ ...action, text: s.text }), state: s.state };
        said = `changed how ${s.id} is checked from ${proof(s)} to ${proof(to)}`;
        // CARD-7: a suggested check made the look check goes last, with the next id.
        if (to.how === "look" && s !== c.suggestions.at(-1)) {
          const id = next(c.suggestions.map((x) => x.id), "s");
          c.suggestions = [...c.suggestions.filter((x) => x !== s), { ...to, id }];
          said += `; ${RENUMBERED} ${s.id} as ${id}`;
        } else c.suggestions = c.suggestions.map((x) => (x === s ? to : x));
      }
      break;
    }
    case "removeItem":
      unlocked();
      item(action.item);
      c.acceptance = c.acceptance.filter((i) => i.id !== action.item);
      said = `removed ${action.item}`;
      break;
    case "move": {
      const why = canMove(card, action.to, who);
      if (why) no(why);
      c.status = action.to;
      if (action.to === "doing") {
        for (const i of c.acceptance) i.verified = null;
      }
      if (who.kind === "agent" && action.to === "doing") {
        c.agent = who.name;
        delete c.agentRuntime;
        if (who.agentModel === undefined) delete c.agentModel;
        else c.agentModel = oneLine(who.agentModel, "The model ID");
      }
      if (action.to === "idea" || action.to === "ready") {
        c.agent = null;
        delete c.agentModel;
        delete c.agentRuntime;
      }
      said = who.kind === "agent" && action.to === "doing" ? "took the card" : `moved to ${action.to}`;
      break;
    }
    case "claim": {
      if (card.agent !== who.name || !["doing", "review"].includes(card.status)) no(`only the agent working ${card.id} claims its items, while it is in doing or review`);
      const i = item(action.item);
      i.claim = { result: action.result, evidence: oneLine(action.evidence, "The evidence"), by: who.name, at, note: note(action.note) };
      i.verified = null;
      said = `claimed ${i.id}: ${action.result}`;
      break;
    }
    case "suggest": {
      const id = next(card.suggestions.map((s) => s.id), "s");
      c.suggestions.push({ id, by: who.name, at, kind: "change", text: oneLine(action.text, "The suggestion"), how: null, command: null, state: "open" });
      said = `suggested ${id}`;
      break;
    }
    case "suggestChecks": {
      // A new set closes the agent's open checks as replaced, so the chef never rejects them.
      if (card.status !== "idea") no(`${card.id} is ${card.status}; checks are suggested on an idea card`);
      const set = checkSet(action.checks);
      const old = c.suggestions.filter((s) => s.kind === "check" && s.state === "open" && s.by === who.name);
      for (const s of old) s.state = "replaced";
      const ids = set.map((k) => {
        const id = next(c.suggestions.map((s) => s.id), "s");
        c.suggestions.push({ id, by: who.name, at, kind: "check", ...k, state: "open" });
        return id;
      });
      said = `suggested checks ${ids.join(", ")}${old.length ? `; replaced ${old.map((s) => s.id).join(", ")}` : ""}`;
      break;
    }
    case "suggestWords": {
      if (card.status === "done") no(`${card.id} is done; its words stay as they are`);
      const text = action.text.trim() ? action.text : no("The suggested words are empty", "bad-text");
      if (text.length > 100_000) no("The suggested words are longer than 100000 characters", "bad-text");
      const old = c.suggestions.filter((s) => s.kind === "words" && s.state === "open" && s.by === who.name);
      for (const s of old) s.state = "replaced";
      const id = next(c.suggestions.map((s) => s.id), "s");
      c.suggestions.push({ id, by: who.name, at, kind: "words", text, how: null, command: null, state: "open" });
      said = `suggested new words ${id}${old.length ? `; replaced ${old.map((s) => s.id).join(", ")}` : ""}`;
      break;
    }
    case "decide": {
      const s = c.suggestions.find((x) => x.id === action.suggestion) ?? no(`${card.id} has no suggestion ${action.suggestion}`);
      if (s.state !== "open") no(`${s.id} is already ${s.state}`);
      const edited = action.text !== undefined || action.how !== undefined || action.why !== undefined;
      if (edited && (s.kind !== "check" || action.state !== "accepted")) no("Only a check is accepted in your own words");
      s.state = action.state;
      said = `${action.state === "accepted" ? "accepted" : "rejected"} ${s.id}`;
      if (s.kind === "check" && action.state === "accepted") {
        unlocked();
        const id = next(card.acceptance.map((i) => i.id), "a");
        const text = oneLine(action.text ?? s.text, "The check");
        const how = action.how ? { how: action.how, command: action.command, why: action.why } : { how: s.how, command: s.command, why: action.why ?? s.why };
        c.acceptance.push({ id, text, ...metric({ text, ...how }), claim: null, verified: null });
        said += ` as ${id}${edited ? ", edited" : ""}`;
      }
      if (s.kind === "words" && action.state === "accepted") {
        c.body = s.text;
        said += " as the words";
      }
      break;
    }
    case "approve": {
      if (card.status !== "idea") no(`${card.id} is ${card.status}; only an idea is approved`);
      if (card.approvedAt) no(`${card.id} is already approved`);
      c.approvedAt = at;
      // Once the chef approves it, the card is his, words and all, whoever proposed it.
      if (who.kind === "human") c.owner = who.name;
      said = "approved the idea";
      break;
    }
    case "absorb": {
      const f = action.from;
      if (f.id === card.id) no(`${card.id} cannot be merged into itself`);
      c.body = `${card.body.trimEnd()}${card.body.trim() ? "\n\n" : ""}## From ${f.id}: ${f.title}\n\n${f.body.trim() ? `${f.body.trim()}\n` : ""}`;
      for (const i of f.acceptance) c.acceptance.push({ id: next(c.acceptance.map((x) => x.id), "a"), text: i.text, how: i.how, command: i.command, ...(i.why ? { why: i.why } : {}), claim: null, verified: null });
      said = `merged ${f.id} into it`;
      break;
    }
    case "restore": {
      if (action.to) {
        const { id: _id, file: _file, log: _log, ...kept } = action.to;
        Object.assign(c, kept);
        if (action.to.agentModel === undefined) delete c.agentModel;
        if (action.to.agentRuntime === undefined) delete c.agentRuntime;
        if (action.to.approvedAt === undefined) delete c.approvedAt;
        if (action.to.kind === undefined) delete c.kind;
        for (const k of ["owns", "dependsOn", "slices"] as const) if (action.to[k] === undefined) delete c[k];
      } else c.archived = at;
      said = action.said;
      break;
    }
    case "take": {
      // A correction, naming the launch it replaces, takes its slice back from a card in Review (R-JSTK-41).
      if (card.status !== "ready" && card.status !== "doing" && !(card.status === "review" && action.was)) no(`${card.id} is ${card.status}; a slice is taken from a ready or doing card, or by a correction from a card in review`, "not-ready");
      const holder = oneLine(action.holder, "The holder", 120);
      if (card.slices) {
        const s = card.slices.find((x) => x.id === action.slice) ?? no(`${card.id} has no slice ${action.slice}`, "no-slice");
        if (s.state === "taken" && s.allocation !== action.allocation && (!action.was || s.allocation !== action.was)) no(`slice ${s.id} of ${card.id} is taken by ${s.allocation}`, "slice-taken");
        c.slices = card.slices.map((x) => (x === s ? { ...x, state: "taken", allocation: action.allocation } : x));
      } else {
        // A card without slices is one slice, named by its ID; it is taken while a cook works the card in Doing, and
        // records no allocation, so only a take naming the launch it replaces may take it again.
        if (action.slice !== card.id) no(`${card.id} has no slice ${action.slice}; its one slice is ${card.id}`, "no-slice");
        if (card.status === "doing" && card.agent && !action.was) no(`${card.id} is taken by ${card.agent}`, "slice-taken");
      }
      if (card.status === "ready" || card.status === "review") {
        c.status = "doing";
        for (const i of c.acceptance) i.verified = null;
      }
      c.agent = holder;
      delete c.agentModel;
      delete c.agentRuntime;
      said = card.slices ? `took slice ${action.slice} for ${holder}` : "took the card";
      break;
    }
    case "scope": {
      if (!action.paths.length) no("Name a path to add", "bad-path");
      for (const p of action.paths) {
        const why = pathFault(p);
        if (why) no(`${JSON.stringify(p)} ${why}`, "bad-path");
      }
      const owns = [...new Set([...(card.owns ?? []), ...action.paths])].sort();
      if (same(owns, card.owns)) no(`${card.id} already owns ${action.paths.join(", ")}`, "nothing-to-change");
      c.owns = owns;
      said = `added ${action.paths.join(", ")} to the paths it owns`;
      break;
    }
    case "verify": {
      unlocked();
      const i = item(action.item);
      if (who.kind === "agent") {
        if (i.how !== "command") no(`${i.id} is a look check: only the chef gives its verdict`);
        if (action.result !== "pass" || i.verified) no(`an agent's verdict is only a pass its command gave, never over the chef's: ${i.id} stays as it is`);
        if ([card.agent, i.claim?.by].includes(who.name)) no(`${who.name} worked ${card.id}; a taster or the executive chef runs its commands`, "self-verify");
      }
      i.verified = { result: action.result, by: who.name, at, note: note(action.note) };
      said = `verified ${i.id}: ${action.result}`;
      break;
    }
    case "log":
      said = oneLine(action.text, "The log line");
      break;
  }
  // CARD-7. Only a write that adds, removes or re-proves a check renumbers.
  if (action.do !== "restore") {
    const looks = (x: Card) => x.acceptance.filter((i) => i.how === "look").length;
    const asked = (x: Card) => x.suggestions.filter((s) => s.kind === "check" && s.state === "open" && s.how === "look").length;
    if (looks(c) > Math.max(1, looks(card))) no(`${card.id} would have ${looks(c)} look checks: give all but one the command that proves it (${RULE})`, "look-check");
    if (asked(c) > Math.max(1, asked(card))) no(`${card.id} would have ${asked(c)} suggested look checks open: give all but one the command that proves it (${RULE})`, "look-check");
    const shape = (x: Card) => x.acceptance.map((i) => `${i.id} ${i.how}`);
    if (!same(shape(card), shape(c))) {
      const { items, renamed } = lookLast(c.acceptance);
      c.acceptance = items;
      // So a log line naming the old id still finds it.
      if (renamed.length) said += `; ${RENUMBERED} ${renamed.join(", ")}`;
    }
  }
  return { ...c, updated: at, log: [...card.log, { at, by: who.name, text: said }] };
}

/** Starts the log line `renumbered a1 as a3, s3 as s6`. */
export const RENUMBERED = "renumbered";

/** CARD-7's order: the look check last, ids ascending. A check out of order takes the next id, never one another
 *  check holds. `renamed`: "a1 as a3", each. */
function lookLast(items: readonly Item[]): { items: Item[]; renamed: string[] } {
  const num = (id: string) => Number(id.slice(1)) || 0;
  let max = Math.max(0, ...items.map((i) => num(i.id)));
  let top = 0;
  const renamed: string[] = [];
  const ordered = [...items.filter((i) => i.how !== "look"), ...items.filter((i) => i.how === "look")].map((i) => {
    if (num(i.id) > top) {
      top = num(i.id);
      return i;
    }
    top = ++max;
    renamed.push(`${i.id} as a${max}`);
    return { ...i, id: `a${max}` };
  });
  return { items: ordered, renamed };
}

/** For a log line: its command, a look, or no metric (a check from before checks had one). */
const proof = (k: { how?: Item["how"] | null; command?: string | null }) => (k.how === "command" ? `\`${k.command}\`` : k.how === "look" ? "a look" : "no metric");

function command(a: { how: Item["how"]; command?: string | null }): string | null {
  if (a.how === "look") return null;
  return oneLine(a.command ?? "", "A command item's command");
}
const note = (n: string | null | undefined) => (n?.trim() ? oneLine(n, "The note") : null);
