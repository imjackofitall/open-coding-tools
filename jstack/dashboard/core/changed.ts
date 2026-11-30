// Fired as `written` once a write is on disk; the sampler then ticks at once instead of at its next
// tick (DASH-52). One per process: Next bundles each route on its own, so the signal lives on
// globalThis, where the write route and the stream route both find it.
const key = Symbol.for("jstack.dashboard.changed");
const scope = globalThis as unknown as Record<symbol, EventTarget | undefined>;
export const changed: EventTarget = (scope[key] ??= new EventTarget());
