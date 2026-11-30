// Tests for measure.ts. Run from the repo root: node --test jstack/executive-chef/
// The end-to-end test writes only under .scratch/test/ms1-measure/.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Records, type Row, measure, parseFaults, parseLog, sharedPaths } from "./measure.ts";

const SCRIPT = fileURLToPath(new URL("measure.ts", import.meta.url));
const SCRATCH = fileURLToPath(new URL("../../.scratch/test/ms1-measure/", import.meta.url));

const at = (hhmm: string) => Date.parse(`2026-01-01T${hhmm}:00Z`);
const row = (hhmm: string, phase: string, decision: string, rest: Partial<Row> = {}): Row => ({
  ts: `2026-01-01T${hhmm}:00+00:00`,
  phase,
  decision,
  why: "",
  evidence: "",
  result: "done",
  ...rest,
});

// Wave 0 until 10:05, wave 1 until 10:30, then wave 2.
const records: Records = {
  rows: [
    row("10:00", "lane", "V4 proofs on clean main", { result: "ISSUES" }),
    row("10:01", "review", "a rule for the dirty checkout", { evidence: "F1" }),
    row("10:05", "open", "AA1 cook opened", { why: "wave 1 of the order" }),
    row("10:06", "open", "BB1 cook opened", { why: "wave 1 of the order" }),
    row("10:12", "lane", "AA1 gates (abc1234)", { result: "PASS" }),
    row("10:15", "lane", "AA1 review", { result: "ISSUES" }),
    row("10:19", "lane", "BB1 early look", { result: "ISSUES" }),
    row("10:24", "lane", "BB1 done", { result: "PASS" }),
    row("10:25", "lane", "Goal 1 not met", { result: "ISSUES" }),
    row("10:30", "open", "DD1 cook opened", { why: "wave 2 of the order" }),
    row("10:31", "integrate", "track fixtures (def5678)", { evidence: "F2; also 2222222" }),
    row("10:33", "lane", "DD1 on clean main 9876543", { result: "PASS" }),
    row("10:45", "open", "lane cook L-CC1"),
    row("10:50", "reclaim", "CC1's restart"),
  ],
  events: [
    { key: "AA1", result: "pass", at: at("10:10") },
    { key: "BB1", result: "pass", at: at("10:20") },
    { key: "CC1", result: "stuck", at: at("10:40") },
    { key: "EE1", result: "pass", at: at("11:00") },
  ],
  faults: [
    { id: "F1", source: "chef", cause: "verified-in-dirty-checkout" },
    { id: "F2", source: "lane", cause: "verified-in-dirty-checkout" },
    { id: "F3", source: "chef", cause: "no-line-check" },
  ],
  commits: [
    { sha: "abc1234aaaa", at: at("10:11"), subject: "AA1's plate", files: ["jstack/a.ts"] },
    { sha: "def5678bbbb", at: at("10:31"), subject: "fixtures", files: ["jstack/b.ts", "plans/p.md"] },
    { sha: "9876543cccc", at: at("10:33"), subject: "lane base", files: ["prep/x.js"] },
    { sha: "1111111dddd", at: at("10:34"), subject: "plans only", files: ["plans/p.md", "work/t.tsv", ".scratch/s.md"] },
    { sha: "2222222eeee", at: at("09:00"), subject: "before the trail", files: ["jstack/c.ts"] },
  ],
};

const report = measure(records);
const wave = (n: number) => report.waves.find((w) => w.wave === n)!.metrics;

test("waves start at the first open row naming them; rows before wave 1 are wave 0", () => {
  assert.deepEqual(
    report.waves.map((w) => [w.wave, w.label, w.from]),
    [
      [0, "before wave 1", null],
      [1, "wave 1", "2026-01-01T10:05:00+00:00"],
      [2, "wave 2", "2026-01-01T10:30:00+00:00"],
    ],
  );
});

test("a passed plate escapes when a lane row after its event says ISSUES; earlier or unnamed rows don't count", () => {
  assert.deepEqual(wave(1).lane_escapes, { escapes: 1, plates: 2, escaped: ["AA1"], no_event: [], unnamed: 1 });
  assert.deepEqual(wave(0).lane_escapes, { escapes: 0, plates: 0, escaped: [], no_event: ["V4"], unnamed: 0 });
  assert.deepEqual(report.metrics.lane_escapes, { escapes: 1, plates: 3, escaped: ["AA1"], no_event: ["V4"], unnamed: 1 });
  assert.match(report.explain.lane_escapes.cannot_see.join("\n"), /V4: ISSUES or FAIL lane rows with no pass event/);
});

test("wake minutes run to the first row naming the slice; L-CC1 does not name CC1", () => {
  assert.deepEqual(wave(1).wake_minutes, { median: 3, max: 4, answered: 2, unanswered: [] });
  assert.deepEqual(wave(2).wake_minutes, { median: 10, max: 10, answered: 1, unanswered: ["EE1"] });
  assert.deepEqual(report.metrics.wake_minutes, { median: 4, max: 10, answered: 3, unanswered: ["EE1"] });
});

test("only commits named by the coordinator's own rows count; lane bases and unnamed ones are unattributed", () => {
  assert.deepEqual(report.metrics.coordinator_commits, { count: 1, shas: ["def5678"], cook: 1, unattributed: 1 });
  assert.deepEqual(wave(1).coordinator_commits, { count: 0, shas: [], cook: 1, unattributed: 0 });
  assert.equal(report.counts.commits, 3, "plans/work/.scratch-only and pre-trail commits are out of scope");
  assert.match(report.explain.coordinator_commits.cannot_see.join("\n"), /1 of 3 such commits .* can't be told apart/);
});

test("faults count by cause and source overall; a wave holds those the trail first names in it", () => {
  assert.deepEqual(report.metrics.dirty_checkout_faults, { count: 2, ids: ["F1", "F2"] });
  assert.deepEqual(report.metrics.chef_corrections, { count: 2, ids: ["F1", "F3"] });
  assert.deepEqual(report.metrics.faults_by_cause, { "verified-in-dirty-checkout": 2, "no-line-check": 1 });
  assert.deepEqual(report.metrics.faults_by_source, { chef: 2, lane: 1 });
  assert.deepEqual([wave(0).dirty_checkout_faults.ids, wave(1).dirty_checkout_faults.ids, wave(2).dirty_checkout_faults.ids], [["F1"], [], ["F2"]]);
  assert.match(report.explain.faults.cannot_see.join("\n"), /F3: named by no trail row/);
});

test("parsers read kitchen.config's shared paths, the fault log and git log, and refuse what they can't", () => {
  assert.deepEqual(sharedPaths('# k\n[team]\ncook = "x"\n[paths.shared]\ntrail = "work/trail" # rows\nfaults = "work/faults.tsv"\n[budgets]\n'), {
    trail: "work/trail",
    faults: "work/faults.tsv",
  });
  assert.throws(() => sharedPaths("[paths.shared]\ntrail = 3\n"), /line 2/);
  assert.deepEqual(parseFaults("id\tdate\tsource\tcause\nF1\td\tchef\tc\n", "f"), [{ id: "F1", source: "chef", cause: "c" }]);
  assert.throws(() => parseFaults("id\tdate\n", "work/faults.tsv"), /work\/faults.tsv: the header has no source column/);
  assert.deepEqual(parseLog("\x1eaaa\t2026-01-01T10:00:00+10:00\tsubj\n\nplans/a.md\njstack/b.ts\n"), [
    { sha: "aaa", at: Date.parse("2026-01-01T00:00:00Z"), subject: "subj", files: ["plans/a.md", "jstack/b.ts"] },
  ]);
});

test("the CLI measures a kitchen from its files, events and git", () => {
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  fs.mkdirSync(path.join(SCRATCH, "jstack"), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
      cwd: SCRATCH,
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T10:10:00Z", GIT_COMMITTER_DATE: "2026-01-01T10:10:00Z" },
    }).trim();
  git("init", "-q");
  fs.writeFileSync(path.join(SCRATCH, "jstack/x.ts"), "1\n");
  git("add", "jstack/x.ts");
  git("commit", "-qm", "the coordinator's fix");
  const sha = git("rev-parse", "--short=7", "HEAD");

  fs.writeFileSync(path.join(SCRATCH, "kitchen.config"), '[paths.shared]\ntrail = "work/trail"\nfaults = "work/faults.tsv"\n');
  fs.mkdirSync(path.join(SCRATCH, "work/trail"), { recursive: true });
  const tsv = [
    ["ts", "phase", "decision", "why", "evidence", "result"],
    ["2026-01-01T10:00:00+00:00", "open", "AA1 cook opened", "wave 1 of the order", "", "waiting"],
    ["2026-01-01T10:20:00+00:00", "integrate", `fix (${sha})`, "", "", "done"],
    ["2026-01-01T10:30:00+00:00", "lane", "AA1 review", "", "F1", "ISSUES"],
  ];
  fs.writeFileSync(path.join(SCRATCH, "work/trail/order.tsv"), tsv.map((r) => `${r.join("\t")}\n`).join(""));
  fs.writeFileSync(path.join(SCRATCH, "work/faults.tsv"), "id\tdate\tsource\tcause\nF1\t2026-01-01\tchef\tverified-in-dirty-checkout\n");
  const events = path.join(SCRATCH, ".scratch/orchestration/events");
  fs.mkdirSync(events, { recursive: true });
  fs.writeFileSync(path.join(events, "AA1.json"), '{"key":"AA1","result":"pass"}');
  fs.utimesSync(path.join(events, "AA1.json"), new Date("2026-01-01T10:15:00Z"), new Date("2026-01-01T10:15:00Z"));

  const out = JSON.parse(execFileSync(process.execPath, [SCRIPT, "--json"], { cwd: SCRATCH, encoding: "utf8" }));
  assert.equal(out.source, "work/trail/order.tsv");
  assert.deepEqual(out.metrics.lane_escapes, { escapes: 1, plates: 1, escaped: ["AA1"], no_event: [], unnamed: 0 });
  assert.deepEqual(out.metrics.wake_minutes, { median: 15, max: 15, answered: 1, unanswered: [] });
  assert.deepEqual(out.metrics.coordinator_commits, { count: 1, shas: [sha], cook: 0, unattributed: 0 });
  assert.deepEqual([out.metrics.dirty_checkout_faults.count, out.metrics.chef_corrections.count], [1, 1]);

  const text = execFileSync(process.execPath, [SCRIPT], { cwd: SCRATCH, encoding: "utf8" });
  assert.match(text, /^overall .* 1 of 1 .* 15 \/ 15 \(1\)/m);
  assert.match(text, /can't see: /);

  const lost = spawnSync(process.execPath, [SCRIPT], { cwd: path.join(SCRATCH, "jstack"), encoding: "utf8" });
  assert.equal(lost.status, 1);
  assert.match(lost.stderr, /no kitchen.config in .*: run from the kitchen's root/);
});
