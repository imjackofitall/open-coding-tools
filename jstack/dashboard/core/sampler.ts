// One sampler per process (docs/jstack/dashboard.md "Core"). One timer; each module ticks at its own
// `tick`; a source is read once per tick however many modules use it; a module whose sources did not
// change is not re-derived. A write's `written` event ticks every module now, and again on `refreshed`, once
// the command reads it set running have landed (DASH-52).
// With a history store, the sampler serves `history` sources and keeps what each module's `record` returns.
import { changed } from "./changed";
import type { ModuleDef, Resolved, SourceSpec, Sources } from "./contract";
import type { History } from "./history";

/** Resolves one spec to what `derive` gets. Sync, like the sources: a command returns its latest
 *  cached result and refreshes behind it. A throw is a failed read, which ends every stream. */
export type ReadSource = (spec: SourceSpec) => unknown;

/** Badges and sections as JSON text, by module id. */
export type Snapshot = { badges: Record<string, string>; sections: Record<string, string> };

/** `change` gets only the keys that changed this tick, possibly none. After `fail` the sampler has stopped. */
export type Listener = { change: (changes: Snapshot) => void; fail: (error: unknown) => void };

// Modules differ in their sources and section, so the list is typed loosely; defineModule checked each one.
type AnyModule = ModuleDef<any, any>;

export type Sampler = ReturnType<typeof createSampler>;

/** Without `history`, history sources are empty and nothing is recorded. */
export function createSampler(modules: readonly AnyModule[], read: ReadSource, now: () => number = Date.now, history?: History) {
  type Slot = { due: number; inputs?: string; recorded?: Record<string, number> };
  let slots = new Map<AnyModule, Slot>();
  let state: Snapshot = { badges: {}, sections: {} };
  let listener: Listener | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Two modules may read one path through different schemas, so a schema is part of the read's key.
  const schemas = new WeakMap<object, number>();
  let schemaCount = 0;
  const schemaId = (schema: object) => {
    if (!schemas.has(schema)) schemas.set(schema, ++schemaCount);
    return schemas.get(schema);
  };
  const keyOf = (spec: SourceSpec) => {
    if (spec.kind === "clock") return "clock";
    if (spec.kind === "history") return `history\0${spec.days}\0${spec.keys.join("\0")}`;
    if (spec.kind === "command") return `command\0${spec.name}\0${spec.arg ?? ""}`;
    if (spec.kind === "text") return `text\0${spec.path}\0${spec.maxBytes ?? ""}`;
    return `${spec.kind}\0${spec.path}\0${schemaId(spec.schema)}`;
  };
  const resolve = (spec: SourceSpec, t: number) => {
    if (spec.kind === "clock") return t;
    if (spec.kind !== "history") return read(spec);
    return history?.read(spec.keys, spec.days, t) ?? Object.fromEntries(spec.keys.map((k) => [k, []]));
  };
  // A name already under the module's id is kept; any other is put under it.
  const keyed = (id: string, values: Record<string, number>) => {
    const out: Record<string, number> = {};
    for (const [name, v] of Object.entries(values)) out[name.startsWith(`${id}.`) ? name : `${id}.${name}`] = v;
    return out;
  };

  function tick(all: boolean) {
    if (!listener) return;
    clearTimeout(timer);
    const t = now();
    const reads = new Map<string, unknown>();
    const out: Snapshot = { badges: {}, sections: {} };
    try {
      for (const mod of modules) {
        const slot = slots.get(mod) ?? { due: 0 };
        slots.set(mod, slot);
        if (!all && slot.due > t) continue;
        slot.due = t + mod.tick;
        const sources: Record<string, unknown> = {};
        for (const [name, spec] of Object.entries(mod.sources as Record<string, SourceSpec>)) {
          const key = keyOf(spec);
          if (!reads.has(key)) reads.set(key, resolve(spec, t));
          sources[name] = reads.get(key);
        }
        // ponytail: compares serialised inputs each tick; use the files source's mtime stamps if a big source makes this slow.
        const inputs = JSON.stringify(sources);
        if (inputs !== slot.inputs) {
          slot.inputs = inputs;
          const section = mod.derive(sources as Resolved<Sources>);
          if (history && mod.record) slot.recorded = keyed(mod.id, mod.record(section));
          const text = JSON.stringify(section) ?? "null";
          const badge = JSON.stringify(mod.badge?.(section) ?? null);
          if (state.sections[mod.id] !== text) out.sections[mod.id] = state.sections[mod.id] = text;
          if (state.badges[mod.id] !== badge) out.badges[mod.id] = state.badges[mod.id] = badge;
        }
        // Every due tick, changed or not, so an unchanged value is still written once an hour.
        if (slot.recorded) history?.record(slot.recorded, t);
      }
    } catch (error) {
      const failed = listener;
      stop();
      failed.fail(error);
      return;
    }
    const next = Math.min(...[...slots.values()].map((s) => s.due));
    if (Number.isFinite(next)) timer = setTimeout(() => tick(false), Math.max(0, next - now()));
    listener.change(out);
  }

  const written = () => tick(true);

  /** Starts ticking and ticks every module at once; `listener` gets that first tick before this returns. */
  function start(l: Listener) {
    listener = l;
    changed.addEventListener("written", written);
    changed.addEventListener("refreshed", written);
    tick(true);
  }

  /** Stops the timer and forgets every value, so the next start reads everything fresh. */
  function stop() {
    clearTimeout(timer);
    changed.removeEventListener("written", written);
    changed.removeEventListener("refreshed", written);
    listener = undefined;
    slots = new Map();
    state = { badges: {}, sections: {} };
  }

  return { start, stop, running: () => listener !== undefined, current: (): Snapshot => state };
}
