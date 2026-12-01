// The board's History: every change the executive chef made to the cards for the chef (CARD-5), newest first, read
// from git, where each such commit names him (`Card-By: <name>`). An undo's subject names the change it is about
// (`undid <sha> (…)` or `put back <sha> (…)`), so each row knows whether its change is in force now. Pure apart
// from the command.
//
// Requirement: BOARD-11 The chef sees every executive chef change, and can undo it
// The board SHALL list each card commit the executive chef made, newest first, with who and when, in words: each
// card by its title, each suggestion and check by its text, never IDs or hashes (a hash sits in the tooltip). A
// change SHALL show as in force, with Undo, unless the latest undo about it undid it, so one an undo put back is in
// force again. An undo SHALL read as one short row, "Undid: …" or "Put back: …", never nested, with a button that
// says what it does. The top bar SHALL count the changes since the chef last opened the History.
// Scenario: WHEN the executive chef merged two cards and the chef undid an archive THEN History lists both, the archive marked undone.
// Scenario: WHEN a split was undone and that undo undone THEN the split is in force again, with Undo, and the put back reads as one row.
// Relied on: BOARD-11 History lists the executive chef's changes newest first, an undone one marked
// Relied on: BOARD-11 a change an undo put back is in force again, and each undo reads as one short row
// Relied on: BOARD-11 History says each change in words, with the card's title and the suggestion's text
import type { CommandSpec, Ran } from "../../core/contract";
import { type Card, type Status, undoOf } from "../../core/cards";
import { LANE_NAMES } from "./face";

/** One executive chef change: its commit, when, who, and what it did as git keeps it (`what`). `kind`: a change, or
 *  an undo that undid or put back the change `about` (itself, for a change), whose subject is `aboutWhat`. `live`:
 *  in force, so its button acts. */
export type Change = { sha: string; at: string; by: string; what: string; kind: "change" | "undid" | "put back"; about: string; aboutWhat: string; live: boolean };

const RS = "\x1e";
const US = "\x1f";

/** The card commits of the last while that matter to History: the executive chef's, and every undo. */
export function historyCommand(dir: string): CommandSpec {
  return { argv: ["git", "log", "-n", "200", `--format=%H${US}%aI${US}%s${US}%b${RS}`, "--grep=^Card-By: ", "--grep=^card: .* undid ", "--grep=^card: .* put back ", "--", dir], ttl: 5_000 };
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
      return { sha: sha!, at: at!, what, by: /^Card-By: (.+)$/m.exec(body!)?.[1]?.trim() ?? null, undo: undoOf(what) };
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
    if (r.by === null) return [];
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
 *  by its name. An ID the cards no longer hold stays as it is. */
export function words(what: string, cards: readonly Card[]): string {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const named = (id: string) => (byId.has(id) ? quote(byId.get(id)!.title) : id);
  // A subject is `<ID> <what>; <what>; <ID> <what>`: each part is about the last card named.
  const groups: { id: string | null; parts: string[] }[] = [];
  for (const piece of what.split("; ")) {
    const m = /^([A-Z][A-Z0-9]*-[1-9][0-9]*) (.+)$/.exec(piece);
    if (m) groups.push({ id: m[1]!, parts: [m[2]!] });
    else if (groups.length) groups.at(-1)!.parts.push(piece);
    else groups.push({ id: null, parts: [piece] });
  }
  return groups
    .map(({ id, parts }) => {
      const c = id ? byId.get(id) : undefined;
      const text = (list: readonly { id: string; text: string }[], key: string) => {
        const x = list.find((y) => y.id === key);
        return x ? quote(x.text) : key;
      };
      const phrases = parts.map((p) =>
        p
          .replace(/^approved, accepting (.+)$/, (_, list: string) => {
            const n = list.split(", ").length;
            return `approved, accepting ${n} check${n === 1 ? "" : "s"}`;
          })
          .replace(/\b(s\d+) as a\d+(, edited)?/, (_, s: string, edited?: string) => `${s} as a check${edited ? ", reworded" : ""}`)
          .replace(/\bmoved to (idea|ready|doing|review|done)\b/, (_, st: Status) => `moved to ${LANE_NAMES[st]}`)
          .replace(/\b(?:([A-Z][A-Z0-9]*-[1-9][0-9]*)|(s\d+)|(a\d+))\b/g, (all, card?: string, s?: string, a?: string) =>
            card ? named(card) : s ? text(c?.suggestions ?? [], s) : a ? text(c?.acceptance ?? [], a) : all,
          ),
      );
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
