// The generic `orders` module: the board of work. Areas and their plans and issues, read through a
// plans adapter, with what waits on the chef or is blocked first. The module knows no kitchen paths
// or words: those come from the adapter the kitchen passes in. See README.md.
import { ClipboardList } from "lucide-react";
import { lazy } from "react";
import type { CommandSpec, Resolved, Sources } from "../../core/contract";
import { defineModule } from "../../core/contract";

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

export type Orders = Exclude<Board, { ok: true }> | { ok: true; first: Item[]; areas: Area[]; problems: Problem[] };

const RANK: Record<string, number> = { "in-progress": 0, fixing: 0, open: 1, gate: 1, queued: 2, deferred: 4 };
const rank = (i: Item) => (i.needs === "chef" ? -2 : i.needs === "blocked" ? -1 : (RANK[i.status] ?? 3));
const byRank = (a: Item, b: Item) => rank(a) - rank(b) || a.id.localeCompare(b.id);

/** Sorts the board: what needs the chef first, parked areas last. Pure. */
export function order(board: Board): Orders {
  if (!board.ok) return board;
  const areas = board.areas
    .map((a) => ({ ...a, items: [...a.items].sort(byRank) }))
    .sort((a, b) => Number(a.parked) - Number(b.parked) || a.title.localeCompare(b.title));
  const first = areas.flatMap((a) => (a.parked ? [] : a.items.filter((i) => i.needs))).sort(byRank);
  return { ok: true, first, areas, problems: board.problems };
}

export default function orders<S extends Sources>(adapter: PlansAdapter<S>) {
  return defineModule({
    id: "orders",
    title: "Orders",
    icon: ClipboardList,
    summary: "The board of work: areas, plans and open issues, with what waits on the chef first.",
    sources: adapter.sources,
    tick: 5_000,
    derive: (s: Resolved<S>): Orders => order(adapter.read(s)),
    badge: (s) => (s.ok ? s.first.length || null : s.pending ? null : "missing"),
    tile: (s) =>
      s.ok
        ? { label: "Waiting on you", value: s.first.length, tone: s.first.length ? "warn" : "ok" }
        : { label: "Orders", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" },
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
