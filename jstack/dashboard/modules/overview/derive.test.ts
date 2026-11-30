// OVERVIEW-1: what needs the chef sorts first; a sibling's failure shows, never hides; each sibling
// reads its own sources even when two use the same source name.
import { describe, expect, it } from "vitest";
import type { Badge, ModuleDef, Tone } from "../../core/contract";
import { overview } from "./index";

// A sibling whose `n` source is its tile's value; its tone and badge are fixed.
const mod = (id: string, tone: Tone, badge: Badge = null): ModuleDef<any, any> =>
  ({
    id,
    title: id,
    sources: { n: { kind: "text", path: `${id}.txt` } },
    tick: 2_000,
    derive: ({ n }: { n: { ok: true; value: string } }) => n.value,
    tile: (v: string) => ({ label: "n", value: v, tone }),
    badge: () => badge,
  }) as unknown as ModuleDef<any, any>;

const read = (ids: string[]) => Object.fromEntries(ids.map((id) => [`${id}\0n`, { ok: true, file: `${id}.txt`, value: `${id} value` }]));

describe("overview derive", () => {
  it("puts red first, then waiting or warn, then the rest, each in sidebar order", () => {
    const ids = ["fine", "waits", "red", "warns", "red2", "zero"];
    const o = overview([mod("fine", "ok"), mod("waits", "ok", 2), mod("red", "bad"), mod("warns", "warn"), mod("red2", "bad", 1), mod("zero", "run", 0)]);
    const s = o.derive(read(ids) as never);
    expect(s.rows.map((r) => [r.id, r.rank])).toEqual([["red", 0], ["red2", 0], ["waits", 1], ["warns", 1], ["fine", 2], ["zero", 2]]);
    expect(o.badge?.(s)).toBe(4);
  });

  it("gives each sibling its own source when two use the same name, and skips itself", () => {
    const o = overview([mod("a", "ok"), mod("b", "ok"), { ...mod("overview", "bad") }]);
    expect(Object.keys(o.sources)).toEqual(["a\0n", "b\0n"]);
    const s = o.derive(read(["a", "b"]) as never);
    expect(s.rows.map((r) => r.tile?.value)).toEqual(["a value", "b value"]);
    expect(o.badge?.(s)).toBeNull();
  });

  it("shows a sibling whose derive throws as failed and first, and still shows the others", () => {
    const broken = { ...mod("broken", "ok"), derive: () => { throw new Error("bad json"); } };
    const s = overview([mod("a", "ok"), broken]).derive(read(["a"]) as never);
    expect(s.rows[0]).toMatchObject({ id: "broken", rank: 0, badge: "failed", tile: { tone: "bad", value: expect.stringContaining("broken derive threw: bad json") } });
    expect(s.rows[1]).toMatchObject({ id: "a", tile: { value: "a value" } });
  });
});
