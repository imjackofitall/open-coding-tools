import { lazy } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { changed } from "./changed";
import { defineModule, type SourceSpec } from "./contract";
import { createSampler } from "./sampler";
import { createStream, subscription } from "./stream";

const Count = z.object({ n: z.number() });
const files: Record<string, number> = {};
const read = vi.fn((spec: SourceSpec) => {
  if (spec.kind !== "json") return null;
  if (!(spec.path in files)) throw new Error(`read failed: ${spec.path}`);
  return { ok: true, file: spec.path, value: { n: files[spec.path] } };
});

const mod = (id: string, tick: number, badge = true) =>
  defineModule({
    id,
    title: id,
    icon: () => null,
    summary: id,
    sources: { own: { kind: "json", path: `${id}.json`, schema: Count } },
    tick,
    derive: (s) => ({ n: s.own.ok ? s.own.value.n : null }),
    badge: badge ? (sec) => sec.n : undefined,
    text: () => [],
    View: lazy(async () => ({ default: () => null })),
  });

const open = (stream: ReturnType<typeof createStream>, url: string) => stream.open(subscription(`http://localhost/api/stream${url}`)).getReader();
const next = async (reader: ReadableStreamDefaultReader<Uint8Array>) => new TextDecoder().decode((await reader.read()).value);

afterEach(() => {
  vi.useRealTimers();
  for (const key of Object.keys(files)) delete files[key];
});

test("DASH-3 a reader of module A gets no patch for module B", async () => {
  vi.useFakeTimers();
  Object.assign(files, { "a.json": 1, "b.json": 1 });
  const stream = createStream(createSampler([mod("a", 1000), mod("b", 1000, false)], read));
  const ofA = open(stream, "?module=a&updates=patch");
  const ofB = open(stream, "?module=b&updates=patch");
  try {
    expect(await next(ofA)).toBe('data: {"badges":{"a":1,"b":null},"sections":{"a":{"n":1}}}\n\n');
    expect(await next(ofB)).toBe('data: {"badges":{"a":1,"b":null},"sections":{"b":{"n":1}}}\n\n');
    files["b.json"] = 2;
    vi.advanceTimersByTime(1000);
    expect(await next(ofA)).toBe(": ping\n\n");
    expect(await next(ofB)).toBe('event: patch\ndata: {"sections":{"b":{"n":2}}}\n\n');
  } finally {
    await Promise.all([ofA.cancel(), ofB.cancel()]);
  }
});

test("DASH-52 a write's changed event ticks now, and the last reader out stops the sampler", async () => {
  vi.useFakeTimers();
  files["a.json"] = 1;
  const stream = createStream(createSampler([mod("a", 60_000)], read));
  const reader = open(stream, "?module=a");
  try {
    await next(reader);
    files["a.json"] = 2;
    changed.dispatchEvent(new Event("written"));
    expect(await next(reader)).toBe('data: {"badges":{"a":2},"sections":{"a":{"n":2}}}\n\n');
  } finally {
    await reader.cancel();
  }
  read.mockClear();
  changed.dispatchEvent(new Event("written"));
  vi.advanceTimersByTime(120_000);
  expect(read).not.toHaveBeenCalled();
});

test("DASH-3 a failed read errors every reader and a reconnect starts fresh", async () => {
  files["a.json"] = 1;
  files["b.json"] = 1;
  const stream = createStream(createSampler([mod("a", 1000), mod("b", 1000)], read));
  const first = open(stream, "?module=a&updates=patch");
  const second = open(stream, "?module=b");
  await Promise.all([first.read(), second.read()]);
  delete files["b.json"];
  changed.dispatchEvent(new Event("written"));
  await Promise.all([expect(first.read()).rejects.toThrow("read failed"), expect(second.read()).rejects.toThrow("read failed")]);
  files["b.json"] = 3;
  const reconnected = open(stream, "?module=a&updates=patch");
  try {
    expect(await next(reconnected)).toBe('data: {"badges":{"a":1,"b":3},"sections":{"a":{"n":1}}}\n\n');
  } finally {
    await reconnected.cancel();
  }
});
