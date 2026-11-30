import { lazy } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { defineModule, type SourceSpec } from "./contract";
import { createSampler, type Snapshot } from "./sampler";

const Count = z.object({ n: z.number() });
const shared = { kind: "json", path: "shared.json", schema: Count } as const;

const mod = (id: string, path: string, tick: number) =>
  defineModule({
    id,
    title: id,
    icon: () => null,
    summary: id,
    sources: { own: { kind: "json", path, schema: Count }, shared },
    tick,
    derive: vi.fn((s) => ({ own: s.own.ok ? s.own.value.n : null })),
    badge: (sec) => sec.own,
    text: () => [],
    View: lazy(async () => ({ default: () => null })),
  });

afterEach(() => vi.useRealTimers());

test("a module whose sources did not change is not re-derived, and a shared source is read once per tick", () => {
  vi.useFakeTimers();
  const files: Record<string, number> = { "a.json": 1, "b.json": 1, "shared.json": 0 };
  const read = vi.fn((spec: SourceSpec) => (spec.kind === "json" ? { ok: true, file: spec.path, value: { n: files[spec.path] } } : null));
  const a = mod("a", "a.json", 1000);
  const b = mod("b", "b.json", 1000);
  const changes: Snapshot[] = [];
  const sampler = createSampler([a, b], read);
  sampler.start({ change: (c) => changes.push(c), fail: (e) => { throw e; } });
  try {
    expect(read).toHaveBeenCalledTimes(3); // a.json, b.json, shared.json once for both modules
    expect(changes[0]!.badges).toEqual({ a: "1", b: "1" });

    files["b.json"] = 2;
    vi.advanceTimersByTime(1000);
    expect(a.derive).toHaveBeenCalledTimes(1);
    expect(b.derive).toHaveBeenCalledTimes(2);
    expect(changes[1]).toEqual({ badges: { b: "2" }, sections: { b: '{"own":2}' } });

    vi.advanceTimersByTime(1000);
    expect(a.derive).toHaveBeenCalledTimes(1);
    expect(b.derive).toHaveBeenCalledTimes(2);
    expect(changes[2]).toEqual({ badges: {}, sections: {} });
  } finally {
    sampler.stop();
  }
});

test("each module ticks at its own interval", () => {
  vi.useFakeTimers();
  const read = vi.fn((spec: SourceSpec) => (spec.kind === "json" ? { ok: true, file: spec.path, value: { n: 1 } } : null));
  const fast = mod("fast", "fast.json", 1000);
  const slow = mod("slow", "slow.json", 5000);
  const sampler = createSampler([fast, slow], read);
  sampler.start({ change: () => {}, fail: (e) => { throw e; } });
  try {
    read.mockClear();
    vi.advanceTimersByTime(4000);
    expect(read.mock.calls.filter(([s]) => s.kind === "json" && s.path === "slow.json")).toHaveLength(0);
    expect(read.mock.calls.filter(([s]) => s.kind === "json" && s.path === "fast.json")).toHaveLength(4);
    vi.advanceTimersByTime(1000);
    expect(read.mock.calls.filter(([s]) => s.kind === "json" && s.path === "slow.json")).toHaveLength(1);
  } finally {
    sampler.stop();
  }
});
