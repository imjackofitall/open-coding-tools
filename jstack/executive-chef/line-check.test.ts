// What would make the line check mislead the chef: a cook called quiet that has committed, a retired cook missed,
// spend read from the wrong folder or counted wrong, or a to-do list's progress off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { flags, progress, type Row, sessionBucket, sessionCost, sessionStart, table } from "./line-check.ts";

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
  const cook = { pid: 1, since: "2026-12-01T01:00:00.000Z", minutes: 45 };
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

test("to-do progress counts completed of the tasks not abandoned", () => {
  const list = { phases: [{ tasks: [{ status: "completed" }, { status: "in_progress" }] }, { tasks: [{ status: "abandoned" }, { status: "completed" }] }] };
  assert.deepEqual(progress(list), { done: 2, total: 3 });
});
