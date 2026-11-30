// A restart with no page open still records history: the server's boot alone starts the recorder, and
// it keeps writing every key at least hourly, changed or not.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test, vi } from "vitest";
import type { Point } from "./core/history";

const base = fileURLToPath(new URL("../../.scratch/test/H2/", import.meta.url));
const root = path.join(base, "kitchen");
afterAll(() => {
  vi.useRealTimers();
  fs.rmSync(base, { recursive: true, force: true });
});

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 1);

test("booting the server records every module's numbers hourly with no reader", async () => {
  fs.rmSync(base, { recursive: true, force: true });
  const fixture = fileURLToPath(new URL("fixtures/kitchen/", import.meta.url));
  fs.cpSync(fixture, root, { recursive: true, filter: (from) => !from.includes(`${path.sep}.scratch`) });
  // The sample kitchen's config: its orders are files, so they record without waiting on a command.
  vi.stubEnv("NEXT_PUBLIC_DASH_SAMPLE", "1");
  vi.stubEnv("DASH_ROOT", root);
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.useFakeTimers({ now: T0, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });

  const { register } = await import("./instrumentation");
  await register();
  vi.advanceTimersByTime(3 * 60 * MIN);

  const dir = path.join(root, ".scratch/dash/history");
  const series = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Point));
  expect(series.length).toBeGreaterThan(0);
  for (const points of series) {
    expect(points[0]!.t).toBe(T0); // recorded at boot, before any page opened
    expect(points.at(-1)!.t).toBeGreaterThanOrEqual(T0 + 3 * 60 * MIN - MIN);
    for (let i = 1; i < points.length; i++) expect(points[i]!.t - points[i - 1]!.t).toBeLessThanOrEqual(61 * MIN);
  }
});
