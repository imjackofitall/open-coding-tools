// The Health tab from measure.ts's JSON and the executive chef's to-do list, as the sampler hands them over: every
// number drawn with its direction wave over wave, a wave too young to compare drawn without one, the verdict naming
// what needs the chef, and the executive chef's open to-dos beside them.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { Ran } from "../../core/contract";
import { health } from "./index";
import HealthView from "./view";

const at = Date.parse("2026-12-05T12:00:00Z");
const write = async () => ({ ok: true }) as never;
const { module } = health({ kitchen: "open-coding-tools", measure: ["node", "measure.ts", "--json"], todos: "work/todos" });
const ran = (json: unknown): Ran => ({ done: true, code: 0, stdout: JSON.stringify(json), stderr: "", at });
// As `find work/todos -name '*.json' -print -exec cat` prints them: each file's path, then the file.
const lists = (files: Record<string, unknown>): Ran => ({ done: true, code: 0, stdout: Object.entries(files).map(([name, f]) => `work/todos/${name}.json\n${JSON.stringify(f)}\n`).join(""), stderr: "", at });
const noLists = lists({});
const hypothesis = (id: string, verdict: string, numbers: (number | null)[]) => ({
  id,
  claim: `claim ${id}`,
  verdict,
  why: `why ${id}`,
  by_wave: numbers.map((number, i) => ({ wave: i + 1, number, text: String(number) })),
});
// Two waves, the newest two days old. `rework` and `start_to_finish` are numbers this module has never been told of.
const envelope = (from2 = "2026-12-03T12:00:00Z") => ({
  waves: [
    {
      wave: 1,
      label: "wave 1",
      from: "2026-12-01T12:00:00Z",
      metrics: {
        start_to_finish: { median_minutes: 90, relaunches: 2 },
        lane_escapes: { escapes: 5, plates: 13, escaped: ["A1"] },
        wake_minutes: { median: 0.6, max: 7.2 },
        chef_corrections: { count: 4, ids: [] },
        rework: { count: 1 },
        faults_by_cause: { slow: 2, guessed: 1 },
      },
    },
    {
      wave: 2,
      label: "wave 2",
      from: from2,
      metrics: {
        start_to_finish: { median_minutes: 60, relaunches: 0 },
        lane_escapes: { escapes: 5, plates: 9, escaped: [] },
        wake_minutes: { median: null, max: null },
        chef_corrections: { count: 2, ids: [] },
        rework: { count: 3 },
        faults_by_cause: { slow: 4 },
      },
    },
  ],
  hypotheses: [hypothesis("H1", "refuted", [5, 5]), hypothesis("H6", "holds", [4, 2])],
  broken: [],
});
const page = (json: unknown, todos = noLists) => renderToStaticMarkup(<HealthView section={module.derive({ measure: ran(json), todos, now: at })} write={write} />);
const trends = (html: string) => [...html.matchAll(/data-metric="([^"]+)" data-trend="([^"]*)"/g)].map((m) => [m[1], m[2]]);

test("HEALTH-1 every number measure reports is drawn with its direction wave over wave, start to finish first", () => {
  expect(trends(page(envelope()))).toEqual([
    ["start_to_finish", "better"],
    ["lane_escapes", "same"],
    ["wake_minutes", ""],
    ["chef_corrections", "better"],
    ["rework", "worse"],
    ["faults_by_cause", "worse"],
    ["H1", "same"],
    ["H6", "better"],
  ]);
});

test("HEALTH-2 a wave under a day old is drawn without a direction, and the page says when it can compare", () => {
  const html = page(envelope("2026-12-05T06:00:00Z"));
  expect([trends(html).filter(([, t]) => t !== ""), html.includes("wave 2 is under a day old, so no arrows for 18 hours")]).toEqual([[], true]);
});

test("HEALTH-3 the verdict leads and says what needs the chef: refuted hypotheses and numbers that got worse", () => {
  const s = module.derive({ measure: ran(envelope()), todos: noLists, now: at });
  expect(s.ok && [s.verdict, s.needs]).toEqual([
    "open-coding-tools needs you: 3 things below.",
    ["H1 refuted: why H1", "Rework got worse: 1 in wave 1, 3 in wave 2", "Faults by cause got worse: 3 in wave 1, 4 in wave 2"],
  ]);
});

test("HEALTH-3 a kitchen with nothing refuted or worse says nothing needs the chef", () => {
  const calm = { waves: [{ wave: 1, label: "wave 1", from: "2026-12-01T12:00:00Z", metrics: { rework: { count: 0 } } }], hypotheses: [hypothesis("H1", "holds", [0])], broken: [] };
  expect(page(calm)).toContain("open-coding-tools is working: nothing needs you.");
});

test("HEALTH-4 the tab lists the executive chef's open to-dos, in progress first, each with its phase", () => {
  const task = (content: string, status: string) => ({ content, status });
  const coordinator = { name: "coordinator", phases: [{ name: "Wave 1", tasks: [task("Read the trail", "completed"), task("Brief the cooks", "pending")] }, { name: "Wave 2", tasks: [task("Land KT-54", "in_progress"), task("Old idea", "abandoned")] }] };
  const cook = { name: "KT54r", phases: [{ name: "Build", tasks: [task("Write the view", "in_progress")] }] };
  const html = page(envelope(), lists({ KT54r: cook, coordinator }));
  expect([...html.matchAll(/<li class="(\w+)"><b>\w+<\/b> ([^<]+) <span class="health-phase">([^<]+)<\/span>/g)].map((m) => m.slice(1))).toEqual([
    ["in_progress", "Land KT-54", "Wave 2"],
    ["pending", "Brief the cooks", "Wave 1"],
  ]);
});

test("a measure command that fails shows as Missing, naming the command and why, and the to-dos still show", () => {
  const s = module.derive({ measure: { done: true, code: 2, stdout: "", stderr: "measure.ts: error: no trail\n", at }, todos: noLists, now: at });
  expect(s).toEqual({ ok: false, pending: false, file: "node measure.ts --json", why: "exited 2: measure.ts: error: no trail", doing: { file: "work/todos/coordinator.json", tasks: [], why: "The executive chef has no to-do list yet." } });
});
