// The generic `verify` module: every acceptance item a human has not passed yet, with the agent's claim
// and its evidence, so the chef gives each one a verdict: `y` pass, `x` fail with a note. Agents claim;
// only the chef verifies. Cards are read and written through core/cards. See README.md.
import { BadgeCheck } from "lucide-react";
import { lazy } from "react";
import { z } from "zod";
import { type Card, type Claim, cardsCommand, type Item, readDeck, type Status, type Verdict, waiting } from "../../core/cards";
import { cardWrites } from "../../core/cards/writes";
import type { Ran } from "../../core/contract";
import { defineModule } from "../../core/contract";
import type { Point } from "../../core/history";

/** One acceptance item to verify, with what the page needs of its card. */
export type Row = {
  card: string;
  title: string;
  area: string;
  status: Status;
  /** The card's `updated` as the page saw it: the verdict's stale check. */
  seen: string;
  item: string;
  text: string;
  how: Item["how"];
  command: string | null;
  claim: Claim | null;
  /** The chef's last verdict when it was a fail: the item went back to the agent. */
  failed: Verdict | null;
  /** True when it waits on the chef: claimed and no verdict yet, or a `look` item on a card in review. */
  yours: boolean;
};

export type Verify =
  | { ok: false; pending: boolean; file: string; why: string }
  | { ok: true; rows: Row[]; problems: { file: string; why: string }[]; trend: Point[] };

/** Cards whose items are worth verifying: ideas and cards being shaped are still being written. */
const LIVE: readonly Status[] = ["ready", "doing", "review"];
const at = (r: Row) => Date.parse(r.claim?.at ?? "") || 0;

/** Every item without a pass verdict, the chef's first: newest claims first, then the rest by card. Pure. */
export function queue(cards: readonly Card[]): Row[] {
  const rows: Row[] = [];
  for (const c of cards) {
    const claimed = new Set(waiting(c).map((i) => i.id));
    for (const i of c.acceptance) {
      if (i.verified?.result === "pass") continue;
      const yours = claimed.has(i.id) || (c.status === "review" && i.how === "look" && !i.claim && !i.verified);
      // An item the chef failed, or one nobody has claimed, only shows while its card is live.
      if (!yours && !(LIVE.includes(c.status) || i.claim)) continue;
      rows.push({
        card: c.id, title: c.title, area: c.area, status: c.status, seen: c.updated,
        item: i.id, text: i.text, how: i.how, command: i.command, claim: i.claim,
        failed: i.verified?.result === "fail" ? i.verified : null, yours,
      });
    }
  }
  return rows.sort((a, b) => Number(b.yours) - Number(a.yours) || at(b) - at(a) || a.card.localeCompare(b.card, undefined, { numeric: true }) || a.item.localeCompare(b.item));
}

const yours = (s: Extract<Verify, { ok: true }>) => s.rows.filter((r) => r.yours).length;

const EvidenceInput = z.object({ evidence: z.string().min(1).max(500) });

/** The verify module for the cards under `dir` (`.plans` by default); verdicts are given as `chef`. */
export default function verify({ chef, dir = ".plans" }: { chef: string; dir?: string }) {
  const commands = { cards: cardsCommand(dir) };
  const module = defineModule({
    id: "verify",
    title: "Verify",
    icon: BadgeCheck,
    summary: "Acceptance items waiting for the chef's verdict, newest claims first, each with the agent's evidence.",
    sources: { cards: { kind: "command" as const, name: "cards" }, history: { kind: "history" as const, keys: ["verify.waiting"], days: 30 } },
    tick: 5_000,
    // derive and the writes run on the server only; the browser build leaves them out (see orders).
    derive:
      typeof window === "undefined"
        ? (s): Verify => {
            const deck = readDeck(s.cards as Ran, dir);
            return deck.ok ? { ok: true, rows: queue(deck.cards), problems: deck.problems, trend: s.history["verify.waiting"] ?? [] } : deck;
          }
        : () => {
            throw new Error("verify: a derive ran in the browser");
          },
    badge: (s) => (s.ok ? yours(s) || null : s.pending ? null : "missing"),
    tile: (s) =>
      s.ok
        ? { label: "Waiting for your verdict", value: yours(s), tone: yours(s) ? "warn" : "ok", metric: { value: yours(s), unit: "to check", trend: s.trend, good: "down" } }
        : { label: "Verify", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" },
    record: (s): Record<string, number> => (s.ok ? { "verify.waiting": yours(s) } : {}),
    text: (s) =>
      s.ok
        ? [
            ...s.problems.map((p) => ["missing", p.file, p.why]),
            ...s.rows.map((r) => [r.yours ? "yours" : "agent's", `${r.card} ${r.item}`, r.text, r.claim ? `${r.claim.by} says ${r.claim.result}` : "no claim", r.claim?.evidence ?? ""]),
          ]
        : [[s.pending ? "reading" : "missing", s.file, s.why]],
    View: lazy(() => import("./view")),
    // Server only. `evidence` reads a claim's evidence for the page (a file's tail, an image as a data URL,
    // or a commit's summary) and hands it back as text: not a change. Its reader uses node:fs and git, so it
    // is imported inside this branch, which the browser build drops; anywhere else the page's build fails.
    writes:
      typeof window === "undefined"
        ? {
            ...cardWrites({ chef, dir }),
            evidence: {
              input: EvidenceInput,
              destructive: false,
              run: async (input, { root }) => (await import("./evidence-read")).readEvidence(root, EvidenceInput.parse(input).evidence),
            },
          }
        : {},
  });
  return { module, commands };
}
