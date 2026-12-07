// OVERVIEW-1: what needs the chef sorts first; a module with no metric still shows; a sibling's failure
// shows, never hides; a calm kitchen says so; daily series never invent a zero.
import { describe, expect, it } from "vitest";
import type { Badge, ModuleDef, Tile, Tone } from "../../core/contract";
import { daily, overview } from "./index";

// A sibling whose `n` source is its tile's value; its tone, badge, metric and records are fixed.
const mod = (id: string, tone: Tone, badge: Badge = null, extra: { metric?: Tile["metric"]; record?: Record<string, number> } = {}): ModuleDef<any, any> =>
  ({
    id,
    title: id,
    sources: { n: { kind: "text", path: `${id}.txt` } },
    tick: 2_000,
    derive: ({ n }: { n: { ok: true; value: string } }) => n.value,
    tile: (v: string) => ({ label: "n", value: v, tone, metric: extra.metric }),
    badge: () => badge,
    record: extra.record && (() => extra.record),
  }) as unknown as ModuleDef<any, any>;

const NOW = new Date(2026, 10, 30, 15).getTime();
const at = (day: number, hour: number) => new Date(2026, 10, day, hour).getTime();
const read = (ids: string[], history: Record<string, { t: number; v: number }[]> = {}) => ({
  ...Object.fromEntries(ids.map((id) => [`${id}\0n`, { ok: true, file: `${id}.txt`, value: `${id} value` }])),
  history,
  now: NOW,
});

describe("overview derive", () => {
  it("OVERVIEW-1 lists red first, then waiting or warn, each in sidebar order, and leaves fine modules out", () => {
    const ids = ["fine", "waits", "red", "warns", "red2", "zero"];
    const o = overview([mod("fine", "ok"), mod("waits", "ok", 2), mod("red", "bad"), mod("warns", "warn"), mod("red2", "bad", 1), mod("zero", "run", 0)]);
    const s = o.derive(read(ids) as never);
    expect(s.needs.map((r) => [r.id, r.rank])).toEqual([["red", 0], ["red2", 0], ["waits", 1], ["warns", 1]]);
    expect(s.rest.map((r) => r.id)).toEqual(["fine", "zero"]);
    expect(o.badge?.(s)).toBe(4);
  });

  it("OVERVIEW-1 shows a module with no metric as a tile, and one with a metric as a KPI", () => {
    const counted = mod("counted", "ok", null, { metric: { value: 7, unit: "open", good: "down" } });
    const s = overview([mod("plain", "ok"), counted, { ...mod("bare", "ok"), tile: undefined }]).derive(read(["plain", "counted", "bare"]) as never);
    expect(s.rest.map((r) => [r.id, r.tile?.value ?? null])).toEqual([["plain", "plain value"], ["bare", null]]);
    expect(s.kpis).toEqual([{ id: "counted", label: "counted", value: 7, unit: "open", good: "down", trend: undefined, hint: "n: counted value" }]);
  });

  it("OVERVIEW-1 is calm when nothing needs the chef: no item, no badge, no empty graph", () => {
    const o = overview([mod("a", "ok"), mod("b", "run", 0)]);
    const s = o.derive(read(["a", "b"]) as never);
    expect(s.needs).toEqual([]);
    expect(o.badge?.(s)).toBeNull();
    expect([s.activity, s.agents]).toEqual([null, null]);
    expect(o.text(s)[0]).toEqual(["calm", "nothing needs the executive chef"]);
  });

  it("OVERVIEW-1 shows a sibling whose derive throws as failed and first, and still shows the others", () => {
    const broken = { ...mod("broken", "ok"), derive: () => { throw new Error("bad json"); } };
    const s = overview([mod("a", "ok"), broken]).derive(read(["a"]) as never);
    expect(s.needs[0]).toMatchObject({ id: "broken", rank: 0, badge: "failed", tile: { tone: "bad", value: expect.stringContaining("broken derive threw: bad json") } });
    expect(s.rest[0]).toMatchObject({ id: "a", tile: { value: "a value" } });
  });

  it("gives each sibling its own source when two use the same name, and skips itself", () => {
    const o = overview([mod("a", "ok"), mod("b", "ok"), { ...mod("overview", "bad") }]);
    expect(Object.keys(o.sources).filter((k) => k.includes("\0"))).toEqual(["a\0n", "b\0n"]);
    expect(o.derive(read(["a", "b"]) as never).rest.map((r) => r.tile?.value)).toEqual(["a value", "b value"]);
  });

  it("draws agents and commits from live records, with today's live value over stale history", () => {
    const agents = mod("agents", "ok", null, { record: { working: 2, "agents.stuck": 1 } });
    const git = mod("git", "ok", null, { record: { commitsToday: 5 } });
    const history = { "git.commitsToday": [{ t: at(27, 9), v: 1 }, { t: at(27, 18), v: 4 }, { t: at(30, 9), v: 2 }] };
    const s = overview([agents, git]).derive(read(["agents", "git"], history) as never);
    expect(s.agents).toEqual({ id: "agents", parts: [{ label: "Working", value: 2, tone: "ok" }, { label: "Stuck", value: 1, tone: "bad" }] });
    expect(s.activity?.commits).toEqual([{ t: at(27, 0), v: 4 }, { t: at(30, 0), v: 5 }]);
  });
});

describe("daily", () => {
  it("keeps each day's last value, leaves out days with none, and drops what is older than 14 days", () => {
    const points = [{ t: at(1, 12), v: 9 }, { t: at(17, 10), v: 3 }, { t: at(17, 23), v: 6 }, { t: at(29, 8), v: 0 }];
    expect(daily(points, NOW)).toEqual([{ t: at(17, 0), v: 6 }, { t: at(29, 0), v: 0 }]);
    expect(daily([], NOW)).toEqual([]);
  });
});
