// first-look's own rules: the truth comes from the records, whether to act is scored by code, and a check that
// could not run says so with exit 2, never the 1 of a failing page.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type * as Vitest from "vitest";
import { score, truthOf } from "./first-look.ts";

// This file is run both by the display's Vitest suite and directly by the station check.
const runner = process.versions.bun && !process.env.VITEST ? "bun:test" : "vitest";
const { expect, test }: typeof Vitest = await import(runner);

const script = fileURLToPath(new URL("./first-look.ts", import.meta.url));

test("the truth carries the page's records, and act follows its badge, not its tile's words", () => {
  const section = { ok: true, cards: [{ id: "KT-1", title: "The kitchen display", status: "idea" }] };
  const overview = { needs: [], rest: [{ id: "board", title: "Board", tile: { label: "Board: waiting on you", value: 0 }, badge: null }] };
  const t = truthOf({ id: "board", title: "Board" }, "The first screen.", null, section, overview, Date.parse("2026-12-01T02:00:00Z"));
  // The tile says "waiting on you"; the badge says nothing does, and the records go to the marker beside it.
  expect(t).toMatchObject({ headline: "Board: waiting on you: 0", act: false, action: null, at: "2026-12-01T02:00:00.000Z" });
  expect(JSON.parse(t.records)).toEqual(section);
  expect(truthOf({ id: "board", title: "Board" }, null, 3, section, overview, 0)).toMatchObject({ act: true, action: "3 on its badge: Board: waiting on you: 0" });
  // A page the display lists but has no module for: that is the thing to act on.
  expect(truthOf({ id: "gone", title: "Gone" }, null, null, undefined, overview, 0)).toMatchObject({ act: true, action: "Write the gone module or take gone out of dash.config.ts" });
  // A long trend keeps its newest points, the ones an age on the page is read from.
  const trend = Array.from({ length: 40 }, (_, n) => n);
  expect(JSON.parse(truthOf({ id: "agents", title: "Agents" }, null, null, { trend }, null, 0).records).trend.slice(-11)).toEqual(["…10 more…", ...trend.slice(-10)]);
});

test("whether to act is scored by code; the marker counts only where the yes or no is right", () => {
  const t = truthOf({ id: "board", title: "Board" }, null, null, {}, null, 0);
  const yes = { ok: true, why: "" };
  const marks = { q1: yes, q2: yes, q3: { ok: false, why: "marker" } };
  expect(score({ page: "Board", telling: "t", act: false, action: null }, marks, t).total).toBe(3);
  expect(score({ page: "Board", telling: "t", act: true, action: "x" }, marks, t).questions[2]).toEqual({ q: 3, ok: false, why: "said act; nothing waits" });
  expect(score(null, null, t).total).toBe(0);
});

test("exits 2 when it cannot run: bad arguments, or no display at the address", () => {
  const bun = process.versions.bun ? process.execPath : "bun";
  const run = (...args: string[]) => spawnSync(bun, ["--no-env-file", "--no-install", script, ...args], { encoding: "utf8", timeout: 60_000 });
  const bad = run("--runs", "0");
  expect(bad.status).toBe(2);
  expect(bad.stderr).toMatch(/^usage: /m);
  const none = run("http://127.0.0.1:9/", "--out", fileURLToPath(new URL("../.next/first-look-test", import.meta.url)));
  expect(none.status).toBe(2);
  expect(none.stderr).toMatch(/^first-look: .*net::ERR_UNSAFE_PORT at http:\/\/127\.0\.0\.1:9\//m);
}, 60_000);
