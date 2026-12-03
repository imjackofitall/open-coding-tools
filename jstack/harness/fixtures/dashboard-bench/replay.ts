import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerOf as coldAnswerOf, score as coldScore } from "../../../dashboard/scripts/cold-read.ts";
import { answerOf, scoreReplies } from "../../../dashboard/scripts/first-look.ts";
import { requirePinnedBun } from "../../../dashboard/scripts/runtime.mjs";
import readers from "./readers.json" with { type: "json" };

requirePinnedBun();

const capture = new URL("./observations.json", import.meta.url);
const expected = readFileSync(new URL("./expected.json", import.meta.url), "utf8");
const measure = fileURLToPath(new URL("../../../dashboard/baseline/measure.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "dashboard-replay-"));
try {
  const replay = (file: string) => spawnSync(process.execPath, ["--no-env-file", "--no-install", measure, "--replay", file], {
    cwd: dir, env: { PATH: "", HOME: dir, TMPDIR: dir, NODE_ENV: "test" }, encoding: "utf8", timeout: 5_000,
  });
  const valid = replay(fileURLToPath(capture));
  assert.equal(valid.status, 0, String(valid.error ?? valid.stderr));
  assert.equal(valid.stderr, "");
  assert.equal(valid.stdout, expected);
  console.log("baseline: captured report matches byte for byte");

  const input = JSON.parse(readFileSync(capture, "utf8"));
  const bad = join(dir, "bad.json");
  const failures = [
    ["missing capture", null, /ENOENT/],
    ["missing page", { ...input, page: undefined }, /missing or invalid page observation/],
    ["malformed page", { ...input, page: { ...input.page, html: "Service unavailable" } }, /missing or invalid page observation/],
    ["missing frame", { ...input, stream: { ...input.stream, cold: undefined } }, /missing or invalid stream frame/],
    ["truncated frame", { ...input, stream: { ...input.stream, cold: { ...input.stream.cold, text: input.stream.cold.text.slice(0, -1) } } }, /missing stream frame data/],
    ["malformed frame JSON", { ...input, stream: { ...input.stream, cold: { ...input.stream.cold, text: "data: {bad}\n\n" } } }, /invalid stream frame JSON/],
    ["missing frame badges", { ...input, stream: { ...input.stream, cold: { ...input.stream.cold, text: 'data: {"sections":{}}\n\n' } } }, /invalid stream frame data/],
    ["missing service", { ...input, service: undefined }, /missing or invalid service observation/],
    ["malformed service reply", { ...input, service: { ...input.service, cpuEnd: "not a ps reply" } }, /missing or invalid service CPU time/],
  ] as const;
  for (const [name, data, diagnostic] of failures) {
    if (data !== null) writeFileSync(bad, JSON.stringify(data));
    const result = replay(data === null ? join(dir, "missing.json") : bad);
    assert.equal(result.status, 1, `${name}: ${result.error ?? result.stderr}`);
    assert.equal(result.stdout, "", name);
    assert.match(result.stderr, diagnostic, name);
    console.log(`baseline: refused ${name}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const first = readers.firstLook;
const answers = first.readers.map(answerOf);
const scored = scoreReplies(first.truth, answers, first.marker);
assert.deepEqual(scored.map((s) => s.questions.map((q) => q.ok)), first.expected);
console.log(`first-look seeded replies: ${scored.map((s) => s.total).join(", ")}/3 (valid, malformed, wrong action, missing)`);
for (const { case: name, reply } of first.badMarkers) {
  assert.throws(() => scoreReplies(first.truth, answers, reply), /the marker did not give 2 valid marks/, name);
  console.log(`first-look: refused ${name}`);
}

const truth = coldAnswerOf(JSON.stringify(readers.coldRead.truth));
assert.ok(truth);
for (const { case: name, reply, total } of readers.coldRead.cases) {
  const result = coldScore(coldAnswerOf(reply), truth);
  assert.equal(result.total, total, name);
  console.log(`cold-read seeded ${name}: ${result.total}/4`);
}
