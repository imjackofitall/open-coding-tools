// The generic `health` module: is the kitchen working, how fast and cheap its tasks go, and what is getting worse.
// It reads measure.ts's JSON and draws every number in its waves, by name, so a number measure.ts starts reporting
// shows here with no change to this module. One verdict line first, then start to finish per task, then each number
// with its direction from the wave before, then the hypotheses, then what needs the chef. It changes nothing.
//
// Requirement: HEALTH-1 Every number measure.ts reports is drawn with its direction wave over wave
// The Health tab SHALL draw each metric in measure.ts's waves, a metric no code here names included, with its value
// in the newest wave, its value in the wave before, and whether it got better, worse or stayed the same; fewer is
// better. A metric named start to finish SHALL come first. Each hypothesis SHALL be drawn the same way.
// Scenario: WHEN measure.ts reports rework 1 in wave 1 and 3 in wave 2 THEN Rework is drawn as worse.
// Relied on: HEALTH-1 every number measure reports is drawn with its direction wave over wave, start to finish first
//
// Requirement: HEALTH-2 A wave under a day old gives no direction
// While the newest wave is under a day old, no metric or hypothesis SHALL be drawn better or worse, and the page
// SHALL say in how many hours it can compare: a wave hours old holds too few tasks to read a trend (as MEASURE-6).
// Scenario: WHEN wave 2 opened 6 hours ago THEN no number has an arrow and the page says 18 hours.
// Relied on: HEALTH-2 a wave under a day old is drawn without a direction, and the page says when it can compare
//
// Requirement: HEALTH-3 The verdict says whether anything needs the chef
// The tab SHALL open with one line saying whether the kitchen is working, and SHALL list what needs the chef: each
// refuted hypothesis, each number that got worse and each record measure.ts could not count, or say nothing does.
// Scenario: WHEN H1 is refuted and rework rose THEN the verdict says 2 things need the chef and names them.
// Relied on: HEALTH-3 the verdict leads and says what needs the chef: refuted hypotheses and numbers that got worse
// Relied on: HEALTH-3 a kitchen with nothing refuted or worse says nothing needs the chef
//
// Requirement: HEALTH-4 The tab says what the executive chef is doing
// Beside the numbers, the tab SHALL list the open items of the executive chef's to-do list (`coordinator.json` in
// kitchen.config's todos folder): in progress first, then pending, each with its phase's name, never a done or
// dropped one. A list it cannot read SHALL say why, never show as nothing to do.
// Scenario: WHEN coordinator.json holds one done, one pending and one in-progress task THEN the tab lists the in-progress one, then the pending one.
// Relied on: HEALTH-4 the tab lists the executive chef's open to-dos, in progress first, each with its phase
import { HeartPulse } from "lucide-react";
import { lazy } from "react";
import { type CommandSpec, defineModule, type Ran } from "../../core/contract";
import { findJson, found, parseTodos, TODO_WORD, type TodoTask } from "../agents";

export type Trend = "better" | "worse" | "same" | null;
/** One number on the tab: its value in the newest wave and in the one before (null with one wave). */
export type Metric = { key: string; label: string; now: string; before: string | null; trend: Trend; detail: string };
export type Measured =
  | {
      ok: true;
      verdict: string;
      /** How the newest wave compares with the one before, in words. */
      compare: string;
      wave: string;
      prev: string | null;
      finish: Metric | null;
      metrics: Metric[];
      hypotheses: (Metric & { verdict: string })[];
      needs: string[];
    }
  | { ok: false; pending: boolean; file: string; why: string };
/** The executive chef's open to-dos, in progress first; `why` says why there are none to show. */
export type Doing = { file: string; tasks: TodoTask[]; why: string | null };
export type Health = Measured & { doing: Doing };

type Wave = { label: string; from: string; metrics: Record<string, unknown> };
type Hypothesis = { id: string; claim: string; verdict: string; why: string; by_wave: { number: number | null; text: string }[] };

const DAY = 24 * 3_600_000;
const words = (key: string) => key.replaceAll("_", " ");
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A metric's headline: a bare number, else its `count`, else the total of an `x_by_y` breakdown, else its first
 *  number. `field` names the one taken; `detail` holds its other numbers. */
function valueOf(key: string, v: unknown): { n: number | null; text: string; field: string | null; detail: string } {
  if (typeof v === "number") return { n: v, text: String(v), field: null, detail: "" };
  if (!v || typeof v !== "object") return { n: null, text: "none yet", field: null, detail: "" };
  const nums = Object.entries(v).filter((e): e is [string, number | null] => typeof e[1] === "number" || e[1] === null);
  if (key.includes("_by_")) {
    const n = nums.reduce((t, [, x]) => t + (x ?? 0), 0);
    return { n, text: String(n), field: null, detail: nums.map(([k, x]) => `${k} ${x}`).join(", ") };
  }
  const [field, n] = nums.find(([k]) => k === "count") ?? nums[0] ?? [null, null];
  const o = v as Record<string, unknown>;
  // measure.ts gives a range when it can't count exactly (whose commits are whose).
  const range = n === null && typeof o.at_least === "number" && typeof o.at_most === "number";
  const rest = nums.filter(([k]) => k !== field && !(range && (k === "at_least" || k === "at_most")));
  return { n, text: n !== null ? String(n) : range ? `${o.at_least} to ${o.at_most}` : "none yet", field, detail: rest.map(([k, x]) => `${words(k)} ${x ?? "none"}`).join(", ") };
}

/** Fewer is better: every count measure.ts reports is of time, spend, faults, escapes or the chef's attention. */
const trendOf = (before: number | null | undefined, now: number | null, fresh: boolean): Trend =>
  fresh || before == null || now === null ? null : now < before ? "better" : now > before ? "worse" : "same";

/** The tab from measure.ts's latest run. Pure: `at` is the sampler's clock. */
export function read(r: Ran, at: number, kitchen: string, file: string): Measured {
  if (!r.done) return { ok: false, pending: true, file, why: "Measuring…" };
  if (r.code !== 0) return { ok: false, pending: false, file, why: `exited ${r.code}: ${(r.stderr || r.stdout).trim().split("\n")[0]?.slice(0, 200) ?? ""}` };
  let json: { waves?: unknown; hypotheses?: Hypothesis[]; broken?: string[] } | null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  if (!json || !Array.isArray(json.waves) || !json.waves.length) return { ok: false, pending: false, file, why: "printed no waves of metrics" };
  const waves = json.waves as Wave[];
  const last = waves.at(-1)!;
  const prev = waves.at(-2) ?? null;
  const young = Date.parse(last.from) + DAY - at;
  const fresh = !!prev && young > 0;

  const all = [...new Set(waves.flatMap((w) => Object.keys(w.metrics)))].map((key): Metric => {
    const now = valueOf(key, last.metrics[key]);
    const before = prev && key in prev.metrics ? valueOf(key, prev.metrics[key]) : null;
    const name = words(key);
    const label = name[0]!.toUpperCase() + name.slice(1) + (now.field && now.field !== "count" && !key.includes(now.field) ? `, ${words(now.field)}` : "");
    return { key, label, now: now.text, before: before?.text ?? null, trend: trendOf(before?.n, now.n, fresh), detail: now.detail };
  });
  const hypotheses = (json.hypotheses ?? []).map((h) => {
    const [b, n] = [h.by_wave.at(-2), h.by_wave.at(-1)];
    return { key: h.id, label: `${h.id} ${h.claim}`, verdict: h.verdict, now: n?.text ?? "", before: b?.text ?? null, trend: trendOf(b?.number, n?.number ?? null, fresh), detail: h.why };
  });
  // shortcut: start to finish is found by its name, as measure.ts has none yet; name it here once it does.
  const finish = all.find((m) => /start.?to.?finish/i.test(m.key)) ?? null;
  const metrics = all.filter((m) => m !== finish);
  const both = [...all, ...hypotheses];
  const needs = [
    ...hypotheses.filter((h) => h.verdict === "refuted").map((h) => `${h.key} refuted: ${h.detail}`),
    ...all.filter((m) => m.trend === "worse").map((m) => `${m.label} got worse: ${m.before} in ${prev!.label}, ${m.now} in ${last.label}`),
    ...(json.broken ?? []).map((b) => `Not counted: ${b}`),
  ];
  const count = (t: Trend) => both.filter((m) => m.trend === t).length;
  return {
    ok: true,
    verdict: needs.length ? `${kitchen} needs you: ${plural(needs.length, "thing", "things")} below.` : `${kitchen} is working: nothing needs you.`,
    compare: !prev
      ? `Only ${last.label} so far, so nothing to compare yet.`
      : fresh
        ? `${last.label} is under a day old, so no arrows for ${plural(Math.ceil(young / 3_600_000), "hour", "hours")}.`
        : `${prev.label} to ${last.label}: ${count("better")} better, ${count("worse")} worse, ${count("same")} the same.`,
    wave: last.label,
    prev: prev?.label ?? null,
    finish,
    metrics,
    hypotheses,
    needs,
  };
}

/** The open items of the executive chef's to-do list, `coordinator.json` in `dir`. Pure. */
export function doingOf(r: Ran, dir: string): Doing {
  const file = `${dir}/coordinator.json`;
  const f = found(r, dir);
  if (f.pending) return { file, tasks: [], why: "Reading…" };
  if (f.missing[0]) return { file, tasks: [], why: f.missing[0].why };
  const list = parseTodos(f.stdout, dir).find((l) => l.name === "coordinator");
  if (!list) return { file, tasks: [], why: "The executive chef has no to-do list yet." };
  // parseTodos orders in progress, then pending, then done and dropped.
  return { file, tasks: list.tasks.filter((t) => t.status === "in_progress" || t.status === "pending"), why: list.problem ?? null };
}

/** `kitchen`: named in the verdict. `measure`: the command that prints measure.ts's JSON, run from the repo root.
 *  `todos`: kitchen.config's to-do folder, inside the repo. */
export function health({ kitchen, measure, todos }: { kitchen: string; measure: readonly string[]; todos: string }) {
  const file = measure.join(" ");
  // The same command, by name and argv, as the board's kitchen line: the sampler runs it once for both.
  const commands: Record<string, CommandSpec> = { "health-measure": { argv: measure, ttl: 60_000 }, "agents-todos": findJson(todos) };
  const module = defineModule({
    id: "health",
    title: "Health",
    icon: HeartPulse,
    summary: "Is the kitchen working: one verdict, start to finish per task, each measured number wave over wave, what needs the chef and what the executive chef is doing.",
    sources: { measure: { kind: "command" as const, name: "health-measure" }, todos: { kind: "command" as const, name: "agents-todos" }, now: { kind: "clock" as const } },
    tick: 5_000,
    derive: (s): Health => ({ ...read(s.measure, s.now, kitchen, file), doing: doingOf(s.todos, todos) }),
    badge: (s) => (s.ok ? s.needs.length || null : s.pending ? null : "missing"),
    tile: (s) =>
      s.ok
        ? { label: s.verdict, value: s.needs.length, tone: s.needs.length ? "warn" : "ok", metric: { value: s.needs.length, unit: s.needs.length === 1 ? "thing needs you" : "things need you" } }
        : { label: "Health", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" },
    text: (s) => [
      ...(s.ok
        ? [
            ["verdict", s.verdict, s.compare],
            ...[...(s.finish ? [s.finish] : []), ...s.metrics, ...s.hypotheses].map((m) => [m.label, m.now, m.before ?? "", m.trend ?? "", m.detail]),
            ...s.needs.map((n) => ["needs you", n]),
          ]
        : [[s.pending ? "reading" : "missing", s.file, s.why]]),
      ...(s.doing.why ? [["executive chef", s.doing.file, s.doing.why]] : s.doing.tasks.map((t) => ["executive chef", TODO_WORD[t.status], t.phase, t.content])),
    ],
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
