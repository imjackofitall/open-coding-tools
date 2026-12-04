// The board's History: every change the executive chef made to the cards for the chef (CARD-5), and every undo the
// chef made of one, newest first, read from git. An executive chef commit names him (`Card-By: <name>`); the chef's
// own undo from the page is signed with the owner key (`Card-Owner:`). An undo's subject names the change it is
// about (`undid <sha> (…)` or `put back <sha> (…)`), so each row knows whether its change is in force now. Pure
// apart from the command.
//
// Requirement: BOARD-11 The chef sees every executive chef change, and can undo it
// The board SHALL list each card commit the executive chef made, and each undo the chef made himself, newest first,
// with who and when, in words: each card by its title, each suggestion and check by its text, never IDs or hashes
// (a hash sits in the tooltip). A row SHALL say what changed, once: a title's old and new words, a check's old and
// new metric, a split or a merge never restated from the other card. A change SHALL show as in force, with Undo,
// unless the latest undo about it undid it, so one an undo put back is in force again. An undo SHALL read as one
// short row, "Undid: …" or "Put back: …", never nested, with a button that says what it does, so the chef's own
// Undo can be put back. A refused Undo SHALL name the change to undo first as its row reads. The top bar SHALL
// count the executive chef's changes since the chef last opened the History.
// Scenario: WHEN the executive chef merged two cards and the chef undid an archive THEN History lists both, the archive marked undone.
// Scenario: WHEN a split was undone and that undo undone THEN the split is in force again, with Undo, and the put back reads as one row.
// Scenario: WHEN the chef presses Undo on a change THEN an "Undid: …" row by him appears, with Put back.
// Scenario: WHEN an Undo is refused because a later change holds what it made THEN it names that change as its row reads.
// Scenario: WHEN the kitchen ignores .plans/ THEN History reads the private card commits and Undo works there.
// Relied on: BOARD-11 History lists the executive chef's changes newest first, an undone one marked
// Relied on: BOARD-11 a change an undo put back is in force again, and each undo reads as one short row
// Relied on: BOARD-11 History says each change in words, with the card's title and the suggestion's text
// Relied on: BOARD-11 the chef's own undo is listed as his, with Put back, and is not counted as new
// Relied on: BOARD-11 a row says what changed once: a title's words, a check's metric, a split or merge
// Relied on: BOARD-11 a refused Undo names the change to undo first as its row reads
// Relied on: BOARD-11 private card changes appear in History and the chef can undo and put them back
import type { CommandSpec, Ran } from "../../core/contract";
import { type Card, RENUMBERED, type Status, undoOf } from "../../core/cards";
import { LANE_NAMES } from "./face";

/** One row: its commit, when, who (null: the chef himself, whose undo the owner key signed), and what it did as git
 *  keeps it (`what`). `kind`: a change, or an undo that undid or put back the change `about` (itself, for a
 *  change), whose subject is `aboutWhat`. `live`: in force, so its button acts. */
export type Change = { sha: string; at: string; by: string | null; what: string; kind: "change" | "undid" | "put back"; about: string; aboutWhat: string; live: boolean };

const RS = "\x1e";
const US = "\x1f";

// The standalone approval is distinct from historical approvals which also moved the card.
export const IDEA_APPROVAL = /^approved the idea(?:;|$)/i;

/** The card commits of the last while that matter to History: the executive chef's, and every undo. */
export function historyCommand(dir: string): CommandSpec {
  // Git finds the private plans repository if present, otherwise it reads this folder's history in the kitchen.
  return { argv: ["git", "-C", dir, "log", "-n", "200", `--format=%H${US}%aI${US}%s${US}%b${RS}`, "--grep=^Card-By: ", "--grep=^card: .* undid ", "--grep=^card: .* put back ", "--", "."], ttl: 5_000 };
}

/** The text in an undo's first brackets: the change it names, as its subject was when the undo was made. */
function inner(what: string): string {
  const start = what.indexOf("(") + 1;
  let depth = 1;
  let i = start;
  for (; i < what.length && depth; i++) depth += what[i] === "(" ? 1 : what[i] === ")" ? -1 : 0;
  return what.slice(start, depth ? i : i - 1);
}

/** The changes from the command's output, newest first. Not read yet, not a git repo, or no such commits: none. */
export function readHistory(ran: Ran | undefined): Change[] {
  if (!ran?.done || ran.code !== 0) return [];
  const rows = ran.stdout
    .split(RS)
    .map((r) => r.replace(/^\n/, "").split(US))
    .filter((r) => r.length === 4)
    .map(([sha, at, subject, body]) => {
      const what = subject!.replace(/^card: /, "");
      const owner = /^Card-Owner: /m.test(body!);
      return { sha: sha!, at: at!, what, by: /^Card-By: (.+)$/m.exec(body!)?.[1]?.trim() ?? null, owner, undo: undoOf(what) };
    });
  type Row = (typeof rows)[number];
  // The change a row is about and how often it has turned since: each undo turns it once, a put back names it as
  // turned twice, and an older undo of an undo is followed back to its change.
  const about = (r: Row): { sha: string; what: string; turns: number } => {
    if (!r.undo) return { sha: r.sha, what: r.what, turns: 0 };
    const t = rows.find((x) => x.sha.startsWith(r.undo!.sha));
    if (t?.undo && r.undo.verb === "undid") {
      const a = about(t);
      return { ...a, turns: a.turns + 1 };
    }
    return { sha: t?.sha ?? r.undo.sha, what: t?.what ?? inner(r.what), turns: r.undo.verb === "undid" ? 1 : 2 };
  };
  const told = rows.map((r) => ({ r, a: about(r) }));
  // The latest undo about each change, by its short sha: rows are newest first.
  const latest = new Map<string, (typeof told)[number]>();
  for (const t of told) if (t.r.undo && !latest.has(t.a.sha.slice(0, 7))) latest.set(t.a.sha.slice(0, 7), t);
  return told.flatMap(({ r, a }) => {
    // The executive chef's commits, and the chef's own undos; any other undo is no one's to answer for here.
    if (r.by === null && !(r.undo && r.owner)) return [];
    const last = latest.get(a.sha.slice(0, 7));
    const kind = !r.undo ? "change" : a.turns % 2 ? "undid" : "put back";
    return [{ sha: r.sha, at: r.at, by: r.by, what: r.what, kind, about: a.sha, aboutWhat: a.what, live: r.undo ? last?.r === r : !(last && last.a.turns % 2) }];
  });
}

/** A text in quotes, on one line and at most 80 characters. */
function quote(text: string): string {
  const line = text.trim().split("\n")[0]!;
  return `“${line.length > 80 ? `${line.slice(0, 79)}…` : line}”`;
}

/** A change's subject in the chef's words: each card by its title, each suggestion and check by its text, each lane
 *  by its name, and what one card's part says of another said once. An ID the cards no longer hold stays as it is;
 *  words in quotes or backticks (a title, a command) stay as written. */
export function words(what: string, cards: readonly Card[]): string {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const named = (id: string) => (byId.has(id) ? quote(byId.get(id)!.title) : id);
  // A subject is `<ID> <what>; <what>; <ID> <what>`: each part is about the last card named. A "; " inside a
  // title or a command is not a break between parts.
  const quoted = (s: string) => s.split("“").length > s.split("”").length || s.split("`").length % 2 === 0;
  const pieces: string[] = [];
  for (const p of what.split("; ")) {
    if (pieces.length && quoted(pieces.at(-1)!)) pieces.push(`${pieces.pop()}; ${p}`);
    else pieces.push(p);
  }
  const groups: { id: string | null; parts: string[] }[] = [];
  for (const piece of pieces) {
    const m = /^([A-Z][A-Z0-9]*-[1-9][0-9]*) (.+)$/.exec(piece);
    if (m) groups.push({ id: m[1]!, parts: [m[2]!] });
    else if (groups.length) groups.at(-1)!.parts.push(piece);
    else groups.push({ id: null, parts: [piece] });
  }
  // A split's new card was "created", and a merged card was "merged into" the card that took it: the other card's
  // part already says so. Which check took a new id is bookkeeping, not a change.
  const has = (part: string) => groups.some((g) => g.parts.includes(part));
  const again = (id: string | null, p: string) =>
    (p === "created" && has(`split into ${id}`)) || (p.startsWith("merged into ") && has(`merged ${id} into it`)) || p.startsWith(`${RENUMBERED} `);
  return groups
    .map(({ id, parts }) => ({ id, parts: parts.filter((p) => !again(id, p)) }))
    .filter((g) => g.parts.length)
    .map(({ id, parts }) => {
      const c = id ? byId.get(id) : undefined;
      // A check that took a new id (CARD-7) is followed to it: the card's log says `renumbered a1 as a3`. A new id
      // is always higher, so the chain ends.
      const renamed = new Map<string, string>();
      for (const { text } of c?.log ?? [])
        for (const p of text.split("; ")) if (p.startsWith(`${RENUMBERED} `)) for (const [, from, to] of p.matchAll(/\b([as]\d+) as ([as]\d+)\b/g)) renamed.set(from!, to!);
      const text = (list: readonly { id: string; text: string }[], key: string) => {
        let x = list.find((y) => y.id === key);
        for (let k = key; !x && renamed.has(k); ) {
          k = renamed.get(k)!;
          x = list.find((y) => y.id === k);
        }
        return x ? quote(x.text) : key;
      };
      // Only the words outside quotes and backticks (the odd pieces of the split) are the subject's own.
      const phrase = (p: string) =>
        p
          .replace(/^approved, accepting (.+)$/, (_, list: string) => {
            const n = list.split(", ").length;
            return `approved, accepting ${n} check${n === 1 ? "" : "s"}`;
          })
          .replace(/\b(s\d+) as a\d+(, edited)?/, (_, s: string, edited?: string) => `${s} as a check${edited ? ", reworded" : ""}`)
          .replace(/\bmoved to (idea|ready|doing|review|done)\b/, (_, st: Status) => `moved to ${LANE_NAMES[st]}`)
          .replace(/\b(?:([A-Z][A-Z0-9]*-[1-9][0-9]*)|(s\d+)|(a\d+))\b/g, (all, card?: string, s?: string, a?: string) =>
            card ? named(card) : s ? text(c?.suggestions ?? [], s) : a ? text(c?.acceptance ?? [], a) : all,
          );
      const phrases = parts.map((p) => p.split(/(“[^”]*”|`[^`]*`)/).map((x, n) => (n % 2 ? x : phrase(x))).join(""));
      return id ? `${named(id)}: ${phrases.join(", ")}` : phrases.join(", ");
    })
    .join("; ");
}

/** The row in the chef's words: the change, or what an undo did to it. */
export const said = (c: Change, cards: readonly Card[]) => (c.kind === "change" ? words(c.what, cards) : `${c.kind === "undid" ? "Undid" : "Put back"}: ${words(c.aboutWhat, cards)}`);
/** What the row's button does: a change and a put back are undone, an undo is put back. */
export const pressOf = (c: Change) => (c.kind === "undid" ? "Put back" : c.kind === "put back" ? "Undo again" : "Undo");
/** What came after a row no longer in force: a change or a put back was undone, an undo was put back. Never a
 *  button's words, so a label is not read as one. */
export const stateOf = (c: Change) => (c.kind === "undid" ? "Put back since" : "Undone");
/** How many rows came since `since` (ms) that the chef did not make himself: the top bar's "n new". */
export const newSince = (changes: readonly Change[], since: number) => changes.filter((c) => c.by !== null && Date.parse(c.at) > since).length;

/** Why the page could not undo, in the rows' words. A refused undo's `value` names the later change that holds what
 *  this one made (`first`, its subject `what`): said as its row reads, to undo first, or as History does not list it.
 *  Any other refusal as it came. */
export function refusal(why: string, value: unknown, changes: readonly Change[], cards: readonly Card[]): string {
  const v = value as { first?: string; what?: string } | undefined;
  if (!v?.first) return why;
  const row = changes.find((c) => c.sha.startsWith(v.first!));
  if (row) return `it was changed again later. Undo this first: ${said(row, cards)}`;
  return `it was changed again later, by a change History does not list: ${words(v.what ?? "", cards)}`;
}
