// The generic `orders` module: the board of work. Every live plan and open issue as a card in a lane by
// its status, read through a plans adapter, with what waits on the chef or is blocked first. The module
// knows no kitchen paths or words: those come from the adapter and the lanes the kitchen passes in.
// See README.md.
import { ClipboardList } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, Resolved, Sources } from "../../core/contract";
import { defineModule } from "../../core/contract";
import type { Point } from "../../core/history";

/** One plan or open issue. `needs`: "chef" when it waits on the chef, "blocked" when it cannot move. */
export type Item = {
  id: string;
  title: string;
  kind: "plan" | "issue";
  /** The status word, lower case: in-progress, open, queued, deferred, gate, fixing... */
  status: string;
  /** The issue's whole state cell, when it says more than the status word. */
  note?: string;
  area: string;
  file: string;
  needs: "chef" | "blocked" | null;
  /** When the item itself was last updated, as written (a plan's `updated`, e.g. 2026-11-30). */
  updated?: string;
};

export type Area = {
  id: string;
  title: string;
  prefix: string;
  status: string;
  /** Parked areas are shown last and never raise their items. */
  parked: boolean;
  file: string;
  next: string | null;
  items: Item[];
};

/** A file the adapter could not read, named so the chef can fix it. */
export type Problem = { file: string; why: string };

export type Board =
  | { ok: true; areas: Area[]; problems: Problem[] }
  | { ok: false; pending: boolean; file: string; why: string };

/** How the module reads a kitchen's plans. `read` is pure: the adapter's sources in, the board out. */
export type PlansAdapter<S extends Sources = Sources> = {
  sources: S;
  /** The allowlisted commands those sources name; the kitchen registers them. */
  commands: Record<string, CommandSpec>;
  read: (sources: Resolved<S>) => Board;
};

/** A board lane: the statuses it holds, as the adapter writes them (lower case; a space counts as a hyphen). */
export type Lane = { key: string; name: string; statuses: string[] };

/** The default lanes, left to right, as makersketch's board has them: Now, Next, then what waits, then the backlog. */
export const LANES: Lane[] = [
  { key: "now", name: "Now", statuses: ["in-progress", "fixing"] },
  { key: "next", name: "Next", statuses: ["open"] },
  { key: "gated", name: "Gated", statuses: ["gate", "blocked"] },
  { key: "backlog", name: "Backlog", statuses: ["queued", "deferred"] },
];
/** Where an item goes whose status no lane names, so it is never dropped. Drawn only when it holds something. */
const OTHER: Lane = { key: "other", name: "Other", statuses: [] };

const RANK: Record<string, number> = { "in-progress": 0, fixing: 0, open: 1, gate: 1, queued: 2, deferred: 4 };
const rank = (i: Item) => (i.needs === "chef" ? -2 : i.needs === "blocked" ? -1 : (RANK[i.status] ?? 3));
/** The order cards keep everywhere: what waits on the chef, then what is blocked, then by status, then by id. */
export const byRank = (a: Item, b: Item) => rank(a) - rank(b) || a.id.localeCompare(b.id);

export type Card = Item & { lane: string };
export type Orders =
  | Exclude<Board, { ok: true }>
  | {
      ok: true;
      /** Live items waiting on the chef or blocked, in rank order. */
      first: Card[];
      /** The lanes to draw, in order. */
      lanes: Lane[];
      /** Areas with their cards in rank order; parked areas last. */
      areas: (Omit<Area, "items"> & { items: Card[] })[];
      problems: Problem[];
      /** Open orders over the last 30 days, from the history the sampler keeps. */
      trend: Point[];
    };

/** Sorts the board into lanes: what needs the chef first, parked areas last. Pure. */
export function order(board: Board, lanes: Lane[], trend: Point[]): Orders {
  if (!board.ok) return board;
  const lane = (status: string) => lanes.find((l) => l.statuses.includes(status.replace(/\s+/g, "-")))?.key ?? OTHER.key;
  const areas = board.areas
    .map((a) => ({ ...a, items: a.items.map((i) => ({ ...i, lane: lane(i.status) })).sort(byRank) }))
    .sort((a, b) => Number(a.parked) - Number(b.parked) || a.title.localeCompare(b.title));
  const live = areas.flatMap((a) => (a.parked ? [] : a.items));
  const first = live.filter((i) => i.needs).sort(byRank);
  return { ok: true, first, lanes: live.some((i) => i.lane === OTHER.key) ? [...lanes, OTHER] : lanes, areas, problems: board.problems, trend };
}

/** The live cards: every item of an area that is not parked. */
const live = (s: Extract<Orders, { ok: true }>) => s.areas.flatMap((a) => (a.parked ? [] : a.items));

export default function orders<S extends Sources>(adapter: PlansAdapter<S>, { lanes = LANES }: { lanes?: Lane[] } = {}) {
  return defineModule({
    id: "orders",
    title: "Orders",
    icon: ClipboardList,
    summary: "The board of work: plans and open issues in lanes by status, with what waits on the chef first.",
    sources: { ...adapter.sources, history: { kind: "history" as const, keys: ["orders.open"], days: 30 } },
    tick: 5_000,
    // The adapter reads its own sources; the history source is the module's. derive runs on the server
    // only, so the browser build (`typeof window` is "object" there) leaves `order` out of the page's JS.
    derive:
      typeof window === "undefined"
        ? (s): Orders => order(adapter.read(s as Resolved<S>), lanes, s.history["orders.open"] ?? [])
        : () => {
            throw new Error("orders: a derive ran in the browser");
          },
    badge: (s) => (s.ok ? s.first.length || null : s.pending ? null : "missing"),
    tile: (s) =>
      s.ok
        ? {
            label: "Waiting on you",
            value: s.first.length,
            tone: s.first.length ? "warn" : "ok",
            metric: { value: live(s).length, unit: "open", trend: s.trend, good: "down" },
          }
        : { label: "Orders", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" },
    // `inProgress`: the first lane's cards (Now by default), drawn by the Overview as work in progress.
    record: (s): Record<string, number> => {
      if (!s.ok) return {};
      const cards = live(s);
      return { "orders.open": cards.length, "orders.waiting": s.first.length, "orders.inProgress": cards.filter((c) => c.lane === s.lanes[0]?.key).length };
    },
    text: (s) =>
      s.ok
        ? [
            ...s.problems.map((p) => ["missing", p.file, p.why]),
            ...s.first.map((i) => [i.needs!, i.id, i.title, i.note ?? i.status]),
            ...s.areas.map((a) => [a.prefix, a.title, a.status, `${a.items.length} plans and issues`, a.next ?? ""]),
          ]
        : [[s.pending ? "reading" : "missing", s.file, s.why]],
    View: lazy(() => import("./view")),
  });
}
