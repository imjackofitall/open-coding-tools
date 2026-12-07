// Tests for the decision trail. Run from the repo root: bun test jstack/trail/
// They write only under .scratch/test/j5-trail/.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const SCRIPT = fileURLToPath(new URL("trail.ts", import.meta.url));
const SCRATCH = fileURLToPath(new URL("../../.scratch/test/j5-trail/", import.meta.url));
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
