// The generic `overview` module: the chef's first glance. Built only from what other modules hand
// out: their `tile` (with its `metric`), `badge` and `record` numbers, and the history the sampler
// keeps of those numbers. Sections never leave this function.
//
// The contract has no way for a module to read another module's tile: `derive` gets only its own
// sources. So `overview(siblings)` takes the other modules, reads their sources under its own names
// (the sampler reads each source once per tick however many modules use it), runs each sibling's
// `derive`, and keeps only what `tile`, `badge` and `record` return.
//
// Requirement: OVERVIEW-1 The Overview puts what needs the chef first
// The Overview SHALL show every other enabled module. "Needs executive chef" MUST list each module whose tile
// is `bad` first, then each with a badge showing or a `warn` tile, each group in the kitchen's sidebar
// order. A module whose tile has no `metric` MUST still show, as a compact tile. A sibling whose
// `derive` throws MUST show as failed, naming the module. A kitchen where nothing needs the chef
// MUST say so calmly: no item, no badge.
// Relied on: OVERVIEW-1 lists red first, then waiting or warn, each in sidebar order, and leaves fine modules out
// Relied on: OVERVIEW-1 shows a module with no metric as a tile, and one with a metric as a KPI
// Relied on: OVERVIEW-1 is calm when nothing needs the chef: no item, no badge, no empty graph
// Relied on: OVERVIEW-1 shows a sibling whose derive throws as failed and first, and still shows the others
import { LayoutGrid } from "lucide-react";
import { lazy } from "react";
import type { Badge, ModuleDef, Resolved, Sources, Tile } from "../../core/contract";
import type { Point } from "../../core/history";
import { defineModule } from "../../core/contract";
import { asksOf, waitingOnYou, type VerificationRuns } from "../board/face";
import type { Board } from "../board";
import type { Card } from "../../core/cards";
import { deferredMenuCardIds, menuNeedsApproval } from "../board/menu-lane";
import type { WorkMenu } from "../board/work-items";
import { boardProgress, type BoardProgress } from "../board/progress-snapshot";
import type { Health } from "../health";
import type { KitchenActivityData } from "./kitchen-activity";

type Good = "up" | "down";
type PartTone = "ok" | "warn" | "bad" | "idle";

export type Row = { id: string; title: string; tile: Tile | null; badge: Badge; rank: 0 | 1 | 2 };
/** One number in the strip. `id`: the module it opens. */
export type Kpi = { id: string; label: string; value: number | string; unit?: string; trend?: Point[]; good?: Good; hint?: string };
/** `commits`: each day's count, for the days history has. */
export type Activity = { id: string; commits: Point[] };
export type Agents = { id: string; parts: { label: string; value: number; tone: PartTone }[] };
export type Decision = { id: string; label: string; card: Card; run?: VerificationRuns[string] };
export type Overview = { needs: Row[]; kpis: Kpi[]; activity: Activity | null; agents: Agents | null; rest: Row[]; decisions?: Decision[]; menus?: WorkMenu[]; health?: Health; progress?: BoardProgress; kitchen?: KitchenActivityData };

/** Numbers the Overview knows to look for in siblings' `record`, by history key. A kitchen may pass its own. */
export type Options = {
  /** More KPIs from a module's `record`, after its tile's metric, when it records them. */
  kpis: Record<string, { label: string; unit?: string; good?: Good }>;
  /** A daily counter ("commits today"): the activity graph shows each day's last value. */
  commits: string;
  /** One stacked bar of agent states, from the live `record` values. */
  agents: { key: string; label: string; tone: PartTone }[];
};

export const DEFAULTS: Options = {
  kpis: {
    // dora.deploysPerWeek is DORA's tile metric, with its own 12-week trend.
    "dora.leadTimeHours": { label: "Lead time", unit: "h", good: "down" },
    "dora.changeFailurePct": { label: "Change failure", unit: "%", good: "down" },
    "dora.restoreHours": { label: "Time to restore", unit: "h", good: "down" },
  },
  commits: "git.commitsToday",
  agents: [
    { key: "agents.working", label: "Working", tone: "ok" },
    { key: "agents.idle", label: "Idle", tone: "idle" },
    { key: "agents.needsYou", label: "Needs executive chef", tone: "warn" },
    { key: "agents.stuck", label: "Stuck", tone: "bad" },
    { key: "agents.failed", label: "Failed", tone: "bad" },
  ],
};

// Modules differ in their sources and section; defineModule checked each one.
type AnyModule = ModuleDef<any, any>;

/** Same rule as the shell's badge: null, 0 and "" say nothing. */
const shows = (b: Badge) => b != null && b !== 0 && b !== "";

/** 0: red, the chef must act. 1: waiting on the chef, or a warning. 2: the rest. */
const rankOf = (tile: Tile | null, badge: Badge): Row["rank"] => (tile?.tone === "bad" ? 0 : shows(badge) || tile?.tone === "warn" ? 1 : 2);

const SEP = "\0";
export const DAYS = 14;
const owner = (key: string) => key.slice(0, key.indexOf("."));

/** Each local day's last value over the last `DAYS` days, oldest first; a day with no point is left out, never zero.
 *  `today`: the live value, which the history may not hold yet; it stands for today. */
export function daily(points: readonly Point[] | undefined, now: number, today?: number): Point[] {
  const out: Point[] = [];
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - DAYS + 1);
  for (let i = 0; i < DAYS; i++) {
    const from = day.getTime();
    day.setDate(day.getDate() + 1);
    const last = i === DAYS - 1 && today !== undefined ? { v: today } : points?.findLast((p) => p.t >= from && (i === DAYS - 1 || p.t < day.getTime()));
    if (last) out.push({ t: from, v: last.v });
  }
  return out;
}

/** At most `n` points, evenly spaced, the newest kept: the page never gets a long series. */
const cap = (points: readonly Point[], n = 48) => (points.length <= n ? [...points] : Array.from({ length: n }, (_, i) => points[Math.round(((i + 1) * (points.length - 1)) / n)]!));

/** The Overview for these modules, in the kitchen's sidebar order. Pass every enabled module; it skips itself. */
export function overview(modules: readonly AnyModule[], options: Options = DEFAULTS) {
  const siblings = modules.filter((m) => m.id !== "overview");
  const sources: Sources = {};
  for (const m of siblings) for (const [name, spec] of Object.entries(m.sources as Sources)) sources[`${m.id}${SEP}${name}`] = spec;
  const keys = [...Object.keys(options.kpis), options.commits];
  sources.history = { kind: "history", keys, days: DAYS };
  sources.now = { kind: "clock" };

  return defineModule({
    id: "overview",
    title: "Overview",
    icon: LayoutGrid,
    summary: "What needs the chef now, the kitchen's key numbers and trends, then every other module's tile.",
    sources,
    // ponytail: re-derives every sibling at the fastest sibling's tick; give the sampler a tile hook if a sibling's derive gets slow.
    tick: Math.min(1_000, ...siblings.map((m) => m.tick)),
    derive: (resolved): Overview => {
      const all = resolved as Record<string, unknown>;
      const history = (all.history ?? {}) as Record<string, Point[]>;
      const now = all.now as number;
      const live: Record<string, number> = {};
      const kpis: Kpi[] = [];
      let decisions: Decision[] | undefined;
      let menus: WorkMenu[] | undefined;
      let health: Health | undefined;
      let progress: BoardProgress | undefined;
      let kitchen: KitchenActivityData | undefined;
      const rows = siblings.map((m): Row => {
        const own: Record<string, unknown> = {};
        for (const name of Object.keys(m.sources)) own[name] = all[`${m.id}${SEP}${name}`];
        let tile: Tile | null;
        let badge: Badge;
        try {
          const section = m.derive(own as Resolved<Sources>);
          if (m.id === "health") health = section as Health;
          if (m.id === "board") {
            const board = section as Board;
            progress = boardProgress(board);
            if (board.line) {
              const { cooks, plates } = board.line;
              const names = new Set(cooks.ok ? cooks.value.map(cook => cook.name) : []);
              if (plates.ok) for (const plate of plates.value) names.add(plate.slice);
              const slices = names.size ? (board.menus ?? []).flatMap(menu => menu.cards.flatMap(card =>
                card.slices.filter(slice => names.has(slice.id)).map(slice => ({ ...slice, card: card.title })))) : [];
              kitchen = { ...board.line, at: board.at, slices };
            }
            if (board.ok) {
              const deferred = deferredMenuCardIds(board.menus ?? []);
              menus = board.menus?.filter(menuNeedsApproval);
              decisions = waitingOnYou(board.cards.filter((c) => c.status !== "idea" || !deferred.has(c.id)), board.verification).map((card) => ({
                id: card.id, card, label: asksOf(card, board.verification).map((ask) => ask.what).join(" · "), run: board.verification?.[card.id],
              }));
            }
          }
          tile = m.tile?.(section) ?? null;
          badge = m.badge?.(section) ?? null;
          for (const [k, v] of Object.entries(m.record?.(section) ?? {})) if (Number.isFinite(v)) live[k.startsWith(`${m.id}.`) ? k : `${m.id}.${k}`] = v;
        } catch (e) {
          tile = { label: "Failed", value: `${m.id} derive threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200), tone: "bad" };
          badge = "failed";
        }
        // The tile's metric, then any more numbers the module records.
        const metric = tile?.metric;
        if (metric) {
          const hint = String(tile!.value) === String(metric.value) ? tile!.label : `${tile!.label}: ${tile!.value}`;
          kpis.push({ id: m.id, label: m.title, value: metric.value, unit: metric.unit, good: metric.good, trend: metric.trend && cap(metric.trend), hint });
        }
        for (const [k, spec] of Object.entries(options.kpis))
          if (owner(k) === m.id && k in live) kpis.push({ id: m.id, ...spec, value: live[k]!, trend: daily(history[k], now, live[k]) });
        return { id: m.id, title: m.title, tile, badge, rank: rankOf(tile, badge) };
      });
      const shown = new Set(kpis.map((k) => k.id));
      const parts = options.agents.filter((p) => p.key in live).map((p) => ({ label: p.label, value: live[p.key]!, tone: p.tone }));
      const commits = daily(history[options.commits], now, live[options.commits]);
      return {
        decisions, menus, health, progress, kitchen,
        // Array.prototype.sort is stable, so each group keeps the sidebar order.
        needs: rows.filter((r) => r.rank < 2).sort((a, b) => a.rank - b.rank),
        kpis,
        activity: commits.length ? { id: owner(options.commits), commits } : null,
        agents: parts.length ? { id: owner(options.agents[0]!.key), parts } : null,
        rest: rows.filter((r) => r.rank === 2 && !shown.has(r.id)),
      };
    },
    badge: (s) => s.needs.length || null,
    text: (s) => {
      if (!siblings.length) return [["missing", "dash.config.ts lists no module besides overview"]];
      const said = (r: Row) => (r.tile ? `${r.tile.label}: ${r.tile.value}` : "no tile");
      return [
        ...(s.needs.length ? s.needs.map((r) => ["needs executive chef", r.title, said(r), shows(r.badge) ? String(r.badge) : ""]) : [["calm", "nothing needs the executive chef"]]),
        ...s.kpis.map((k) => ["number", k.label, `${k.value}${k.unit ?? ""}`]),
        ...(s.agents ? [["agents", s.agents.parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")]] : []),
        ...(s.activity?.commits.length ? [["commits a day", s.activity.commits.map((p) => p.v).join(" ")]] : []),
        ...s.rest.map((r) => [r.title, said(r)]),
      ];
    },
    View: lazy(() => import("./view")),
  });
}
