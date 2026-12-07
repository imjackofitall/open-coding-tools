// Health reads measure.ts's waves and the executive chef's open to-dos. It changes nothing.
//
// Requirement: HEALTH-1 Every number measure.ts reports is drawn with its direction wave over wave
// The Health tab SHALL draw each metric in measure.ts's waves, a metric no code here names included, with its value
// in the newest wave, its value in the wave before, and whether it got better, worse or stayed the same; fewer is
// better. Start to finish SHALL lead with median hours, spend and relaunches or reworks. Landings are context,
// not a grade. Each hypothesis SHALL be drawn with its trend.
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
// The tab SHALL open with one line saying whether the kitchen is working, then list the specific asks before
// the metrics: each refuted hypothesis, each metric that got worse and each record measure.ts could not count.
// Scenario: WHEN H1 is refuted and rework rose THEN the verdict says 2 things need the chef and the actions follow it.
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
export type Metric = { key: string; label: string; now: string; before: string | null; trend: Trend; noTrend: string; detail: string };
export type Measured =
  | {
      ok: true;
      verdict: string;
      /** How the newest wave compares with the one before, in words. */
      compare: string;
      prev: string | null;
      finish: Metric[];
      landings: string | null;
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
const words = (key: string) => key.replace(/[_-]/g, " ");
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const dollars = (n: number) => `$${n.toFixed(2)}`;

type MetricCopy = {
  label: string;
  field: string;
  format?: (n: number) => string;
  detail?: (v: Record<string, unknown>) => string;
  rangeReason?: string;
};
const COPY: Record<string, MetricCopy | undefined> = {
  lane_escapes: {
    label: "Independent checks",
    field: "escapes",
    format: (n) => `${plural(n, "check", "checks")} failed after the cook’s pass`,
    detail: (v) => typeof v.plates === "number" ? `${plural(v.plates, "task was", "tasks were")} checked independently.` : "",
  },
  wake_minutes: {
    label: "Median coordinator response time",
    field: "median",
    format: (n) => `${n} min`,
    detail: (v) => typeof v.max === "number" && typeof v.answered === "number"
      ? `Slowest: ${v.max} min across ${plural(v.answered, "response", "responses")}.` : "",
  },
  coordinator_commits: {
    label: "Coordinator commits",
    field: "count",
    rangeReason: "No comparison: some commits can’t be attributed.",
  },
  dirty_checkout_faults: { label: "Shared checkout faults", field: "count" },
  chef_attention_faults: { label: "Faults that needed your attention", field: "count" },
  chef_corrections: { label: "Your corrections", field: "count" },
  autonomy: { label: "Times you had to act per landed card", field: "per_landing" },
  cost: {
    label: "Average spend per landed card",
    field: "per_landing",
    format: dollars,
    detail: (v) => typeof v.spend === "number" && typeof v.priced === "number" && v.priced > 0
      ? `${dollars(v.spend)} across ${plural(v.priced, "card", "cards")} with recorded spend.` : "",
  },
  rework: { label: "Rework", field: "share", format: (n) => `${n}% of landed cards needed rework` },
  useless_tests: { label: "Useless tests removed or rewritten", field: "count" },
};
const FINISH = [
  ["efficiency", { label: "Ready to landed", field: "hours", format: (n) => `${n} h` }],
  ["efficiency_spend", { label: "Median spend", field: "spend", format: dollars }],
  ["efficiency_redo", { label: "Relaunches or reworks", field: "redo" }],
] satisfies [string, MetricCopy][];
const ACTION: Record<string, string | undefined> = {
  H1: "Review checks that failed after the cook’s pass.",
  H2: "Review approval prompts the kitchen sent you.",
  H3: "Review what’s delaying the coordinator’s response.",
  H4: "Review work the coordinator could delegate.",
  H5: "Review faults from shared checkouts.",
  H6: "Review why the kitchen still needs your corrections.",
};

type Value = { n: number | null; text: string; field: string | null; detail: string; range?: boolean };

function valueOf(key: string, v: unknown, copy?: MetricCopy): Value {
  if (typeof v === "number") return { n: v, text: String(v), field: null, detail: "" };
  if (!v || typeof v !== "object") return { n: null, text: "Not measured", field: null, detail: "" };
  const nums = Object.entries(v).filter((e): e is [string, number | null] => typeof e[1] === "number" || e[1] === null);
  if (key.includes("_by_")) {
    const n = nums.reduce((t, [, x]) => t + (x ?? 0), 0);
    return { n, text: String(n), field: null, detail: nums.map(([k, x]) => `${words(k)}: ${x ?? "not measured"}`).join(", ") };
  }
  const [field, n] = copy ? nums.find(([k]) => k === copy.field) ?? [copy.field, null] : nums.find(([k]) => k === "count") ?? nums[0] ?? [null, null];
  const o = v as Record<string, unknown>;
  const range = n === null && typeof o.at_least === "number" && typeof o.at_most === "number";
  const detail = copy ? copy.detail?.(o) ?? "" : nums
    .filter(([k]) => k !== field && !(range && (k === "at_least" || k === "at_most")))
    .map(([k, x]) => `${words(k)}: ${x ?? "not measured"}`).join(", ");
  const text = n !== null ? copy?.format?.(n) ?? String(n) : range ? `${o.at_least} to ${o.at_most}` : "Not measured";
  return { n, text, field, detail, range };
}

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

  function comparison(before: number | null, now: number | null, reason?: string): Pick<Metric, "trend" | "noTrend"> {
    if (!prev) return { trend: null, noTrend: "Only one wave so far." };
    if (reason) return { trend: null, noTrend: reason };
    if (fresh) return { trend: null, noTrend: "Wave too new to compare." };
    if (now === null || before === null) return { trend: null, noTrend: `No comparable value in ${now === null ? last.label : prev.label}.` };
    return { trend: now < before ? "better" : now > before ? "worse" : "same", noTrend: "" };
  }

  function metric(key: string, source = key, copy = COPY[key]): Metric {
    const now = valueOf(source, last.metrics[source], copy);
    const before = prev && source in prev.metrics ? valueOf(source, prev.metrics[source], copy) : null;
    const name = words(key);
    const field = now.field ?? before?.field;
    const label = copy?.label ?? (name[0]!.toUpperCase() + name.slice(1) + (field && field !== "count" && !key.includes(field) ? `, ${words(field)}` : ""));
    const reason = now.range || before?.range ? copy?.rangeReason ?? "No comparison: a wave only has an estimated range." : undefined;
    return {
      key, label, now: now.text, before: before?.text ?? null, detail: now.detail,
      ...comparison(before && before.field === now.field ? before.n : null, now.n, reason),
    };
  }

  const keys = new Set<string>();
  for (const w of waves) for (const key of Object.keys(w.metrics)) keys.add(key);
  const finish = keys.delete("efficiency") ? FINISH.map(([key, copy]) => metric(key, "efficiency", copy)) : [];
  const efficiency = last.metrics.efficiency;
  const landed = efficiency && typeof efficiency === "object" && "landed" in efficiency ? efficiency.landed : null;
  const landings = typeof landed === "number" ? `${plural(landed, "card", "cards")} landed in ${last.label}. Values are medians per card.` : null;
  const metrics = Array.from(keys, (key) => metric(key));
  const hypotheses = (json.hypotheses ?? []).map((h) => {
    const b = h.by_wave.at(-2)?.number ?? null;
    const n = h.by_wave.at(-1)?.number ?? null;
    const unit = h.id === "H3" ? " min" : "";
    return {
      key: h.id, label: h.id === "H6" ? "The kitchen needs fewer corrections from you" : h.claim, verdict: h.verdict,
      now: n === null ? "Not measured" : `${n}${unit}`,
      before: b === null ? null : `${b}${unit}`,
      detail: h.why, ...comparison(b, n),
    };
  });
  const needs = hypotheses.filter((h) => h.verdict === "refuted").map((h) => ACTION[h.key] ?? `Review: ${h.label}`);
  const counts = { better: 0, worse: 0, same: 0 };
  for (const group of [finish, metrics, hypotheses]) {
    for (const m of group) {
      if (m.trend) counts[m.trend]++;
      if (m.trend === "worse" && group !== hypotheses) needs.push(`Review ${m.label.toLowerCase()}: ${m.before} → ${m.now}.`);
    }
  }
  for (const b of json.broken ?? []) needs.push(`Check the record that wasn’t counted: ${b}`);
  return {
    ok: true,
    verdict: needs.length ? `${kitchen}: ${plural(needs.length, "item", "items")} ${needs.length === 1 ? "needs" : "need"} the executive chef.` : `${kitchen} is working: nothing needs the executive chef.`,
    compare: !prev
      ? `Only ${last.label} so far, so nothing to compare yet.`
      : fresh
        ? `${last.label} is under a day old, so no arrows for ${plural(Math.ceil(young / 3_600_000), "hour", "hours")}.`
        : `${prev.label} to ${last.label}: ${counts.better} better, ${counts.worse} worse, ${counts.same} the same.`,
    prev: prev?.label ?? null,
    finish,
    landings,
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
        ? { label: s.verdict, value: s.needs.length, tone: s.needs.length ? "warn" : "ok", metric: { value: s.needs.length, unit: s.needs.length === 1 ? "item for the executive chef" : "items for the executive chef" } }
        : { label: "Health", value: s.pending ? "…" : "missing", tone: s.pending ? "run" : "bad" },
    text: (s) => [
      ...(s.ok
        ? [
            ["verdict", s.verdict, s.compare],
            ...(s.landings ? [["landings", s.landings]] : []),
            ...[...s.finish, ...s.metrics, ...s.hypotheses].map((m) => [m.label, m.now, m.before ?? "", m.trend ?? m.noTrend, m.detail]),
            ...s.needs.map((n) => ["needs executive chef", n]),
          ]
        : [[s.pending ? "reading" : "missing", s.file, s.why]]),
      ...(s.doing.why ? [["executive chef", s.doing.file, s.doing.why]] : s.doing.tasks.map((t) => ["executive chef", TODO_WORD[t.status], t.phase, t.content])),
    ],
    View: lazy(() => import("./view")),
  });
  return { module, commands };
}
