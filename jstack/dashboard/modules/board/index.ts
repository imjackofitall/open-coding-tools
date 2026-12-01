// The generic `board` module: the kitchen display's first screen, on makersketch's Board. Every card in
// `<dir>/<area>/cards/*.md` in a lane by its status: Ideas, Ready, Doing, Review, Done. Above the lanes, Waiting on
// you: the cards that need the chef. Beside them, the kitchen line: each cook, each lane verdict and what changed
// today, from the kitchen's own records. The human adds ideas, refines them and moves them on; agents take only
// Ready cards and report by claims and suggestions. The card format, its reader, its rules and its writes are
// core/cards' (the seam): this module only lays them out. See README.md.
import { SquareKanban } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, SourceSpec } from "../../core/contract";
import { defineModule } from "../../core/contract";
import { cardsCommand, type Deck, readDeck, sizeOf, STATUSES } from "../../core/cards";
import { cardWrites } from "../../core/cards/writes";
import { agentLine, asksOf, LANE_NAMES, passed, todoOf, waitingOnYou } from "./face";
import { type Change, historyCommand, readHistory } from "./history";
import { type Line, type LineOptions, line, lineText } from "./line";

export type BoardOptions = {
  /** The plans folder, relative to the repo root, e.g. ".plans". */
  dir: string;
  /** The human the page acts as: every write from the board is theirs. */
  chef: string;
  /** Where the kitchen line beside the lanes reads; null or left out draws the board alone. */
  line?: LineOptions | null;
};

/** The board's section: the deck, the executive chef's changes for History, and the kitchen line when the kitchen
 *  names its records. `at`: the clock; `chef`: the human the page acts as, named in its words ("Ben looks at it"). */
export type Board = Deck & { at: number; line: Line | null; chef: string; history: Change[] };

/** Newest change first in every lane, so a card just moved is at the top of its new lane. */
const newest = (a: { updated: string; id: string }, b: { updated: string; id: string }) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id);

export function board({ dir, chef, line: lineOptions = null }: BoardOptions) {
  const kitchen = lineOptions && line(lineOptions);
  const commands: Record<string, CommandSpec> = { cards: cardsCommand(dir), "board-history": historyCommand(dir), ...kitchen?.commands };
  const sources: Record<string, SourceSpec> = { cards: { kind: "command", name: "cards" }, history: { kind: "command", name: "board-history" }, ...kitchen?.sources, now: { kind: "clock" } };
  const module = defineModule({
    id: "board",
    title: "Board",
    icon: SquareKanban,
    summary: "The first screen: what waits on you, every card in its lane, and beside them each cook, each lane verdict and what changed today.",
    sources,
    tick: 5_000,
    // Reading parses front matter: on the server only, so the browser build leaves the parser out (as orders does).
    derive:
      typeof window === "undefined"
        ? (s): Board => {
            const at = s.now as number;
            const deck = readDeck(s.cards as never, dir);
            const ln = kitchen ? kitchen.derive(s as Record<string, unknown>, at) : null;
            const history = readHistory(s.history as never);
            return deck.ok ? { ...deck, cards: [...deck.cards].sort(newest), at, line: ln, chef, history } : { ...deck, at, line: ln, chef, history };
          }
        : () => {
            throw new Error("board: a derive ran in the browser");
          },
    badge: (s) => (s.ok ? waitingOnYou(s.cards).length || null : s.pending ? null : "missing"),
    // The count waiting on the chef, and what they are, so the Overview says it in words.
    tile: (s) => {
      if (!s.ok) return { label: "Board", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" };
      const n = waitingOnYou(s.cards).length;
      return { label: todoOf(s.cards) ?? "Nothing waits on you", value: n, tone: n ? "warn" : "ok", metric: { value: n, unit: n === 1 ? "card waits on you" : "cards wait on you" } };
    },
    text: (s) => [
      ...(s.ok
        ? [
            ...s.problems.map((p) => ["missing", p.file, p.why]),
            ...waitingOnYou(s.cards).map((c) => ["waiting on you", c.id, c.title, asksOf(c).map((a) => a.what).join("; ")]),
            ...STATUSES.flatMap((st) =>
              s.cards
                .filter((c) => c.status === st && !c.archived)
                .map((c) => [LANE_NAMES[st], c.id, c.title, c.estimate ? sizeOf(c.estimate) : "", `${passed(c)} of ${c.acceptance.length} passed`, agentLine(c) ?? ""]),
            ),
            ...s.cards.filter((c) => c.archived).map((c) => ["archived", c.id, c.title]),
          ]
        : [[s.pending ? "reading" : "missing", s.file, s.why]]),
      ...(s.line ? lineText(s.line, s.at) : []),
    ],
    View: lazy(() => import("./view")),
    // The page only posts writes by name; their code (zod, fs) runs on the server. Left out of the browser build.
    writes: typeof window === "undefined" ? cardWrites({ chef, dir }) : {},
  });
  return { module, commands };
}
