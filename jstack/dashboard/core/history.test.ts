import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lazy } from "react";
import { afterAll, expect, test } from "vitest";
import { defineModule } from "./contract";
import { createHistory } from "./history";
import { createSampler } from "./sampler";

const base = fileURLToPath(new URL("../../../.scratch/test/G2/", import.meta.url));
fs.mkdirSync(base, { recursive: true });
const fresh = () => fs.mkdtempSync(path.join(base, "history-"));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1);

test("a key keeps at most one point per 15 minutes, and an unchanged value only once an hour", () => {
  const dir = fresh();
  const h = createHistory(dir);
  for (const [m, v] of [[0, 1], [5, 2], [15, 2], [30, 2], [45, 2], [75, 2], [80, 3], [90, 3]] as const) h.record({ "a.n": v }, T0 + m * MIN);
  // A new store reads what reached the disk.
  expect(createHistory(dir).read(["a.n"], 1, T0 + 2 * 60 * MIN)["a.n"]).toEqual([
    { t: T0, v: 1 },
    { t: T0 + 15 * MIN, v: 2 },
    { t: T0 + 75 * MIN, v: 2 },
    { t: T0 + 90 * MIN, v: 3 },
  ]);
});

test("points older than 90 days are dropped from the file", () => {
  const dir = fresh();
  const h = createHistory(dir);
  h.record({ "a.n": 1 }, T0);
  h.record({ "a.n": 2 }, T0 + 50 * DAY);
  h.record({ "a.n": 3 }, T0 + 92 * DAY);
  expect(fs.readFileSync(path.join(dir, "a.n.jsonl"), "utf8").trim().split("\n")).toHaveLength(2);
  expect(createHistory(dir).read(["a.n"], 1000, T0 + 92 * DAY)["a.n"]!.map((p) => p.v)).toEqual([2, 3]);
});

test("a crash mid-write loses only the partial last line, and later writes still read back", () => {
  const dir = fresh();
  createHistory(dir).record({ "a.n": 1 }, T0);
  createHistory(dir).record({ "a.n": 2 }, T0 + 20 * MIN);
  fs.appendFileSync(path.join(dir, "a.n.jsonl"), '{"t":17');
  const after = createHistory(dir);
  expect(after.read(["a.n"], 1, T0 + 30 * MIN)["a.n"]!.map((p) => p.v)).toEqual([1, 2]);
  after.record({ "a.n": 3 }, T0 + 40 * MIN);
  expect(createHistory(dir).read(["a.n"], 1, T0 + 40 * MIN)["a.n"]!.map((p) => p.v)).toEqual([1, 2, 3]);
});

test("a history source gets its days of the series, and the sampler records the module's numbers under its id", () => {
  const dir = fresh();
  const h = createHistory(dir);
  const now = T0 + 10 * DAY;
  h.record({ "jobs.open": 7 }, now - 2 * DAY);
  h.record({ "jobs.open": 5 }, now - 12 * 60 * MIN);
  const jobs = defineModule({
    id: "jobs",
    title: "jobs",
    icon: () => null,
    summary: "jobs",
    sources: { past: { kind: "history", keys: ["jobs.open"], days: 1 } },
    tick: 1000,
    derive: (s) => ({ past: s.past["jobs.open"] ?? [] }),
    record: () => ({ open: 4 }),
    text: () => [],
    View: lazy(async () => ({ default: () => null })),
  });
  const sampler = createSampler([jobs], () => null, () => now, h);
  let section = "";
  sampler.start({ change: (c) => (section = c.sections.jobs ?? section), fail: (e) => { throw e; } });
  sampler.stop();
  expect(JSON.parse(section)).toEqual({ past: [{ t: now - 12 * 60 * MIN, v: 5 }] }); // one day: the 2-day-old point is out
  expect(createHistory(dir).read(["jobs.open"], 3, now)["jobs.open"]!.map((p) => p.v)).toEqual([7, 5, 4]);
});
