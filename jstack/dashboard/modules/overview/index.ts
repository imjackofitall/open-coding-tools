// The generic `overview` module: the chef's first glance. One row per other enabled module, built
// from that module's `tile` and `badge` only, with what needs the chef sorted first.
//
// The contract has no way for a module to read another module's tile: `derive` gets only its own
// sources. So `overview(siblings)` takes the other modules, reads their sources under its own names
// (the sampler reads each source once per tick however many modules use it), runs each sibling's
// `derive`, and keeps only what `tile` and `badge` return. Sections never leave this function.
//
// Requirement: OVERVIEW-1 The Overview puts what needs the chef first
// The Overview SHALL show every other enabled module's tile and badge. A module whose tile is `bad`
// MUST sort first, then a module with a badge showing or a `warn` tile, then the rest, each group in
// the kitchen's sidebar order. A sibling whose `derive` throws MUST show as failed, naming the module.
import { LayoutGrid } from "lucide-react";
import { lazy } from "react";
import type { Badge, ModuleDef, Resolved, Sources, Tile } from "../../core/contract";
import { defineModule } from "../../core/contract";

export type Row = { id: string; title: string; tile: Tile | null; badge: Badge; rank: 0 | 1 | 2 };
export type Overview = { rows: Row[] };

// Modules differ in their sources and section; defineModule checked each one.
type AnyModule = ModuleDef<any, any>;

/** Same rule as the shell's badge: null, 0 and "" say nothing. */
const shows = (b: Badge) => b != null && b !== 0 && b !== "";

/** 0: red, the chef must act. 1: waiting on the chef, or a warning. 2: the rest. */
const rankOf = (tile: Tile | null, badge: Badge): Row["rank"] => (tile?.tone === "bad" ? 0 : shows(badge) || tile?.tone === "warn" ? 1 : 2);

const SEP = "\0";

/** The Overview for these modules, in the kitchen's sidebar order. Pass every enabled module; it skips itself. */
export function overview(modules: readonly AnyModule[]) {
  const siblings = modules.filter((m) => m.id !== "overview");
  const sources: Sources = {};
  for (const m of siblings) for (const [name, spec] of Object.entries(m.sources as Sources)) sources[`${m.id}${SEP}${name}`] = spec;

  return defineModule({
    id: "overview",
    title: "Overview",
    icon: LayoutGrid,
    summary: "Every module's tile and badge, what needs the chef first.",
    sources,
    // ponytail: re-derives every sibling at the fastest sibling's tick; give the sampler a tile hook if a sibling's derive gets slow.
    tick: Math.min(1_000, ...siblings.map((m) => m.tick)),
    derive: (resolved): Overview => {
      const all = resolved as Record<string, unknown>;
      const rows = siblings.map((m): Row => {
        const own: Record<string, unknown> = {};
        for (const name of Object.keys(m.sources)) own[name] = all[`${m.id}${SEP}${name}`];
        let tile: Tile | null;
        let badge: Badge;
        try {
          const section = m.derive(own as Resolved<Sources>);
          tile = m.tile?.(section) ?? null;
          badge = m.badge?.(section) ?? null;
        } catch (e) {
          tile = { label: "Failed", value: `${m.id} derive threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200), tone: "bad" };
          badge = "failed";
        }
        return { id: m.id, title: m.title, tile, badge, rank: rankOf(tile, badge) };
      });
      // Array.prototype.sort is stable, so each group keeps the sidebar order.
      return { rows: rows.sort((a, b) => a.rank - b.rank) };
    },
    badge: (s) => s.rows.filter((r) => r.rank < 2).length || null,
    text: (s) =>
      s.rows.length
        ? s.rows.map((r) => [r.title, r.tile ? `${r.tile.label}: ${r.tile.value}` : "no tile", shows(r.badge) ? String(r.badge) : ""])
        : [["missing", "dash.config.ts lists no module besides overview"]],
    View: lazy(() => import("./view")),
  });
}
