// What would make the line check mislead the chef: a cook called quiet that has committed, a retired cook missed,
// spend read from the wrong folder or counted wrong, one cook's spend shown as two cooks' sum, a cook near its cap
// missed, or a to-do list's progress off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { passed, untasted } from "./kitchen.ts";
import { cookSpend, flags, maxCost, progress, type Row, sessionBucket, sessionCost, sessionStart, stationSpend, table } from "./line-check.ts";

const row = (r: Partial<Row>): Omit<Row, "flags"> => ({
  slice: "KX1",
  holder: "KX1",
  cook: null,
  ahead: 0,
  uncommitted: 0,
  lastCommit: null,
  todos: null,
  spend: null,
  finished: false,
  ...r,
});

test("a cook alive over 30 minutes is quiet only if it has committed nothing since it started", () => {
  const cook = { pid: 1, since: "2026-12-01T01:00:00.000Z", minutes: 45, spend: null, cap: null };
  assert.deepEqual(flags(row({ cook, lastCommit: { at: "2026-12-01T00:30:00.000Z", minutes: 75 } })), ["quiet: cook alive 45m, no commit"]);
  assert.deepEqual(flags(row({ cook, lastCommit: { at: "2026-12-01T01:20:00.000Z", minutes: 25 } })), []);
  assert.deepEqual(flags(row({ cook: { ...cook, minutes: 20 } })), []);
});

test("a station with no cook and no finish event retired without a plate", () => {
  assert.deepEqual(flags(row({})), ["retired without a plate"]);
  assert.deepEqual(flags(row({ finished: true })), []);
  const out = table([{ ...row({}), flags: ["retired without a plate"] }, { ...row({ slice: "B2", finished: true }), flags: [] }]);
  assert.match(out.split("\n")[0], /^1 of 2 stations need you$/);
});

test("TASTE-1 a landing no taster passed is untasted until a PASS names its commit", () => {
  const landing = (slice: string, at: string, to: string, head: string) => ({ slice, at, from: "0".repeat(40), to, head });
  const landed = [
    landing("B2", "2026-12-01T03:00:00Z", "b".repeat(40), "b".repeat(40)),
    landing("A1", "2026-12-01T01:00:00Z", "a".repeat(40), "c".repeat(40)),
    landing("D4", "2026-12-01T02:00:00Z", "d".repeat(40), "e".repeat(40)),
  ];
  // Only a PASS counts: an ISSUES verdict, or a line that is not a verdict, names nothing.
  const ok = passed(["ISSUES bbbbbbb", "PASS ccccccc", "the plate looks fine", "BLOCKED ddddddd"]);
  assert.deepEqual(ok, ["ccccccc"]);
  // A1 is tasted by its cook's head; the rest wait, oldest first.
  assert.deepEqual(untasted(landed, ok).map((l) => l.slice), ["D4", "B2"]);
  assert.deepEqual(untasted(landed, [...ok, "ddddddddd", "bbbbbbb"]).map((l) => l.slice), []);
  const waiting = untasted(landed, ok).map((l, i) => ({ ...l, minutes: [180, 60][i] }));
  const out = table([{ ...row({ finished: true }), flags: [] }], waiting);
  assert.match(out.split("\n")[0], /^1 stations; 2 landings untasted, the oldest 3h ago$/);
  assert.match(out, /untasted landings, oldest first[^\n]*\n {2}D4 {2}landed 3h ago {2}main dddddddddddd, the cook's head eeeeeeeeeeee\n {2}B2 /);
  assert.match(table([{ ...row({ finished: true }), flags: [] }]).split("\n")[0], /^1 stations, nothing needs you$/);
});

test("spend is read from omp's folder for the station, and counts replies and side calls", () => {
  assert.equal(sessionBucket("/Users/b", "/Users/b/src/open-coding-tools/.stations/KX1"), "-src-open-coding-tools-.stations-KX1");
  assert.equal(sessionBucket("/Users/b", "/srv/k/.stations/A1"), "--srv-k-.stations-A1--");
  assert.equal(sessionStart("2026-12-01T02-28-44-435Z_01a22f6e.jsonl"), Date.parse("2026-12-01T02:28:44.435Z"));
  const lines = [
    JSON.stringify({ type: "session", cwd: "/x" }),
    JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 0.5 } } } }),
    JSON.stringify({ type: "model_usage", usage: { cost: { total: 0.25 } } }),
    JSON.stringify({ type: "message", message: { role: "user", content: 'a "cost" in a prompt' } }),
    '{"type":"message","message":{"usage":{"cost":{"total":9', // still being written
  ];
  assert.equal(sessionCost(lines.join("\n")), 0.75);
});

// F32: the card-sheet cook hit its $30 cap unseen while the spend column showed $54, two cooks' sessions summed.
test("a live cook's spend is its own session's, not the station's sum across cooks", () => {
  const sessions = [
    { name: "2026-12-01T01-00-00-000Z_first.jsonl", cost: 24 }, // the cook that went before
    { name: "2026-12-01T02-00-03-120Z_second.jsonl", cost: 30 }, // the live cook's, begun just after its process
  ];
  const made = Date.parse("2026-12-01T00:59:00Z");
  const start = Date.parse("2026-12-01T02:00:02Z"); // ps lstart, whole seconds
  assert.equal(stationSpend(sessions, made), 54);
  assert.equal(cookSpend(sessions, start), 30);
  assert.equal(cookSpend(sessions, Date.parse("2026-12-01T03:00:00Z")), null);
});

test("a cook's cap is the --max-cost on its command line", () => {
  assert.equal(maxCost("omp --auto-approve --config .omp/cook.yml --max-cost 30 @/k/.scratch/orchestration/sent/CS1.md"), 30);
  assert.equal(maxCost("omp --max-cost=2.5 @/k/sent/A.md"), 2.5);
  assert.equal(maxCost("omp --auto-approve @/k/sent/A.md"), null);
});

test("a live cook at 80 per cent of its cap is flagged, at 79 it is not, and the table shows spend against cap", () => {
  const cook = (spend: number | null, cap: number | null) => ({ pid: 1, since: "2026-12-01T01:00:00.000Z", minutes: 5, spend, cap });
  assert.deepEqual(flags(row({ cook: cook(8, 10) })), ["near cap: $8.00 of $10"]);
  assert.deepEqual(flags(row({ cook: cook(2.4, 3) })), ["near cap: $2.40 of $3"]);
  assert.deepEqual(flags(row({ cook: cook(7.9, 10) })), []);
  assert.deepEqual(flags(row({ cook: cook(9, null) })), []);
  assert.deepEqual(flags(row({ cook: cook(null, 10) })), []);
  const out = table([{ ...row({ cook: cook(8.1, 10), spend: 54 }), flags: [] }, { ...row({ slice: "B2", spend: 54, finished: true }), flags: [] }]);
  assert.match(out, /\$8\.10 of \$10/);
  assert.doesNotMatch(out, /\$54\.00 of/);
  assert.match(out, /B2 .*\$54\.00 all cooks/);
});

test("to-do progress counts completed of the tasks not abandoned", () => {
  const list = { phases: [{ tasks: [{ status: "completed" }, { status: "in_progress" }] }, { tasks: [{ status: "abandoned" }, { status: "completed" }] }] };
  assert.deepEqual(progress(list), { done: 2, total: 3 });
});
