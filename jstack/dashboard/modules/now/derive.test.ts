// The first screen's four answers from records the tests write, plus the sample kitchen's lane verdict and trail
// read through the module's own commands, and its events command on a real folder.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { readShared } from "../../core/config";
import type { Card } from "../../core/cards";
import type { Ran } from "../../core/contract";
import { type TodoList } from "../agents";
import { read } from "../trail";
import { cooksOf, needsOf, now, parseEvents, parseVerdicts, platesOf } from "./index";

const ran = (stdout: string, code = 0, stderr = ""): Extract<Ran, { done: true }> => ({ done: true, code, stdout, stderr, at: 1 });
const run = (argv: readonly string[], cwd: string) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd, encoding: "utf8" });
  return ran(r.stdout, r.status ?? 1, r.stderr);
};
const card = (id: string, status: Card["status"], open = 0): Card => ({
  id,
  title: `${id} title`,
  area: "a",
  status,
  owner: "chef",
  agent: null,
  size: null,
  created: "2026-11-01",
  updated: "2026-11-01",
  acceptance: [],
  suggestions: Array.from({ length: open }, (_, i) => ({ id: `s${i}`, by: "cook", at: "2026-11-01", text: "maybe", state: "open" as const })),
  log: [],
  body: "",
  file: `.plans/a/cards/${id}.md`,
});
const HEADER = "ts\tphase\tdecision\twhy\tevidence\tresult";
const trailOut = (rows: string[]) => [`t/o.tsv\0${HEADER}`, ...rows.map((r) => `t/o.tsv\0${r}`), ""].join("\n");
const shared = { ok: true as const, file: "kitchen.config", value: { trail: "t", faults: "f.tsv", todos: "td" } };
const module = (measure: string[] | null = ["node", "m.ts", "--json"]) => now({ shared, cards: ".plans", events: "ev", lanes: "ln", measure }).module;

/** Every source the module reads, each empty and read; a test overrides the ones it is about. */
const all = (s: Record<string, unknown>) =>
  ({ trail: ran(""), log: { ok: true, file: "f.tsv", value: "id\tdate\tsource\tcause\tstation\tfault\tchange\n" }, cards: ran(""), todos: ran(""), events: ran(""), lanes: ran(""), measure: ran("{}"), now: 0, ...s }) as never;

test("NOW-1 lists cards to mark Done or Ready and open suggestions, with their count, and nothing else", () => {
  const cards = [card("A-1", "ready"), card("A-2", "shaping"), card("A-3", "doing", 2), card("A-4", "review"), card("A-5", "done"), card("A-6", "idea")];
  expect(needsOf(cards)).toEqual([
    { id: "A-4", title: "A-4 title", ask: "mark Done", file: ".plans/a/cards/A-4.md" },
    { id: "A-3", title: "A-3 title", ask: "2 suggestions to answer", file: ".plans/a/cards/A-3.md" },
    { id: "A-2", title: "A-2 title", ask: "mark Ready", file: ".plans/a/cards/A-2.md" },
  ]);
  const m = module();
  const gone = m.derive(all({ cards: ran("", 1, "find: .plans: No such file or directory") }));
  expect(gone.needs).toEqual({ ok: false, pending: false, file: ".plans/", why: "find: .plans: No such file or directory" });
  expect(m.badge?.(gone)).toBe("missing");
});

test("NOW-2 a cook is done by its pass event, stuck when quiet over 10 minutes, else working", () => {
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
  const lists = [list("TR2", 30), list("DB1", 1), list("MS2", 30), list("coordinator", 30), list("PT1", 30), list("XX1", 0, { at: null, tasks: [], problem: "To-do list unreadable: not JSON" })];
  // MS2 passed; PT1's list is old but its event file changed 2 minutes ago, and it has not passed.
  const events = [{ key: "MS2", at: at - 25 * 60_000, result: "pass" }, { key: "PT1", at: at - 2 * 60_000, result: "running" }, { key: "AB1", at, result: "pass" }];
  expect(cooksOf(lists, events, at).map((c) => [c.name, c.state, c.since === null ? null : (at - c.since) / 60_000, c.doing, `${c.done} of ${c.total}`])).toEqual([
    ["TR2", "stuck", 30, "build it", "1 of 2"],
    ["XX1", "failed", null, null, "0 of 0"],
    ["DB1", "working", 1, "build it", "1 of 2"],
    ["PT1", "working", 2, "build it", "1 of 2"],
    ["coordinator", "idle", 30, "build it", "1 of 2"],
    ["MS2", "done", 25, "build it", "1 of 2"],
  ]);

  // The events command, on a real folder: each file's name, modified time and result; no folder is no events.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "now-events-"));
  fs.mkdirSync(path.join(root, "ev"));
  fs.writeFileSync(path.join(root, "ev/MS2.json"), JSON.stringify({ key: "MS2", result: "pass" }));
  fs.writeFileSync(path.join(root, "ev/odd.json"), "not json");
  fs.utimesSync(path.join(root, "ev/MS2.json"), at / 1000, at / 1000);
  const argv = now({ shared, cards: ".plans", events: "ev", lanes: "ln", measure: null }).commands["now-events"]!.argv;
  const out = run(argv, root);
  expect(parseEvents(out.stdout)).toEqual([{ key: "MS2", at, result: "pass" }, { key: "odd", at: expect.any(Number), result: null }]);
  fs.rmSync(path.join(root, "ev"), { recursive: true });
  const none = run(argv, root);
  expect(none.code).not.toBe(0);
  const s = module().derive(all({ events: none, now: at }));
  expect(s.cooks).toEqual({ ok: true, value: [] });
  fs.rmSync(root, { recursive: true });
});

test("NOW-3 one plate per slice: its verdict file, else its newest lane row, trouble first", () => {
  const t = read("t", ran(trailOut([
    "2026-11-01T10:00:00+00:00\tlane\tTR1 the modules: gates lane on clean main\tcheck\tchecks/TR1.sh exit 0\tPASS",
    "2026-11-01T11:00:00+00:00\tlane\tTR1 the modules: review\tlane cook\tverdict.md\tISSUES",
    "2026-11-01T12:00:00+00:00\tlane\tV4: flaky gate test\tfix the source\tgate.test.ts:40\tISSUES",
    "2026-11-01T13:00:00+00:00\tlane\tV4 flaky test fixed at the source (bc3e530)\twriter found\tclean origin/main: 10 of 10\tPASS",
    "2026-11-01T14:00:00+00:00\tlane\tD2 docs truth\town check\tchecks/D2.sh on clean origin/main 5586b0c: exit 0\tPASS",
    "2026-11-01T15:00:00+00:00\tlane\tGoal 1 not met: the board step\ta fresh clone fails\tteam.test.js 0/4\tISSUES",
    "2026-11-01T16:00:00+00:00\topen\tPT1 cook opened\twave 1\tterm-1\twaiting",
  ])));
  if (!t.ok) throw new Error(t.why);
  const files = parseVerdicts("ln/TR1/verdict.md\0ISSUES c539697\nln/MS1/verdict.md\0BLOCKED\n");
  expect(files.problems).toEqual([]);
  expect(platesOf(t, files.plates).map((p) => [p.slice, p.verdict, p.commit])).toEqual([
    ["TR1", "ISSUES", "c539697"],
    ["MS1", "BLOCKED", null],
    ["D2", "PASS", "5586b0c"],
    ["V4", "PASS", "bc3e530"],
  ]);
  expect(parseVerdicts("ln/X1/verdict.md\0looks fine to me\n").problems).toEqual([{ file: "ln/X1/verdict.md", why: "line 1 is not PASS, ISSUES or BLOCKED and a commit" }]);

  // The sample kitchen, through the module's own commands: S2's verdict file names 3f2a1c9; S3's row is BLOCKED.
  const root = path.join(import.meta.dirname, "../../fixtures/kitchen");
  const { module: m, commands } = now({ shared: readShared(root), cards: ".plans", events: "work/events", lanes: "work/lanes", measure: null });
  const s = m.derive(all({ trail: run(commands.trail!.argv, root), lanes: run(commands["now-lanes"]!.argv, root) }));
  if (!s.plates.ok) throw new Error(s.plates.why);
  expect(s.plates.value.map((p) => [p.slice, p.verdict, p.commit, p.from])).toEqual([
    ["S3", "BLOCKED", null, "work/trail/second-order.tsv:3"],
    ["S2", "PASS", "3f2a1c9", "work/lanes/S2/verdict.md"],
    ["S1", "PASS", null, "work/trail/sample-order.tsv:3"],
  ]);
});

test("NOW-4 counts today's decisions and changed faults, and hypotheses before and after", () => {
  // Local times, so "today" is the machine's own day wherever the test runs.
  const at = new Date(2026, 10, 3, 12).getTime();
  const iso = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
  const trail = ran(trailOut([`${iso(3, 9)}\tlane\tS1 lane\tw\te\tPASS`, `${iso(3, 1)}\tplan\tplan it\tw\te\tdone`, `${iso(2, 23)}\tplan\tyesterday\tw\te\tdone`]));
  const log = ["id\tdate\tsource\tcause\tstation\tfault\tchange", "F1\t2026-11-03\tchef\tslow\tS1\tit stalled\tcache it", "F2\t2026-11-03\tlane\tslow\tS2\tagain\t", "F3\t2026-11-02\tlane\tslow\tS3\tbefore\tcache it", ""].join("\n");
  const wave = (label: string, escapes: number, median: number | null) => ({
    label,
    metrics: { lane_escapes: { escapes, plates: 6 }, wake_minutes: { median }, coordinator_commits: { count: 0 }, dirty_checkout_faults: { count: 4 }, chef_corrections: { count: 8 } },
  });
  const sources = (measure: Ran) => all({ trail, log: { ok: true, file: "f.tsv", value: log }, measure, now: at });

  const s = module().derive(sources(ran(JSON.stringify({ waves: [wave("before wave 1", 0, 0.5), wave("wave 1", 2, null)] }))));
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
  expect(module().derive(sources(ran(JSON.stringify({ waves: [wave("wave 1", 2, 1)] })))).hypotheses).toMatchObject({ ok: true, value: { measured: false } });
  expect(module().derive(sources(ran("", 1, "measure: no trail")))).toMatchObject({ hypotheses: { ok: false, file: "node m.ts --json", why: "exited 1: measure: no trail" } });
  expect(module(null).derive(sources(ran("")))).toMatchObject({ hypotheses: { ok: false, file: "dash.config.ts", why: "names no measure command for this kitchen" } });
  const blind = module().derive(all({ trail: ran("", 1, "find: t: Permission denied"), log: { ok: false, file: "f.tsv", why: "missing" }, measure: { done: false }, now: at }));
  expect([blind.decisions, blind.faults, blind.hypotheses]).toEqual([
    { ok: false, pending: false, file: "t/", why: "find: t: Permission denied" },
    { ok: false, pending: false, file: "f.tsv", why: "missing" },
    { ok: false, pending: true, file: "node m.ts --json", why: "Measuring…" },
  ]);
});
