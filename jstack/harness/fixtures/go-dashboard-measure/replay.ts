import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import readers from "../dashboard-bench/readers.json" with { type: "json" };

const [go, dir] = process.argv.slice(2);
assert.ok(go && dir, "expected candidate binary and scratch directory");
const local = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const measure = local("../../../dashboard/baseline/measure.mjs");
const scorers = { "first-look": local("./bun-first-look.ts"), "cold-read": local("./bun-cold-read.ts") };
type Scorer = keyof typeof scorers;
const saved = local("../dashboard-bench/observations.json");
const expected = readFileSync(local("../dashboard-bench/expected.json"), "utf8");
const input = JSON.parse(readFileSync(saved, "utf8"));
const bun = [process.execPath, "--no-env-file", "--no-install"];
const env = { PATH: "", HOME: dir, TMPDIR: dir, LC_ALL: "C", TZ: "UTC", NODE_ENV: "test" };

function run(command: string[], status = 0) {
  const start = performance.now();
  const result = spawnSync(command[0]!, command.slice(1), { cwd: dir, env, encoding: "utf8", timeout: 5_000 });
  const wall = performance.now() - start;
  assert.ifError(result.error);
  assert.equal(result.status, status, `${command.join(" ")}: ${result.stderr}`);
  return { stdout: result.stdout, stderr: result.stderr, wall };
}

const report = (runtime: "bun" | "go", file: string, ...args: string[]) =>
  [...(runtime === "bun" ? [...bun, measure] : [go]), "--replay", file, ...args];
const scoring = (runtime: "bun" | "go", mode: Scorer, file: string) =>
  runtime === "bun" ? [...bun, scorers[mode], file] : [go, mode, file];
const save = (name: string, value: unknown) => {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(value)}\n`);
  return file;
};
const runtimes = ["bun", "go"] as const;

const captured = join(dir, "copied-capture.json");
const rendered = join(dir, "replay-report.json");
run(report("bun", saved, "--capture", captured, "--out", rendered));
assert.equal(readFileSync(rendered, "utf8"), expected);
assert.deepEqual(JSON.parse(readFileSync(captured, "utf8")), input);
const refusedCapture = join(dir, "invalid-live-capture.json");
const refusedReport = join(dir, "invalid-live-report.json");
run(report("bun", save("invalid-collection", { ...input, page: null }), "--capture", refusedCapture, "--out", refusedReport), 1);
assert.ok(!existsSync(refusedCapture) && !existsSync(refusedReport), "a refused observation writes neither output file");

function compareReports(bunText: string, goText: string) {
  const b = JSON.parse(bunText);
  const g = JSON.parse(goText);
  const bz = [b.page.gzipBytes, b.stream.warm.gzipBytes];
  const gz = [g.page.gzipBytes, g.stream.warm.gzipBytes];
  for (const n of [...bz, ...gz]) assert.ok(Number.isSafeInteger(n) && n > 0, `invalid gzip size: ${n}`);
  [b.page.gzipBytes, b.stream.warm.gzipBytes] = gz;
  assert.equal(`${JSON.stringify(b, null, 2)}\n`, goText, "report differs beyond the two native gzip sizes");
  return { bun: bz, go: gz };
}

const reference = run(report("bun", saved));
const candidate = run(report("go", saved));
assert.equal(reference.stderr + candidate.stderr, "");
assert.equal(reference.stdout, expected);
const gzip = compareReports(reference.stdout, candidate.stdout);
assert.deepEqual(gzip.bun, [5372, 2742]);
assert.deepEqual(gzip.go, [5429, 2799]);
console.log(`baseline: saved report matches except native gzip sizes (page, warm frame): ${JSON.stringify(gzip)}`);
for (const runtime of runtimes) {
  const file = join(dir, `${runtime} report.json`);
  const written = run(report(runtime, saved, "--out", file, "--timings"));
  assert.equal(written.stdout, "");
  assert.equal(readFileSync(file, "utf8"), runtime === "bun" ? reference.stdout : candidate.stdout);
  reportTime(written.stderr);
}
console.log("baseline: --out and --timings agree with stdout replay");

const cold = (text: string) => ({ ...input, stream: { ...input.stream, cold: { ...input.stream.cold, text } } });
const failures = [
  ["missing capture", null, "ENOENT"],
  ["missing page", { ...input, page: undefined }, "missing or invalid page observation"],
  ["malformed page", { ...input, page: { ...input.page, html: "Service unavailable" } }, "missing or invalid page observation"],
  ["missing frame", { ...input, stream: { ...input.stream, cold: undefined } }, "missing or invalid stream frame"],
  ["truncated frame", cold(input.stream.cold.text.slice(0, -1)), "missing stream frame data"],
  ["malformed frame JSON", cold("data: {bad}\n\n"), "invalid stream frame JSON"],
  ["missing frame badges", cold('data: {"sections":{}}\n\n'), "invalid stream frame data"],
  ["patch in place of full frame", cold('event: patch\ndata: {}\n\n'), "missing stream frame data"],
  ["missing service", { ...input, service: undefined }, "missing or invalid service observation"],
  ["malformed service reply", { ...input, service: { ...input.service, cpuEnd: "not a ps reply" } }, "missing or invalid service CPU time"],
  ["backwards CPU time", { ...input, service: { ...input.service, cpuEnd: "00:00" } }, "service CPU time went backwards"],
  ["null tab section", { ...input, tabs: { board: [null] } }, "missing or invalid tab sections"],
] as const;
for (const [name, data, diagnostic] of failures) {
  const file = data === null ? join(dir, "missing.json") : save("bad", data);
  const out = join(dir, "not-created.json");
  for (const runtime of runtimes) {
    const result = run(report(runtime, file, "--out", out), 1);
    assert.equal(result.stdout, "", name);
    assert.ok(result.stderr.startsWith("measure: ") && result.stderr.includes(diagnostic), `${name}: ${result.stderr}`);
    assert.ok(!existsSync(out), name);
  }
  console.log(`baseline: both refused ${name}`);
}

const mixed = save("mixed", {
  ...input, warmS: 0, cpuS: 2, startup: { listeningMs: 0, nextReadyMs: null },
  page: { ...input.page, pageMs: [90, 2.25, 7.61, 1] },
  stream: { ...input.stream, frames: 0, warm: [
    ...input.stream.warm, { ms: 7.61, text: 'data: {"earlier":"only"}\n\n' },
    { ms: 1, text: 'event: message\ndata: {"badges":{},"sections":{}}\n\n' },
    { ms: 32, text: 'data: { "z": "é", "a": "ø", "long": {"num": 1.0, "marks": "\\u2028\\u0000", "more": [true, false, null]} }\n\n' },
  ] },
  service: { idleStart: "1-23:59:58", idleEnd: "2-00:00:00", cpuStart: "2-00:00:00", cpuEnd: "2-00:00:01", wall: 1.5, ticks: 0 },
  tabs: { withMissing: ["not-present", "a", "long"], all: ["*"], noSections: [] },
  gitStatus: { before: "", after: " M tracked\n" },
});
const bMix = run(report("bun", mixed), 1);
const gMix = run(report("go", mixed), 1);
assert.equal(bMix.stderr + gMix.stderr, "");
compareReports(bMix.stdout, gMix.stdout);
const mix = JSON.parse(gMix.stdout);
assert.equal(mix.page.medianMs, 2.3);
assert.equal(mix.stream.warm.medianMs, 7.6);
assert.deepEqual(Object.keys(mix.stream.sectionBytes), ["long", "z", "a"]);
assert.equal(mix.samplerCpu.msPerTick, null);
assert.equal(mix.gitStatus.unchanged, false);
console.log("baseline: flat and envelope frames, UTF-8 sizes, lower medians, PS days and dirty git status match");

function compareScores(mode: Scorer, file: string) {
  const b = run(scoring("bun", mode, file));
  const g = run(scoring("go", mode, file));
  assert.equal(b.stderr + g.stderr, "");
  const parsed = JSON.parse(g.stdout);
  assert.deepEqual(parsed, JSON.parse(b.stdout));
  return parsed;
}
const first = readers.firstLook;
const look = save("first-look", first);
const scored = compareScores("first-look", look);
assert.deepEqual(scored.runs.map((r: { questions: { ok: boolean }[] }) => r.questions.map((q) => q.ok)), first.expected);
console.log("first-look: valid, malformed, wrong action and missing replies match (3, 0, 1, 0/3)");
for (const { case: name, reply } of first.badMarkers) {
  const file = save("bad-marker", { ...first, marker: reply });
  for (const runtime of runtimes) {
    const result = run(scoring(runtime, "first-look", file), 2);
    assert.equal(result.stdout, "", name);
    assert.equal(result.stderr, "first-look: the marker did not give 2 valid marks\n", name);
  }
  console.log(`first-look: both refused ${name}`);
}
const noAction = save("no-action", {
  truth: { act: false, action: null },
  readers: [first.readers[2], "no JSON"],
  marker: JSON.stringify({ marks: [{ q1: { ok: true, why: "names Board" }, q2: { ok: true, why: "gives headline" }, q3: { ok: false, why: "not for marker" } }] }),
});
assert.equal(compareScores("first-look", noAction).runs[0].total, 3);
const noReaders = save("no-readable-answers", { truth: first.truth, readers: ["", "{bad}"], marker: null });
assert.equal(compareScores("first-look", noReaders).median, 0);
console.log("first-look: no action is scored by code; unreadable replies do not require a marker");

const c = readers.coldRead;
const coldRead = save("cold-read", { truth: c.truth, readers: c.cases.map(({ reply }) => reply) });
assert.deepEqual(compareScores("cold-read", coldRead).runs.map((r: { total: number }) => r.total), c.cases.map(({ total }) => total));
console.log("cold-read: valid, malformed and missing replies match (4, 0, 0/4)");
const truth = {
  needs: { count: 1, items: ["KT-1"] }, cooks: [{ slice: "S1", state: "stuck" }],
  landed: [{ slice: "S2", verdict: "PASS", commit: "abc1234def" }], changed: { decisions: 2, faultsChanged: 3, hypotheses: "measured" },
};
const good = { ...truth, needs: { count: 1, items: ["Review kt-1"] }, landed: [{ slice: "s2", verdict: "PASS", commit: "abc1234" }] };
const wrong = { ...truth, needs: { count: 1, items: [] }, cooks: [{ slice: "s1", state: "done" }, { slice: "z", state: "idle" }, { slice: "Y", state: "working" }],
  landed: [{ slice: "S2", verdict: "PASS", commit: "abc123" }], changed: { decisions: null, faultsChanged: 0, hypotheses: "not measured" } };
const nonempty = save("cold-read-nonempty", { screenshot: "saved.png", truth, readers: [JSON.stringify(good), JSON.stringify(wrong), JSON.stringify({ ...truth, cooks: [], landed: null })] });
assert.deepEqual(compareScores("cold-read", nonempty).runs.map((r: { total: number }) => r.total), [4, 0, 2]);
const badTruth = save("bad-truth", { truth: { ...truth, needs: null }, readers: [JSON.stringify(good)] });
for (const runtime of runtimes) {
  const result = run(scoring(runtime, "cold-read", badTruth), 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "cold-read: invalid cold-read truth\n");
}
console.log("cold-read: non-empty answers, commit prefixes, mismatch diagnostics and invalid truth match");

function reportTime(stderr: string): number {
  const timings = JSON.parse(stderr);
  assert.deepEqual(Object.keys(timings), ["reportMs"]);
  assert.ok(Number.isFinite(timings.reportMs) && timings.reportMs >= 0);
  return timings.reportMs;
}

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return [sorted[Math.ceil(sorted.length / 2) - 1], sorted[Math.ceil(sorted.length * .9) - 1]].map((n) => n!.toFixed(3)).join(" / ");
}

function timings(name: string, command: (runtime: "bun" | "go") => string[], internal = false) {
  const samples = { bun: [] as number[], go: [] as number[] };
  const phase = { bun: [] as number[], go: [] as number[] };
  for (let i = -2; i < 12; i++) {
    for (const runtime of i % 2 === 0 ? runtimes : ["go", "bun"] as const) {
      const result = run(command(runtime));
      if (i >= 0) samples[runtime].push(result.wall);
      if (internal) {
        const ms = reportTime(result.stderr);
        if (i >= 0) phase[runtime].push(ms);
      } else {
        assert.equal(result.stderr, "");
      }
    }
  }
  console.log(`${name} (ms, median / p90): Bun ${summary(samples.bun)}; Go ${summary(samples.go)}`);
  if (internal) console.log(`saved sampling + report encoding (ms, median / p90): Bun ${summary(phase.bun)}; Go ${summary(phase.go)}`);
}

console.log("Bounded timings: 12 alternating launches per runtime, after 2 warm-ups, same input files and piped outputs");
for (const runtime of runtimes) {
  for (const command of [report(runtime, saved, "--timings"), scoring(runtime, "first-look", look), scoring(runtime, "cold-read", coldRead)]) {
    console.log(`Timing command: ${JSON.stringify(command)}`);
  }
}
timings("report startup through output", (runtime) => report(runtime, saved, "--timings"), true);
timings("first-look scoring through output", (runtime) => scoring(runtime, "first-look", look));
timings("cold-read scoring through output", (runtime) => scoring(runtime, "cold-read", coldRead));
