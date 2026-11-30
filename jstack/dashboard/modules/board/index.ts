// The generic `board` module: the human's workbench. Every card in `<dir>/<area>/cards/*.md` in a lane by its
// status: Idea, Shaping, Ready, Doing, Review, Done. The human adds ideas, shapes them, says what done means
// and moves them on; agents take only Ready cards and report by claims and suggestions. The card format,
// its reader, its rules and its writes are core/cards' (the seam): this module only lays them out.
// See README.md.
import { SquareKanban } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec } from "../../core/contract";
import { defineModule } from "../../core/contract";
import { type Card, cardsCommand, type Deck, readDeck, STATUSES, type Status, waiting } from "../../core/cards";
import { cardWrites } from "../../core/cards/writes";

export type BoardOptions = {
  /** The plans folder, relative to the repo root, e.g. ".plans". */
  dir: string;
  /** The human the page acts as: every write from the board is theirs. */
  chef: string;
};

/** The lanes' names, in STATUSES order. */
export const LANE_NAMES: Record<Status, string> = { idea: "Idea", shaping: "Shaping", ready: "Ready", doing: "Doing", review: "Review", done: "Done" };

/** A card waits on the human when an agent has handed it back for review or has a suggestion open. */
export const needsYou = (c: Card) => c.status === "review" || c.suggestions.some((s) => s.state === "open");

/** How many of its "done when" items the human has passed. */
export const passed = (c: Card) => c.acceptance.filter((i) => i.verified?.result === "pass").length;

/** What the agents are doing with a card, in one plain line, or null when they have nothing to say. */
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

/** Newest change first in every lane, so a card just moved is at the top of its new lane. */
const newest = (a: Card, b: Card) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id);

export function board({ dir, chef }: BoardOptions) {
  const commands: Record<string, CommandSpec> = { cards: cardsCommand(dir) };
  const module = defineModule({
    id: "board",
    title: "Board",
    icon: SquareKanban,
    summary: "The human's workbench: ideas become cards, cards are shaped, and only cards a human marks Ready go to agents.",
    sources: { cards: { kind: "command", name: "cards" } },
    tick: 5_000,
    // Reading parses front matter: on the server only, so the browser build leaves the parser out (as orders does).
    derive:
      typeof window === "undefined"
        ? (s): Deck => {
            const deck = readDeck(s.cards, dir);
            return deck.ok ? { ...deck, cards: [...deck.cards].sort(newest) } : deck;
          }
        : () => {
            throw new Error("board: a derive ran in the browser");
          },
    badge: (s) => (s.ok ? s.cards.filter(needsYou).length || null : s.pending ? null : "missing"),
    tile: (s) => {
      if (!s.ok) return { label: "Board", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" };
      const n = s.cards.filter(needsYou).length;
      return { label: "Board: waiting on you", value: n, tone: n ? "warn" : "ok", metric: { value: s.cards.filter((c) => c.status === "ready").length, unit: "ready" } };
    },
    text: (s) =>
      s.ok
        ? [
            ...s.problems.map((p) => ["missing", p.file, p.why]),
            ...STATUSES.flatMap((st) =>
              s.cards
                .filter((c) => c.status === st)
                .map((c) => [LANE_NAMES[st], c.id, c.title, c.size ?? "", `${passed(c)} of ${c.acceptance.length} passed`, agentLine(c) ?? ""]),
            ),
          ]
        : [[s.pending ? "reading" : "missing", s.file, s.why]],
    View: lazy(() => import("./view")),
    // The page only posts writes by name; their code (zod, fs) runs on the server. Left out of the browser build.
    writes: typeof window === "undefined" ? cardWrites({ chef, dir }) : {},
  });
  return { module, commands };
}
