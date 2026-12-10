// The shared contract: the types every part of the kitchen display codes against.
// Shapes come from makersketch's dashboard (lib/files.ts, lib/run.ts, lib/write.ts, the stream route)
// and from docs/jstack/dashboard.md "Module contract". No IO here: types and two identity helpers.
import type { ComponentType, LazyExoticComponent } from "react";
import type { z } from "zod";
import type { Point } from "./history.ts";

/** A source as the page gets it: its value, or why it is missing, with the file named. */
export type Read<T> = { ok: true; file: string; value: T } | { ok: false; file: string; why: string };

/** One allowlisted command: fixed argv run with execFile, never a shell.
 *  `arg` is the only argument pattern allowed; a spec without one takes no argument.
 *  `ttl` is how long a result is fresh, in ms; 0 means every call runs it (writes). */
export type CommandSpec = {
  argv: readonly string[];
  ttl: number;
  arg?: RegExp;
  /** Turns the one checked argument into several argv entries. */
  expand?: (arg: string) => string[];
  /** Fixed argv entries placed after the argument. */
  after?: readonly string[];
  /** The command reads its input on stdin. */
  input?: boolean;
};

/** A command's latest result; `done: false` until its first run lands. */
export type Ran = { done: true; code: number; stdout: string; stderr: string; at: number } | { done: false };

/** What a module reads. Paths are relative to the kitchen's repo root. */
export type SourceSpec =
  | { kind: "json"; path: string; schema: z.ZodType }
  | { kind: "jsonl"; path: string; schema: z.ZodType }
  | { kind: "text"; path: string; maxBytes?: number }
  | { kind: "command"; name: string; arg?: string }
  | { kind: "clock" }
  /** Recorded numbers (`<moduleId>.<name>`) from the last `days` days: at most 240 points a key, oldest first. */
  | { kind: "history"; keys: readonly string[]; days: number };

/** A JSONL read: the rows that parsed and how many were rejected. */
export type Lines<T> = { rows: T[]; rejected: number };

/** What `derive` gets for each source: the sampler resolves every spec to one of these. */
export type Sourced<S extends SourceSpec> = S extends { kind: "json"; schema: infer Z extends z.ZodType }
  ? Read<z.infer<Z>>
  : S extends { kind: "jsonl"; schema: infer Z extends z.ZodType }
    ? Read<Lines<z.infer<Z>>>
    : S extends { kind: "text" }
      ? Read<string>
      : S extends { kind: "command" }
        ? Ran
        : S extends { kind: "history" }
          ? Record<string, Point[]>
          : number; // clock: ms since the epoch, so derive never reads the clock itself

export type Sources = Record<string, SourceSpec>;
export type Resolved<S extends Sources> = { [K in keyof S]: Sourced<S[K]> };

/** A write's result. `breaches`: checks that failed after the write landed. `value`: what the write made, as it
 *  landed (a card write's card), so the page shows it at once instead of at the stream's next tick; on a refusal,
 *  what the page needs to say why in its own words (a refused undo's later change). */
export type Written = { ok: true; breaches?: string[]; text?: string; value?: unknown } | { ok: false; why: string; value?: unknown };

/** One declared action. Nothing else writes. Every write needs the owner key (core/writes.ts); `owner` is its
 *  seed, for a write that signs what it changes (a card's commit). */
export type WriteSpec<I extends z.ZodType = z.ZodType> = {
  input: I;
  run: (input: z.infer<I>, ctx: { root: string; owner: string }) => Written | Promise<Written>;
};

export type Badge = number | string | null;
export type Tone = "ok" | "warn" | "bad" | "run" | "";
/** `metric`: the number the Overview draws, with its trend; `good` says which way is better. */
export type Tile = {
  label: string;
  value: string | number;
  tone: Tone;
  metric?: { value: number | string; unit?: string; trend?: Point[]; good?: "up" | "down" };
};

/** The props a module's view gets. `write` posts one of the module's declared actions. */
export type ViewProps<Sec> = { section: Sec; write: (action: string, input: unknown) => Promise<Written> };

export type ModuleDef<S extends Sources = Sources, Sec = unknown> = {
  /** Kebab case and stable: URLs, keys and requirement IDs use it. */
  id: string;
  title: string;
  icon: ComponentType<{ size?: number; className?: string }>;
  /** The first line agents read. */
  summary: string;
  sources: S;
  /** ms between samples; the sampler never reads faster than the slowest source TTL. */
  tick: number;
  /** Pure: sources in, section out. No IO, no clock. */
  derive: (sources: Resolved<S>) => Sec;
  badge?: (section: Sec) => Badge;
  /** Numbers to keep over time, by name. The sampler stores each as `<moduleId>.<name>` (a name that already
   *  starts with `<moduleId>.` is kept as is), at most one point per 15 minutes. */
  record?: (section: Sec) => Record<string, number>;
  /** The Overview reads tiles, never other modules' sections. */
  tile?: (section: Sec) => Tile;
  /** The CLI's plain table: rows of cells. */
  text: (section: Sec) => string[][];
  View: LazyExoticComponent<ComponentType<ViewProps<Sec>>>;
  writes?: Record<string, WriteSpec>;
};

/** Identity, so a module's section type flows from `derive` into badge, tile, text and View. */
export const defineModule = <S extends Sources, Sec>(def: ModuleDef<S, Sec>): ModuleDef<S, Sec> => def;

export type Scheme = "sketchbook" | "blue" | "clean";

/** A kitchen's `dash.config.ts`. Owner and repo name are read from the remote, never hard-coded. */
export type DashConfig = {
  /** Names, the storage prefix and the page title. */
  kitchen: string;
  /** The person the display serves. */
  chef: string;
  repo: { root: string; remote: string };
  port: number;
  design: { scheme: Scheme };
  /** Module ids in sidebar order, including modules used as data sources. */
  modules: string[];
  /** Stable single-digit shortcuts for top-level modules. If omitted, use sidebar order. */
  navigation?: Readonly<Record<string, string>>;
  /** Modules nested under Stack tools: 0 opens the group, then 1–9 select in this order. */
  stackTools?: readonly string[];
  /** How generic modules read this kitchen, by module id. */
  adapters: Record<string, unknown>;
  github: { pollSeconds: number; hourlyCap: number };
};

export const defineConfig = (config: DashConfig): DashConfig => config;

/** The page's stream subscription: `GET /api/stream?module=<id>&updates=patch`.
 *  Every frame carries all badges; sections only for the module the page shows. */
export type Subscription = { module?: string; patches: boolean };

/** The data of one server-sent event, keyed by module id.
 *  A full frame is the default `message` event and holds every key;
 *  `event: patch` holds only the keys that changed. A `: ping` comment means nothing changed. */
export type Frame = { badges?: Record<string, Badge>; sections?: Record<string, unknown> };
export type StreamMessage = { event: "message"; data: Frame } | { event: "patch"; data: Frame };
