// Tests for measure.ts. Run from the repo root: node --test jstack/executive-chef/
// The end-to-end test writes only under .scratch/test/ms1-measure/.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { kitchenConfig, type Records, type Row, measure, parseFaults, parseLog, render } from "./measure.ts";

// The faults module is written for the display's bundler: its own imports leave off ".ts", and it draws with react
// and lucide-react, which a copy of jstack without node_modules lacks. Its CAUSES needs none of them.
registerHooks({
  resolve: (spec, ctx, next) =>
    spec === "react" || spec === "lucide-react"
      ? { url: `data:text/javascript,${encodeURIComponent("export const lazy = () => null, Bug = null;")}`, shortCircuit: true }
      : next(spec.startsWith(".") && !path.extname(spec) ? `${spec}.ts` : spec, ctx),
});
// Imported after the hook, which a static import would run before; and by URL, so tsc leaves the display's module
// to the display's own build.
const { CAUSES }: { CAUSES: Record<string, string> } = await import(new URL("../dashboard/modules/faults/index.ts", import.meta.url).href);

const SCRIPT = fileURLToPath(new URL("measure.ts", import.meta.url));
const SCRATCH = fileURLToPath(new URL("../../.scratch/test/ms1-measure/", import.meta.url));

const at = (hhmm: string) => Date.parse(`2026-01-01T${hhmm}:00Z`);
// Every wave in these records is over a day old by now, so each verdict judges its numbers.
const LATER = Date.parse("2026-01-03T00:00:00Z");
const row = (hhmm: string, phase: string, decision: string, rest: Partial<Row> = {}): Row => ({
  ts: `2026-01-01T${hhmm}:00+00:00`,
  phase,
  decision,
  why: "",
  evidence: "",
  result: "done",
  ...rest,
});

// The records a kitchen without landings leaves empty: landing ranges, cards' ready times, cooks' sessions.
const NONE = { ranges: {}, ready: {}, sessions: {} };

// Wave 1 from the first row until 10:30, then wave 2. AA1's open row saying "wave 1" starts nothing.
const records: Records = {
  ...NONE,
  rows: [
    row("10:00", "lane", "V4 proofs on clean main", { result: "ISSUES" }),
    row("10:01", "review", "a rule for the dirty checkout", { evidence: "F1" }),
    row("10:02", "lane", "HH1 gates", { result: "PASS" }),
    row("10:05", "open", "AA1 cook opened", { why: "wave 1 of the order" }),
    row("10:06", "open", "BB1 cook opened", { why: "wave 1 of the order" }),
    row("10:11", "research", "AA1's notes read"),
    row("10:12", "lane", "AA1 gates (abc1234)", { result: "PASS" }),
    row("10:15", "lane", "AA1 review", { result: "ISSUES" }),
    row("10:19", "lane", "BB1 early look", { result: "ISSUES" }),
    row("10:24", "lane", "BB1 done", { result: "PASS" }),
    row("10:24", "lane", "Goal 1 not met", { result: "ISSUES" }),
    row("10:25", "lane", "Goal 2 not met", { result: "ISSUES" }),
    row("10:30", "open", "DD1 cook opened", { why: "wave 2 of the order" }),
    row("10:31", "integrate", "track fixtures (def5678)", { evidence: "F2; also 2222222" }),
    row("10:33", "lane", "DD1 (4444444) on clean main 9876543", { result: "PASS" }),
    row("10:41", "open", "lane cook L-CC1"),
    row("10:50", "reclaim", "CC1's restart"),
  ],
  events: [
    { key: "AA1", result: "pass", at: at("10:10") },
    { key: "BB1", result: "pass", at: at("10:20") },
    { key: "L-BB1", result: "pass", at: at("10:22") },
    { key: "DD1", result: "pass", at: at("10:32") },
    { key: "CC1", result: "stuck", at: at("10:40") },
    { key: "EE1", result: "pass", at: at("11:00") },
  ],
  faults: [
    { id: "F1", source: "chef", cause: "two-on-one-thing" },
    { id: "F2", source: "lane", cause: "two-on-one-thing" },
    { id: "F3", source: "chef", cause: "no-line-check" },
  ],
  commits: [
    { sha: "abc1234aaaa", at: at("10:11"), subject: "AA1's plate", files: ["jstack/a.ts"], removed: [] },
    { sha: "3333333ffff", at: at("10:20"), subject: "config and a fault", files: ["kitchen.config", "work/faults.tsv"], removed: [] },
    { sha: "def5678bbbb", at: at("10:31"), subject: "fixtures", files: ["jstack/b.ts", "plans/p.md"], removed: [] },
    { sha: "9876543cccc", at: at("10:33"), subject: "lane base", files: ["prep/x.js"], removed: [] },
    { sha: "1111111dddd", at: at("10:34"), subject: "plans only", files: ["plans/p.md", "work/t.tsv", ".scratch/s.md"], removed: [] },
    { sha: "4444444gggg", at: at("10:35"), subject: "both sides", files: ["jstack/d.ts", "work/trail/o.tsv"], removed: [] },
    { sha: "2222222eeee", at: at("09:00"), subject: "before the trail", files: ["jstack/c.ts"], removed: [] },
  ],
  ledgers: ["work/trail", "work/faults.tsv"],
};

const report = measure(records, LATER);
const wave = (n: number) => report.waves.find((w) => w.wave === n)!.metrics;

test("wave 1 runs from the trail's first row, so the plan's baseline is its row; later waves start at open rows naming them", () => {
  assert.deepEqual(
    report.waves.map((w) => [w.wave, w.label, w.from]),
    [
      [1, "wave 1", "2026-01-01T10:00:00+00:00"],
      [2, "wave 2", "2026-01-01T10:30:00+00:00"],
    ],
  );
});

test("plates are build slices with a lane; an unnamed ISSUES row ties to the one plate laned in its second", () => {
  // BB1's ISSUES before its pass doesn't count, "Goal 1 not met" shares 10:24 with BB1's lane row, "Goal 2" ties to none.
  // L-BB1 is a lane cook, EE1 has no lane yet, V4 and HH1 have lanes but no pass event.
  assert.deepEqual(wave(1).lane_escapes, { escapes: 2, plates: 2, escaped: ["AA1", "BB1"], unlaned: [], no_event: ["V4", "HH1"], unnamed: 1 });
  assert.deepEqual(wave(2).lane_escapes, { escapes: 0, plates: 1, escaped: [], unlaned: ["EE1"], no_event: [], unnamed: 0 });
  assert.deepEqual(report.metrics.lane_escapes, { escapes: 2, plates: 3, escaped: ["AA1", "BB1"], unlaned: ["EE1"], no_event: ["V4", "HH1"], unnamed: 1 });
  const seen = report.explain.lane_escapes.cannot_see.join("\n");
  assert.match(seen, /BB1: an older ISSUES or FAIL lane row that names no slice, tied by its second/);
  assert.match(seen, /EE1: passed, but no lane row yet/);
});

test("a row with the slice column is about that slice alone, whatever its decision says; a blank one is about none", () => {
  const r = measure({ ...NONE,
    rows: [
      row("10:05", "lane", "the reader passes its gates", { slice: "GG1", result: "PASS" }),
      row("10:06", "lane", "the review found HH1's gap in the reader", { slice: "GG1", result: "ISSUES" }),
      row("10:07", "lane", "a lane for JJ1 found nothing to taste", { slice: "", result: "ISSUES" }),
      row("10:07", "lane", "KK1 gates", { result: "PASS" }),
      row("10:09", "open", "the page's lane cook opened", { slice: "L-MM1" }),
    ],
    events: [
      { key: "GG1", result: "pass", at: at("10:04") },
      { key: "MM1", result: "stuck", at: at("10:08") },
    ],
    faults: [],
    commits: [],
    ledgers: [],
  }, LATER);
  // HH1 and JJ1 are only in decisions; the blank row doesn't tie to KK1, the older row of its second.
  assert.deepEqual(r.metrics.lane_escapes, { escapes: 1, plates: 1, escaped: ["GG1"], unlaned: [], no_event: ["KK1"], unnamed: 1 });
  assert.deepEqual(r.metrics.wake_minutes, { median: 1, max: 1, answered: 2, unanswered: [] });
});

test("wake minutes run to the slice's lane row or its lane cook's open row, not to any row naming it", () => {
  // AA1 skips its 10:11 research row; L-BB1 waits for BB1's lane row; CC1's stuck event is answered by opening L-CC1.
  assert.deepEqual(wave(1).wake_minutes, { median: 2, max: 4, answered: 3, unanswered: [] });
  assert.deepEqual(wave(2).wake_minutes, { median: 1, max: 1, answered: 2, unanswered: ["EE1"] });
  assert.deepEqual(report.metrics.wake_minutes, { median: 2, max: 4, answered: 5, unanswered: ["EE1"] });
});

test("a commit is the coordinator's when it writes a ledger or only its rows name it; any unknown makes the count a range", () => {
  // 9876543 is only a lane base; 4444444 writes the trail but a lane row names it, so it is claimed by both.
  assert.deepEqual(report.metrics.coordinator_commits, { count: null, at_least: 2, at_most: 4, shas: ["3333333", "def5678"], cook: 1, unattributed: 2 });
  assert.deepEqual(wave(1).coordinator_commits, { count: 1, at_least: 1, at_most: 1, shas: ["3333333"], cook: 1, unattributed: 0 });
  assert.equal(report.counts.commits, 5, "plans/work/.scratch-only and pre-trail commits are out of scope");
  assert.match(report.explain.coordinator_commits.cannot_see.join("\n"), /9876543, 4444444: .* unknown\. The coordinator made 2 to 4 of 5\./);
  assert.match(render(report, "t.tsv"), /^overall .* 2 \+ 2 can't tell/m);
});

test("faults count by cause and source; a wave holds those the trail first names in it, an unnamed one goes with the fault logged before it", () => {
  assert.deepEqual(report.metrics.dirty_checkout_faults, { count: 2, ids: ["F1", "F2"] });
  assert.deepEqual(report.metrics.chef_corrections, { count: 2, ids: ["F1", "F3"] });
  assert.deepEqual(report.metrics.faults_by_cause, { "two-on-one-thing": 2, "no-line-check": 1 });
  assert.deepEqual(report.metrics.faults_by_source, { chef: 2, lane: 1 });
  assert.deepEqual([wave(1).dirty_checkout_faults.ids, wave(2).dirty_checkout_faults.ids], [["F1"], ["F2"]]);
  assert.deepEqual([wave(1).chef_corrections.ids, wave(2).chef_corrections.ids], [["F1"], ["F3"]]);
  assert.match(report.explain.faults.cannot_see.join("\n"), /F3 \(with F2\): named by no trail row/);
});

test("parsers read kitchen.config's shared paths, the fault log and git log, and refuse what they can't", () => {
  assert.deepEqual(kitchenConfig('# k\n[team]\ncook = "x"\n[paths.shared]\ntrail = "work/trail" # rows\nfaults = "work/faults.tsv"\n[budgets]\n').paths.shared, {
    trail: "work/trail",
    faults: "work/faults.tsv",
  });
  assert.throws(() => kitchenConfig('[paths.shared]\ntrail = "work/trail\n'), /^Error: kitchen.config line 2: a string that never ends/);
  assert.throws(() => kitchenConfig('[paths.shared]\ntrail = ["work/trail"]\n'), /^Error: kitchen.config: \[paths.shared\] trail is not a string/);
  assert.deepEqual(parseFaults("id\tdate\tsource\tcause\nF1\td\tchef\tc\n", "f"), { faults: [{ id: "F1", source: "chef", cause: "c" }], broken: [] });
  assert.throws(() => parseFaults("id\tdate\n", "work/faults.tsv"), /work\/faults.tsv: the header has no source column/);
  assert.deepEqual(parseLog("\x1eaaa\t2026-01-01T10:00:00+10:00\tsubj\n\nM\tplans/a.md\nD\tjstack/b.test.ts\nR100\tjstack/c.ts\tjstack/d.ts\n"), [
    { sha: "aaa", at: Date.parse("2026-01-01T00:00:00Z"), subject: "subj", files: ["plans/a.md", "jstack/b.test.ts", "jstack/d.ts"], removed: ["jstack/b.test.ts"] },
  ]);
});

test("MEASURE-2 H2 and H5 each count one cause on the faults module's CAUSES list", () => {
  const faults = Object.keys(CAUSES).map((cause, i) => ({ id: `F${i + 1}`, source: "lane", cause }));
  const r = measure({ ...NONE, rows: [], events: [], faults, commits: [], ledgers: [] }, LATER);
  assert.deepEqual(
    r.hypotheses.filter((h) => h.id === "H2" || h.id === "H5").map((h) => [h.id, h.number]),
    [
      ["H2", 1],
      ["H5", 1],
    ],
  );
});

// Wave 1: AA1 escapes its lane 5 minutes after its pass; F1 and F2, both the chef's, are filed. Wave 2, from 10:30:
// BB1 passes its lane 2 minutes after its pass; the coordinator commits the fault log with code; F3, the chef's, is filed.
const twoWaves: Records = {
  ...NONE,
  rows: [
    row("10:00", "open", "AA1 cook opened", { why: "wave 1" }),
    row("10:10", "lane", "AA1 gates", { result: "ISSUES" }),
    row("10:12", "review", "F1 and F2 filed"),
    row("10:30", "open", "BB1 cook opened", { why: "wave 2" }),
    row("10:40", "lane", "BB1 gates", { result: "PASS" }),
    row("10:41", "review", "F3 filed"),
  ],
  events: [
    { key: "AA1", result: "pass", at: at("10:05") },
    { key: "BB1", result: "pass", at: at("10:38") },
  ],
  faults: [
    { id: "F1", source: "chef", cause: "cost-the-chef-attention" },
    { id: "F2", source: "chef", cause: "two-on-one-thing" },
    { id: "F3", source: "chef", cause: "check-missed-it" },
  ],
  commits: [{ sha: "5555555aaaa", at: at("10:41"), subject: "F3 and its fix", files: ["jstack/a.ts", "work/faults.tsv"], removed: [] }],
  ledgers: ["work/faults.tsv"],
};

test("MEASURE-1 on a two-wave kitchen each hypothesis's by_wave is that wave's own, H6 falling from 2 to 1", () => {
  assert.deepEqual(
    measure(twoWaves, LATER).hypotheses.map((h) => [h.id, h.by_wave.map((w) => [w.wave, w.number])]),
    [
      ["H1", [[1, 1], [2, 0]]],
      ["H2", [[1, 1], [2, 0]]],
      ["H3", [[1, 5], [2, 2]]],
      ["H4", [[1, 0], [2, 1]]],
      ["H5", [[1, 1], [2, 0]]],
      ["H6", [[1, 2], [2, 1]]],
    ],
  );
});

test("MEASURE-6 a wave opened a minute ago is too soon to say, not Yes or No", () => {
  assert.equal(
    render(measure(twoWaves, at("10:31")), "t.tsv").split("\n")[2],
    "Too soon to say. Wave 2 is under a day old: chef corrections can be compared wave over wave from 2026-01-02 10:30 UTC, in 24 hours.",
  );
});

test("MEASURE-6 two full waves still give a Yes or No", () => {
  assert.equal(render(measure(twoWaves, Date.parse("2026-01-02T10:30:00Z")), "t.tsv").split("\n")[2], "Yes. Chef corrections fell wave over wave: 2, 1.");
});

// Wave 1: AA1 lands, a taster finds ISSUES in it and it lands again; BB1 lands; the chef answers a prompt and files
// F1; a commit drops tests that pinned words and another removes a test file. Wave 2, from 12:00: CC1 lands and a fix
// restores a requirement in its file; DD1, with no card and no session, lands and removes a test file.
const landings: Records = {
  rows: [
    row("10:00", "open", "AA1 cook opened", { slice: "AA1", why: "wave 1" }),
    row("10:30", "integrate", "landed", { slice: "AA1", evidence: "jstack integrate AA1: 1111111..2222222, 1 commit" }),
    row("10:40", "lane", "AA1 tasted", { slice: "AA1", result: "ISSUES" }),
    row("10:50", "integrate", "landed", { slice: "BB1", evidence: "jstack integrate BB1: 2222222..3333333, 1 commit" }),
    row("11:00", "chef", "answered a cook's approval prompt", { slice: "", evidence: "F1" }),
    row("11:10", "integrate", "landed", { slice: "AA1", evidence: "jstack integrate AA1: 3333333..4444444, 1 commit" }),
    row("12:00", "open", "CC1 cook opened", { slice: "CC1", why: "wave 2" }),
    row("12:30", "integrate", "landed", { slice: "CC1", evidence: "jstack integrate CC1: 4444444..5555555, 1 commit" }),
    row("13:00", "integrate", "landed", { slice: "DD1", evidence: "jstack integrate DD1: 6666666..7777777, 1 commit" }),
  ],
  events: [],
  faults: [{ id: "F1", source: "chef", cause: "cost-the-chef-attention" }],
  commits: [
    { sha: "2222222aaaa", at: at("10:20"), subject: "test: drop the help tests that pinned words", files: ["jstack/a.ts", "jstack/a.test.ts"], removed: [] },
    { sha: "3333333bbbb", at: at("10:45"), subject: "BB1", files: ["jstack/b.ts", "jstack/old.test.ts"], removed: ["jstack/old.test.ts"] },
    { sha: "4444444cccc", at: at("11:05"), subject: "AA1 again", files: ["jstack/a.ts"], removed: [] },
    { sha: "5555555dddd", at: at("12:20"), subject: "CC1", files: ["jstack/c.ts"], removed: [] },
    { sha: "6666666eeee", at: at("12:40"), subject: "fix(c): restores CC-1", files: ["jstack/c.ts"], removed: [] },
    { sha: "7777777ffff", at: at("12:50"), subject: "DD1", files: ["jstack/d.ts", "jstack/c.test.ts"], removed: ["jstack/c.test.ts"] },
  ],
  ledgers: [],
  ranges: {
    "1111111..2222222": { shas: ["2222222aaaa"], requirements: ["AA-1"] },
    "2222222..3333333": { shas: ["3333333bbbb"], requirements: ["BB-1"] },
    "3333333..4444444": { shas: ["4444444cccc"], requirements: ["AA-1"] },
    "4444444..5555555": { shas: ["5555555dddd"], requirements: ["CC-1", "BB-1"] },
    "6666666..7777777": { shas: ["7777777ffff"], requirements: [] },
  },
  ready: { AA1: "2026-01-01T09:00:00Z", BB1: "2026-01-01T10:20:00Z", CC1: "2026-01-01T11:30:00Z" },
  sessions: {
    AA1: [
      { name: "2026-01-01T10-00-00-000Z_a.jsonl", cost: 2 },
      { name: "2026-01-01T10-45-00-000Z_b.jsonl", cost: 1 },
    ],
    BB1: [{ name: "2026-01-01T10-35-00-000Z_c.jsonl", cost: 3 }],
    CC1: [{ name: "2026-01-01T12-05-00-000Z_d.jsonl", cost: 4 }],
  },
};
const landed = measure(landings, LATER);
// A score's number in each wave, and whether it moved the right way from wave 1 to wave 2.
const score = (id: string) => {
  const s = landed.scores.find((s) => s.id === id)!;
  return [s.by_wave.map((w) => w.number), s.moved];
};

test("MEASURE-7 efficiency is each landed card's hours from ready to landed, spend and relaunches or reworks, its median per wave", () => {
  assert.deepEqual(
    [score("efficiency"), landed.landings.map((l) => [l.wave, l.slice, l.hours, l.spend, l.redo])],
    [
      [[1.5, 1], "right way"],
      [
        [1, "AA1", 1.5, 2, 0],
        [1, "BB1", 0.5, 3, 0],
        [1, "AA1", 2.2, 1, 2],
        [2, "CC1", 1, 4, 0],
        [2, "DD1", null, null, 0],
      ],
    ],
  );
});

test("MEASURE-7 the plain report's verdict opens with start to finish, wave over wave", () => {
  assert.equal(
    render(landed, "t.tsv").split("\n")[1],
    "Start to finish moved the right way. Median hours from ready to landed per card: 1.5, 1 wave over wave. Overall 1.3 h, $2.50 and 0 relaunches or reworks per card, medians of 5 landings. From the cards' logs, the trail's landed rows and each station's omp sessions.",
  );
});

test("MEASURE-8 autonomy counts the chef's prompts, Run-me terminals and corrections per landing, per wave", () => {
  assert.deepEqual(score("autonomy"), [[0.7, 0], "right way"]);
});

test("MEASURE-9 cost is the cooks' spend per landed card, per wave", () => {
  assert.deepEqual(score("cost"), [[2, 4], "wrong way"]);
});

test("MEASURE-10 rework counts landings followed by a restoring fix, a relaunch or a taster ISSUES", () => {
  assert.deepEqual(
    [score("rework"), landed.waves.map((w) => w.metrics.rework.reworked)],
    [
      [[33, 50], "wrong way"],
      [["AA1: taster ISSUES, relaunched"], ["CC1: fix 6666666"]],
    ],
  );
});

test("MEASURE-11 useless tests counts tests removed or rewritten for pinning words", () => {
  assert.deepEqual(score("useless_tests"), [[2, 1], "right way"]);
});

test("a commit in a landing's range is a cook's; one in none that no row names, the log can't attribute", () => {
  assert.deepEqual(landed.metrics.coordinator_commits, { count: null, at_least: 0, at_most: 1, shas: [], cook: 5, unattributed: 1 });
});

test("MEASURE-3 the plain report opens with what it is, a verdict per hypothesis and whether anything needs the chef", () => {
  assert.deepEqual(render(report, "t.tsv").split("\n").slice(0, 17), [
    "Is your executive chef getting better? Your five measures and its six hypotheses, from t.tsv over 2 waves.",
    "Start to finish can't tell yet. Wave 1 has no number. Median hours from ready to landed per card: none, none wave over wave. Overall nothing landed. From the cards' logs, the trail's landed rows and each station's omp sessions.",
    "No. Chef corrections did not fall wave over wave: 1, 1.",
    "2 hold, 3 refuted, 1 can't be judged yet.",
    "Needs you: the records refute H1, H4, H6, so it's your call whether to keep or change what they test.",
    "",
    "Autonomy can't tell yet. Wave 1 has no number. Times you had to act per landing: none, none wave over wave. Overall nothing landed. From your corrections in the fault log, and the trail's chef rows: new, one per prompt you answered or Run-me terminal you ran, which the executive chef writes from now.",
    "Cost can't tell yet. Wave 1 has no number. Cooks' dollars per landed card: none, none wave over wave. Overall nothing landed. From each station's omp sessions, as the line check reads them, and the trail's landed rows.",
    "Rework can't tell yet. Wave 1 has no number. Per cent of landings reworked within their wave: none, none wave over wave. Overall nothing landed. From the trail's landed, open and lane rows, and git's fix commits and each landing's commits.",
    "Useless tests did not move. Tests removed or rewritten for pinning words: 0, 0 wave over wave. Overall none. From git's commit subjects and the test files commits removed.",
    "",
    'H1 refuted: A neutral check plus the pass stops "done but not done". 2 of 3 laned plates escaped.',
    "H2 holds: The cook overlay ends approval prompts. No fault is filed as cost-the-chef-attention.",
    "H3 holds: Events wake the coordinator faster than timers. Median 2 min (max 4, n 5).",
    "H4 refuted: Delegating lanes keeps the coordinator responsive. Its own commits: at least 2 of 5; the log can't show whose 2 more are: it and the cooks commit as one git author with no trailer.",
    "H5 can't judge yet: Stations end shared-checkout faults. 2 filed as two-on-one-thing, and the log doesn't say which were a shared checkout after ST1 landed.",
    "H6 refuted: The method makes the chef a chef, not a meat proxy. Chef corrections did not fall wave over wave: 1, 1.",
  ]);
});

const FAULTS = "id\tdate\tsource\tcause\nF1\t2026-01-01\tchef\ttwo-on-one-thing\nF2\t2026-01-01\tcoordinator\tcost-the-chef-attention\nF3\t2026-01-01\tlane\ttwo-on-one-thing\n";

// A kitchen in SCRATCH: the coordinator's fix, a trail of three rows, a fault log (none when `faults` is null),
// and AA1's pass event in elsewhere/events.
function kitchen(faults: string | null = FAULTS) {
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
  if (faults !== null) fs.writeFileSync(path.join(SCRATCH, "work/faults.tsv"), faults);
  fs.writeFileSync(path.join(SCRATCH, "jstack/y.ts"), "2\n");
  git("add", "jstack/y.ts", ...(faults === null ? [] : ["work/faults.tsv"]));
  git("commit", "-qm", "a fault and its fix");
  const logged = git("rev-parse", "--short=7", "HEAD");
  const events = path.join(SCRATCH, "elsewhere/events");
  fs.mkdirSync(events, { recursive: true });
  fs.writeFileSync(path.join(events, "AA1.json"), '{"key":"AA1","result":"pass"}');
  fs.utimesSync(path.join(events, "AA1.json"), new Date("2026-01-01T10:15:00Z"), new Date("2026-01-01T10:15:00Z"));
  return { sha, logged, events };
}

// measure.ts on the kitchen in SCRATCH, plain or with --json.
const runIn = (events: string, ...args: string[]) => execFileSync(process.execPath, [SCRIPT, ...args, "--events", events], { cwd: SCRATCH, encoding: "utf8" });

test("a configured measurement stays on its order when another order starts, unless --order overrides it", () => {
  const { events } = kitchen();
  fs.copyFileSync(path.join(SCRATCH, "work/trail/order.tsv"), path.join(SCRATCH, "work/trail/next.tsv"));
  fs.appendFileSync(path.join(SCRATCH, "kitchen.config"), '\n[display]\nmeasure_order = "order"\n');
  assert.equal(JSON.parse(runIn(events, "--json")).source, "work/trail/order.tsv");
  assert.equal(JSON.parse(runIn(events, "--json", "--order", "next")).source, "work/trail/next.tsv");
});

test("MEASURE-4 a fault row with too few columns is named by file and line, not counted", () => {
  const { events } = kitchen("id\tdate\tsource\tcause\nF1\t2026-01-01\tchef\tcheck-missed-it\nF2 no tabs\n");
  const json = JSON.parse(runIn(events, "--json"));
  assert.deepEqual(
    [json.counts.faults, json.broken, runIn(events).includes("\nNot counted: work/faults.tsv:3 has 1 column, not 4.\n")],
    [1, ["work/faults.tsv:3 has 1 column, not 4"], true],
  );
});

test("MEASURE-5 a kitchen with no fault log reports H2, H5 and H6 as 0 and says no faults are logged", () => {
  const { events } = kitchen(null);
  const json = JSON.parse(runIn(events, "--json"));
  const zeros = json.hypotheses.filter((h: { id: string }) => ["H2", "H5", "H6"].includes(h.id)).map((h: { number: number }) => h.number);
  assert.deepEqual([zeros, runIn(events).includes("\nNo faults are logged yet, so H2, H5 and H6 read 0.\n")], [[0, 0, 0], true]);
});

test("MEASURE-1 --json reports all six hypotheses, each with its number and the records it read", () => {
  const { events } = kitchen();
  const out = JSON.parse(execFileSync(process.execPath, [SCRIPT, "--json", "--events", events], { cwd: SCRATCH, encoding: "utf8" }));
  const trail = "trail 3 work/trail/order.tsv";
  const faults = "faults 3 work/faults.tsv";
  const evs = "events 1 elsewhere/events";
  assert.deepEqual(
    out.hypotheses.map((h: { id: string; number: number | null; text: string; read: { record: string; count: number; from: string }[] }) => [
      h.id,
      h.number,
      h.text,
      h.read.map((r) => `${r.record} ${r.count} ${r.from}`),
    ]),
    [
      ["H1", 1, "1 of 1 laned plates escaped", [evs, trail]],
      ["H2", 1, "1: F2", [faults, trail]],
      ["H3", 15, "median 15 min (max 15, n 1)", [evs, trail]],
      ["H4", 2, "2 of 2 commits", ["git 2 git log --no-merges --since=2026-01-01T10:00:00+00:00", trail]],
      ["H5", 2, "2: F1, F3", [faults, trail]],
      ["H6", 1, "1: F1", [faults, trail]],
    ],
  );
  for (const h of out.hypotheses) {
    assert.ok(h.claim && h.metric && h.refuted_by, `${h.id} says what it claims, measures and is refuted by`);
    assert.deepEqual(
      h.by_wave.map((w: { wave: number; number: number | null }) => [w.wave, w.number]),
      [[1, h.number]],
      h.id,
    );
  }
});

test("the CLI measures a kitchen from its files, events (relative or absolute) and git", () => {
  const { sha, logged, events } = kitchen();
  const out = JSON.parse(execFileSync(process.execPath, [SCRIPT, "--json", "--events", events], { cwd: SCRATCH, encoding: "utf8" }));
  assert.equal(out.source, "work/trail/order.tsv");
  assert.deepEqual(out.metrics.lane_escapes, { escapes: 1, plates: 1, escaped: ["AA1"], unlaned: [], no_event: [], unnamed: 0 });
  assert.deepEqual(out.metrics.wake_minutes, { median: 15, max: 15, answered: 1, unanswered: [] });
  // The second commit is named by no row; it writes the fault log, which only the coordinator writes.
  assert.deepEqual(out.metrics.coordinator_commits, { count: 2, at_least: 2, at_most: 2, shas: [logged, sha], cook: 0, unattributed: 0 });
  assert.deepEqual([out.metrics.dirty_checkout_faults.count, out.metrics.chef_corrections.count], [2, 1]);

  const text = execFileSync(process.execPath, [SCRIPT, "--events", "elsewhere/events"], { cwd: SCRATCH, encoding: "utf8" });
  assert.match(text, /^wave 1 .* 1 of 1 .* 15 \/ 15 \(1\)/m);

  // With no --events, the events are $COOK_ORCH's, the main checkout's, wherever measure runs; with no COOK_ORCH,
  // the kitchen's own .scratch/orchestration/events, which holds none here.
  const run = (env: NodeJS.ProcessEnv) => JSON.parse(execFileSync(process.execPath, [SCRIPT, "--json"], { cwd: SCRATCH, encoding: "utf8", env }));
  const { COOK_ORCH: _, ...plain } = process.env;
  assert.deepEqual([run({ ...plain, COOK_ORCH: path.join(SCRATCH, "elsewhere") }).counts.events, run(plain).counts.events], [1, 0]);

  const lost = spawnSync(process.execPath, [SCRIPT], { cwd: path.join(SCRATCH, "jstack"), encoding: "utf8" });
  assert.equal(lost.status, 1);
  assert.match(lost.stderr, /no kitchen.config in .*: run from the kitchen's root/);

  // From a station's root, a worktree without the kitchen's work/ folder, it measures the main checkout.
  const station = path.join(SCRATCH, "station");
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "worktree", "add", "-q", "--detach", station], { cwd: SCRATCH });
  assert.equal(JSON.parse(execFileSync(process.execPath, [SCRIPT, "--json", "--events", events], { cwd: station, encoding: "utf8" })).counts.rows, 3);
});
