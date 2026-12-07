// The kitchen line's answers from records the tests write, plus the sample kitchen's lane verdict and trail read
// through the board's own commands, and its events command on a real folder.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { readShared } from "../../core/config";
import type { Ran } from "../../core/contract";
import { parseTodos, type TodoList } from "../agents";
import { read } from "../trail";
import { board } from "./index";
import { cooksOf, type Line, parseBriefs, parseEvents, parseVerdicts, platesOf } from "./line";

const ran = (stdout: string, code = 0, stderr = ""): Extract<Ran, { done: true }> => ({ done: true, code, stdout, stderr, at: 1 });
const run = (argv: readonly string[], cwd: string) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd, encoding: "utf8" });
  return ran(r.stdout, r.status ?? 1, r.stderr);
};
const HEADER = "ts\tphase\tdecision\twhy\tevidence\tresult";
const trailOut = (rows: string[]) => [`t/o.tsv\0${HEADER}`, ...rows.map((r) => `t/o.tsv\0${r}`), ""].join("\n");
const shared = { ok: true as const, file: "kitchen.config", value: { trail: "t", faults: "f.tsv", todos: "td" } };
const wired = (measure: string[] | null = ["node", "m.ts", "--json"]) => board({ dir: ".plans", chef: "Ben", line: { shared, events: "ev", lanes: "ln", briefs: "br", measure } });
/** The line the board derives from these sources. */
const lineOf = (s: Record<string, unknown>, measure?: string[] | null): Line => wired(measure).module.derive(all(s)).line!;

/** Every source the board reads, each empty and read; a test overrides the ones it is about. Outside Git: no binding. */
const all = (s: Record<string, unknown>) =>
  ({ trail: ran(""), log: { ok: true, file: "f.tsv", value: "id\tdate\tsource\tcause\tstation\tfault\tchange\n" }, cards: ran(""), binding: ran("", 128, ""), todos: ran(""), events: ran(""), lanes: ran(""), briefs: ran(""), measure: ran("{}"), verification: { ok: false, file: ".scratch/orchestration/verification/status.json", why: "missing" }, now: 0, ...s }) as never;

test("BOARD-2 a cook is done by its pass event or its list, stuck when quiet over 10 minutes, ended after an hour", () => {
  const at = Date.parse("2026-11-03T12:00:00Z");
  const list = (name: string, minsAgo: number, extra: Partial<TodoList> = {}): TodoList => ({
    name,
    at: at - minsAgo * 60_000,
    tasks: [
      { content: "build it", status: "in_progress", phase: "Build" },
      { content: "read", status: "completed", phase: "Research" },
      { content: "dropped", status: "abandoned", phase: "Research" },
    ],
    ...extra,
  });
  const finished = [{ content: "read", status: "completed" as const, phase: "Research" }, { content: "ship", status: "completed" as const, phase: "Ship" }];
  const lists = [
    list("TR2", 30),
    list("DB1", 1),
    list("MS2", 30),
    list("coordinator", 300),
    list("PT1", 30),
    list("XX1", 0, { at: null, tasks: [], problem: "To-do list unreadable: not JSON" }),
    // A session that went quiet three hours ago, its list unfinished: it ended, it is not stuck.
    list("DB0", 180),
    // Every task done, no pass event yet: done.
    list("TR3", 180, { tasks: finished }),
    // KB2's cook was stuck, then a fresh cook took over and wrote its list since: working. KB3's stuck came after.
    list("KB2", 1),
    list("KB3", 30),
    // KB4's cook was stuck two hours ago and nothing has changed since: it retired, so it ended, never stuck.
    list("KB4", 180),
  ];
  // MS2 passed; PT1's list is old but its event file changed 2 minutes ago, and it has not passed.
  const events = [
    { key: "MS2", at: at - 25 * 60_000, result: "pass" },
    { key: "PT1", at: at - 2 * 60_000, result: "running" },
    { key: "AB1", at, result: "pass" },
    { key: "KB2", at: at - 20 * 60_000, result: "stuck" },
    { key: "KB3", at: at - 5 * 60_000, result: "stuck" },
    { key: "KB4", at: at - 120 * 60_000, result: "stuck" },
  ];
  expect(cooksOf(lists, events, at).map((c) => [c.name, c.state, c.since === null ? null : (at - c.since) / 60_000, c.doing, `${c.done} of ${c.total}`])).toEqual([
    ["KB3", "stuck", 5, "build it", "1 of 2"],
    ["TR2", "stuck", 30, "build it", "1 of 2"],
    ["XX1", "failed", null, null, "0 of 0"],
    ["DB1", "working", 1, "build it", "1 of 2"],
    ["KB2", "working", 1, "build it", "1 of 2"],
    ["PT1", "working", 2, "build it", "1 of 2"],
    ["coordinator", "idle", 300, "build it", "1 of 2"],
    ["MS2", "done", 25, "build it", "1 of 2"],
    ["TR3", "done", 180, null, "2 of 2"],
    ["DB0", "ended", 180, "build it", "1 of 2"],
    ["KB4", "ended", 120, "build it", "1 of 2"],
  ]);

  // A coordinator's list written by hand from omp's own to-do tool says `items`, not `tasks`: it reads the same.
  const handWritten = JSON.stringify({ name: "coordinator", at: "2026-11-03T11:58:00Z", phases: [{ name: "Slices", items: [{ content: "Watch KB1", status: "in_progress" }, { content: "Brief", status: "completed" }] }] });
  const [coordinator] = parseTodos(`td/coordinator.json\n${handWritten}\n`, "td");
  expect(coordinator).toMatchObject({ name: "coordinator", tasks: [{ content: "Watch KB1", status: "in_progress", phase: "Slices" }, { content: "Brief", status: "completed", phase: "Slices" }] });
  expect(coordinator).not.toHaveProperty("problem");

  // The events command, on a real folder: each file's name, modified time and result; no folder is no events.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "board-events-"));
  fs.mkdirSync(path.join(root, "ev"));
  fs.writeFileSync(path.join(root, "ev/MS2.json"), JSON.stringify({ key: "MS2", result: "pass" }));
  fs.writeFileSync(path.join(root, "ev/odd.json"), "not json");
  fs.utimesSync(path.join(root, "ev/MS2.json"), at / 1000, at / 1000);
  const argv = wired(null).commands["board-events"]!.argv;
  const out = run(argv, root);
  expect(parseEvents(out.stdout)).toEqual([{ key: "MS2", at, result: "pass" }, { key: "odd", at: expect.any(Number), result: null }]);
  fs.rmSync(path.join(root, "ev"), { recursive: true });
  const none = run(argv, root);
  expect(none.code).not.toBe(0);
  expect(lineOf({ events: none, now: at }).cooks).toEqual({ ok: true, value: [] });
  fs.rmSync(root, { recursive: true });
});

test("BOARD-3 one plate per slice: its verdict file, else its newest lane row, trouble first", () => {
  const t = read("t", ran(trailOut([
    "2026-11-01T10:00:00+00:00\tlane\tTR1 the modules: gates lane on clean main\tcheck\tchecks/TR1.sh exit 0\tPASS",
    "2026-11-01T11:00:00+00:00\tlane\tTR1 the modules: review\tlane cook\tverdict.md\tISSUES",
    "2026-11-01T12:00:00+00:00\tlane\tV4: flaky gate test\tfix the source\tgate.test.ts:40\tISSUES",
    "2026-11-01T13:00:00+00:00\tlane\tV4 flaky test fixed at the source (bc3e530)\twriter found\tclean origin/main: 10 of 10\tPASS",
    "2026-11-01T14:00:00+00:00\tlane\tD2 docs truth\town check\tchecks/D2.sh on clean origin/main 5586b0c: exit 0\tPASS",
    "2026-11-01T15:00:00+00:00\tlane\tGoal 1 not met: the board step\ta fresh clone fails\tteam.test.js 0/4\tISSUES",
    "2026-11-01T16:00:00+00:00\topen\tPT1 cook opened\twave 1\tterm-1\twaiting",
    // Newer rows name their slice in its own column; one verdict file judged both.
    "2026-11-01T17:00:00+00:00\tlane\tIndependent check passed: git's gates\tsame batch\tln/batch1/verdict.md\tPASS\tGT1",
    "2026-11-01T17:00:00+00:00\tlane\tIndependent check passed: the removal steps\tsame batch\tln/batch1/verdict.md\tPASS\tDF1",
  ])));
  if (!t.ok) throw new Error(t.why);
  const files = parseVerdicts("ln/TR1/verdict.md\0ISSUES c539697\nln/MS1/verdict.md\0BLOCKED\nln/batch1/verdict.md\0PASS 20e70fb\n");
  expect(files.problems).toEqual([]);
  expect(platesOf(t, files.plates).map((p) => [p.slice, p.verdict, p.commit])).toEqual([
    ["TR1", "ISSUES", "c539697"],
    ["MS1", "BLOCKED", null],
    ["DF1", "PASS", "20e70fb"],
    ["GT1", "PASS", "20e70fb"],
    ["D2", "PASS", "5586b0c"],
    ["V4", "PASS", "bc3e530"],
  ]);
  expect(parseVerdicts("ln/X1/verdict.md\0looks fine to me\n").problems).toEqual([{ file: "ln/X1/verdict.md", why: "line 1 is not PASS, ISSUES or BLOCKED and a commit" }]);

  // The sample kitchen, through the board's own commands: S2's verdict file names 3f2a1c9; S3's row is BLOCKED.
  const plates = sampleLine().plates;
  if (!plates.ok) throw new Error(plates.why);
  expect(plates.value.map((p) => [p.slice, p.verdict, p.commit, p.from])).toEqual([
    ["S3", "BLOCKED", null, ".plans/trail/second-order.tsv:3"],
    ["S2", "PASS", "3f2a1c9", "work/lanes/S2/verdict.md"],
    ["S1", "PASS", null, ".plans/trail/sample-order.tsv:3"],
  ]);
});

/** The sample kitchen's line, read through the board's own commands. */
function sampleLine(): Line {
  const root = path.join(import.meta.dirname, "../../fixtures/kitchen");
  const { module: m, commands } = board({ dir: ".plans", chef: "Ben", line: { shared: readShared(root), events: "work/events", lanes: "work/lanes", briefs: "work/slices", measure: null } });
  const go = (name: string) => run(commands[name]!.argv, root);
  return m.derive(all({ trail: go("trail"), lanes: go("board-lanes"), briefs: go("board-briefs"), todos: go("agents-todos"), now: Date.parse("2026-11-03T12:00:00Z") })).line!;
}

test("BOARD-8 names each cook and plate by its brief's title, else its lane row's words, else its code", () => {
  expect([...parseBriefs("s/KB1.md\0# KB1: the kanban board\ns/V4.md\0# Slice V4: TLA+ models\ns/GT1.md\0# Make git's gates judge\ns/X1.md\0\n")]).toEqual([
    ["KB1", "The kanban board"],
    ["V4", "TLA+ models"],
    ["GT1", "Make git's gates judge"],
  ]);
  // A card's slice brief starts with the card's id, whatever the file is called; words with a colon and no digit stay.
  expect([...parseBriefs("s/KT1.md\0# KT-1: The kitchen display\ns/phone-push.md\0# KT-4: the chef's phone buzzes\ns/AR1.md\0# Port the art: a spec\n")]).toEqual([
    ["KT1", "The kitchen display"],
    ["phone-push", "The chef's phone buzzes"],
    ["AR1", "Port the art: a spec"],
  ]);
  // No brief: the newest lane row's words, its slice code taken off; a row naming its slice in its column as written.
  const t = read("t", ran(trailOut(["2026-11-01T10:00:00+00:00\tlane\tTR1 the modules: review\tw\te\tISSUES", "2026-11-01T11:00:00+00:00\tlane\tIndependent check passed: git's gates\tw\te\tPASS\tGT1"])));
  if (!t.ok) throw new Error(t.why);
  expect(platesOf(t, [], new Map([["GT1", "Make git's gates judge"]])).map((p) => [p.slice, p.title])).toEqual([
    ["TR1", "The modules: review"],
    ["GT1", "Make git's gates judge"],
  ]);

  // The sample kitchen's briefs, through the board's own command: line-1 has one, the coordinator none.
  const l = sampleLine();
  if (!l.cooks.ok || !l.plates.ok) throw new Error("the sample's line did not read");
  expect(l.cooks.value.map((c) => [c.name, c.title])).toEqual([
    ["coordinator", null],
    ["line-1", "Show the parsed result on the page"],
  ]);
  expect(l.plates.value.map((p) => [p.slice, p.title])).toEqual([
    ["S3", "The install step, tested on a hosted Mac"],
    ["S2", "The page that shows what the reader found"],
    ["S1", "The reader that parses the score files"],
  ]);
});

test("BOARD-4 counts today's decisions and changed faults, and hypotheses before and after", () => {
  // Local times, so "today" is the machine's own day wherever the test runs.
  const at = new Date(2026, 10, 3, 12).getTime();
  const iso = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
  const trail = ran(trailOut([`${iso(3, 9)}\tlane\tS1 lane\tw\te\tPASS`, `${iso(3, 1)}\tplan\tplan it\tw\te\tdone`, `${iso(2, 23)}\tplan\tyesterday\tw\te\tdone`]));
  const log = ["id\tdate\tsource\tcause\tstation\tfault\tchange", "F1\t2026-11-03\tchef\tslow\tS1\tit stalled\tcache it", "F2\t2026-11-03\tlane\tslow\tS2\tagain\t", "F3\t2026-11-02\tlane\tslow\tS3\tbefore\tcache it", ""].join("\n");
  const wave = (label: string, escapes: number, median: number | null) => ({
    label,
    metrics: { lane_escapes: { escapes, plates: 6 }, wake_minutes: { median }, coordinator_commits: { count: 0 }, dirty_checkout_faults: { count: 4 }, chef_corrections: { count: 8 } },
  });
  const sources = (measure: Ran) => ({ trail, log: { ok: true, file: "f.tsv", value: log }, measure, now: at });

  const s = lineOf(sources(ran(JSON.stringify({ waves: [wave("before wave 1", 0, 0.5), wave("wave 1", 2, null)] }))));
  expect([s.decisions, s.faults]).toEqual([{ ok: true, value: 2 }, { ok: true, value: { changed: 1, logged: 2 } }]);
  expect(s.hypotheses).toEqual({
    ok: true,
    value: {
      measured: true,
      from: "before wave 1",
      to: "wave 1",
      rows: [
        { label: "Lane escapes", before: "0 of 6", after: "2 of 6" },
        { label: "Wake minutes, median", before: "0.5", after: "none" },
        { label: "Coordinator commits", before: "0", after: "0" },
        { label: "Dirty-checkout faults", before: "4", after: "4" },
        { label: "Chef corrections", before: "8", after: "8" },
      ],
    },
  });
  expect(lineOf(sources(ran(JSON.stringify({ waves: [wave("wave 1", 2, 1)] })))).hypotheses).toMatchObject({ ok: true, value: { measured: false } });
  expect(lineOf(sources(ran("", 1, "measure: no trail")))).toMatchObject({ hypotheses: { ok: false, file: "node m.ts --json", why: "exited 1: measure: no trail" } });
  expect(lineOf(sources(ran("")), null)).toMatchObject({ hypotheses: { ok: false, file: "dash.config.ts", why: "names no measure command for this kitchen" } });
  const blind = lineOf({ trail: ran("", 1, "find: t: Permission denied"), log: { ok: false, file: "f.tsv", why: "missing" }, measure: { done: false }, now: at });
  expect([blind.decisions, blind.faults, blind.hypotheses]).toEqual([
    { ok: false, pending: false, file: "t/", why: "find: t: Permission denied" },
    { ok: false, pending: false, file: "f.tsv", why: "missing" },
    { ok: false, pending: true, file: "node m.ts --json", why: "Measuring…" },
  ]);
});
