// Tests for the decision trail. Run from the repo root: bun test jstack/trail/
// They write only in their own temporary folder, outside any checkout.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { bind, fence } from "../dashboard/core/cards/binding.testkit.ts";

const SCRIPT = fileURLToPath(new URL("trail.ts", import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "jstack-trail-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const SCRATCH = path.join(ROOT, "trail");
const file = path.join(SCRATCH, "order.tsv");

const args = (decision: string, kw: Record<string, string> = {}) =>
  ["append", file, "--decision", decision, ...Object.entries({ phase: "cook", why: "w", evidence: "e", result: "ok", ...kw }).flatMap(([k, v]) => [`--${k}`, v])];
const append = (decision: string, kw?: Record<string, string>) => execFileSync(SCRIPT, args(decision, kw));
const rows = (): Record<string, string>[] => JSON.parse(execFileSync(SCRIPT, ["show", file, "--json"], { encoding: "utf8" }));

beforeEach(() => {
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  fs.mkdirSync(SCRATCH, { recursive: true });
});

test("a missing file gets the header once", () => {
  append("one");
  append("two");
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  assert.equal(lines[0], "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\toperation");
  assert.equal(lines.filter((l) => l === lines[0]).length, 1);
  assert.deepEqual(rows().map((r) => r.decision), ["one", "two"]);
});

test("tab, newline and backslash round-trip", () => {
  const tricky = "a\tb\nc\r\\n d\\";
  append(tricky, { why: "line1\nline2" });
  assert.equal(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length, 2);
  const [row] = rows();
  assert.equal(row.decision, tricky);
  assert.equal(row.why, "line1\nline2");
});

test("concurrent appends lose no row", async () => {
  const n = 40;
  const run = promisify(execFile);
  await Promise.all(Array.from({ length: n }, (_, i) => run(SCRIPT, args(`d${i}`))));
  const got = rows();
  assert.deepEqual(got.map((r) => r.decision).sort(), Array.from({ length: n }, (_, i) => `d${i}`).sort());
  assert.ok(got.every((r) => Object.keys(r).length === 7));
  assert.equal(fs.readFileSync(file, "utf8").split("ts\tphase").length - 1, 1);
});

test("a row keeps its slice; a decision about no slice leaves it blank", () => {
  append("lane passed", { slice: "AA1" });
  append("order split");
  assert.deepEqual(rows().map((r) => [r.decision, r.slice]), [["lane passed", "AA1"], ["order split", ""]]);
});

test("a file with the older six-column header still reads, its older rows without a slice", () => {
  fs.writeFileSync(file, "ts\tphase\tdecision\twhy\tevidence\tresult\n2026-01-01T10:00:00+00:00\tlane\tAA1 gates\tw\te\tPASS\n");
  append("plain sentence", { slice: "AA1" });
  const [old, added] = rows();
  assert.equal(old.decision, "AA1 gates");
  assert.equal("slice" in old, false);
  assert.equal(added.slice, "AA1");
});

test("a row keeps its operation ID, in a new file and in one started under the seven-column header", () => {
  append("lane planned", { result: "planned", operation: "op-1" });
  append("no operation");
  assert.deepEqual(rows().map((r) => [r.decision, r.result, r.operation]), [["lane planned", "planned", "op-1"], ["no operation", "ok", undefined]]);
  fs.writeFileSync(file, "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\n");
  append("acted", { slice: "AA1", operation: "op-2" });
  const [row] = rows();
  assert.equal(row.slice, "AA1");
  assert.equal(row.operation, "op-2");
});

test("show refuses a file that is not a trail", () => {
  fs.writeFileSync(file, "not a trail\n");
  assert.throws(() => execFileSync(SCRIPT, ["show", file], { stdio: "pipe" }), (e: { status: number; stderr: Buffer }) => {
    assert.equal(e.status, 1);
    assert.match(e.stderr.toString(), /has no trail header/);
    return true;
  });
});

test("TRAIL-1 show names a row with no time zone by its line and exits 1", () => {
  fs.writeFileSync(file, "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\n2026-12-02T06:54:00+00:00\tlane\tAV1\tw\te\tPASS\t\n2026-12-02T07:34\tgate\tGATE-12\tw\te\tPASS\t\n");
  assert.throws(() => execFileSync(SCRIPT, ["show", file], { stdio: "pipe" }), (e: { status: number; stderr: Buffer }) => {
    assert.equal(e.status, 1);
    assert.match(e.stderr.toString(), /line 3 .*2026-12-02T07:34.* no time zone/);
    return true;
  });
});

/** A checkout of its own, bound in `state`, and its trail file. */
function boundTrail(state?: "live" | "switching" | "pending") {
  const dir = fs.mkdtempSync(path.join(SCRATCH, "bound-"));
  execFileSync("git", ["-C", dir, "init", "-q"]);
  if (state) bind(dir, state);
  return path.join(dir, ".plans/trail/order.tsv");
}
const appendTo = (trail: string) => spawnSync(SCRIPT, ["append", trail, "--phase", "cook", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "ok"], { encoding: "utf8" });

test("R-JSTK-18 a bound kitchen refuses a trail row before any write, naming trail_append", () => {
  for (const [state, says] of [["live", /^bound: .*trail_append, from jstack level 1/], ["switching", /^cutover: /]] as const) {
    const trail = boundTrail(state);
    const p = appendTo(trail);
    assert.equal(p.status, 3, p.stderr);
    assert.match(p.stderr, says);
    assert.equal(fs.existsSync(path.dirname(path.dirname(trail))), false);
  }
  for (const state of [undefined, "pending"] as const) assert.equal(appendTo(boundTrail(state)).status, 0);
});

test("R-PLANS-20 a trail row waits for the cutover's fence, then refuses", async () => {
  const trail = boundTrail();
  await fence(path.dirname(path.dirname(path.dirname(trail))), "switching");
  const p = appendTo(trail);
  assert.equal(p.status, 3, p.stderr);
  assert.match(p.stderr, /^cutover: /);
  assert.equal(fs.existsSync(trail), false);
});

/** A code checkout, bound in `state`, whose `.plans` is a repository of its own that the code repo ignores. */
function nestedTrail(state?: "live" | "switching") {
  const dir = fs.mkdtempSync(path.join(SCRATCH, "nested-"));
  execFileSync("git", ["-C", dir, "init", "-q"]);
  fs.writeFileSync(path.join(dir, ".gitignore"), ".plans/\n");
  execFileSync("git", ["init", "-q", path.join(dir, ".plans")]);
  if (state) bind(dir, state);
  return { dir, trail: path.join(dir, ".plans/trail/order.tsv") };
}

test("R-PLANS-20 a trail row in a nested .plans repository answers to the code checkout's binding and fence", async () => {
  const bound = nestedTrail("live");
  const p = appendTo(bound.trail);
  assert.equal(p.status, 3, p.stderr);
  assert.match(p.stderr, /^bound: /);
  assert.equal(fs.existsSync(bound.trail), false);

  const open = nestedTrail();
  assert.equal(appendTo(open.trail).status, 0);
  await fence(open.dir, "switching");
  const q = appendTo(open.trail);
  assert.equal(q.status, 3, q.stderr);
  assert.match(q.stderr, /^cutover: /);
  assert.equal(fs.readFileSync(open.trail, "utf8").split("\n").length, 3);
});
