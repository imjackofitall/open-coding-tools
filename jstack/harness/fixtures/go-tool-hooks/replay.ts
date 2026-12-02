import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import cases from "../tool-hooks/cases.json" with { type: "json" };

type Run = { exit: number; stdout: string; stderr: string };
const [source, native, scratch] = process.argv.slice(2);
assert.equal(process.versions.bun, "1.4.5");
assert.ok(source && native && scratch, "usage: replay.ts JSTACK_DIR NATIVE_BIN_DIR TEMP_DIR");
const reference = path.join(fs.realpathSync(process.env.JSTACK_BUN_BASELINE!), "jstack");
const work = fs.realpathSync(scratch);
const home = path.join(work, "home");
const root = path.join(work, "tree with spaces");
const bin = path.join(work, "bin");
const tools = ["awk", "basename", "bash", "cat", "comm", "cp", "date", "dirname", "git", "grep", "head", "iconv", "jq", "ls", "mkdir", "rm", "sed", "seq", "sort", "tail", "touch", "tr", "wc"];
const paths = spawnSync("/bin/sh", ["-c", 'for tool do command -v "$tool" || exit; done', "sh", ...tools], { encoding: "utf8" });
assert.equal(paths.status, 0, "required OS tools: " + tools.join(", "));
const resolved = paths.stdout.trimEnd().split("\n");
for (const dir of [bin, home, root]) fs.mkdirSync(dir);
for (const [i, tool] of tools.entries()) fs.symlinkSync(resolved[i]!, path.join(bin, tool));
fs.symlinkSync(process.execPath, path.join(bin, "bun"));
const env: NodeJS.ProcessEnv = {
  PATH: bin, HOME: home, TMPDIR: home, LC_ALL: "C", TZ: "UTC", NODE_ENV: "production",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
};
const bash = path.join(bin, "bash");
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function run(argv: string[], cwd: string, input = "", vars: NodeJS.ProcessEnv = env, timeout = 10_000): Run {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd, input, env: vars, timeout });
  if (r.error) throw r.error;
  assert.ok(r.status !== null, argv.join(" ") + ": " + r.signal);
  return { exit: r.status, stdout: decoder.decode(r.stdout), stderr: decoder.decode(r.stderr) };
}

function ok(argv: string[], cwd: string) {
  const r = run(argv, cwd);
  assert.equal(r.exit, 0, argv.join(" ") + ": " + r.stderr);
}

function put(root: string, rel: string, body: string) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const gates = fs.readdirSync(path.join(source, "hooks")).filter(f => f.endsWith(".sh"));
for (const g of gates) {
  const covered = cases.filter(c => c.hook + ".sh" === g);
  assert.ok(covered.some(c => c.expect.exit === 0 && !c.expect.stdout) && covered.some(c => c.expect.exit || c.expect.stdout), `${g} needs allow and refusal cases`);
}
const kitchen = path.join(root, "kitchen");
const liveHooks = path.join(root, "jstack/hooks");
const installed = path.join(root, ".scratch/jstack-bin");
for (const name of ["invariants", "orders", "hooks"]) fs.cpSync(path.join(reference, name), path.join(kitchen, name), { recursive: true });
fs.cpSync(path.join(source, "hooks"), liveHooks, { recursive: true });
fs.mkdirSync(installed, { recursive: true });
for (const name of ["tool-hooks", "invariants", "jstack"]) fs.copyFileSync(path.join(native, name), path.join(installed, name));
const adapter = path.join(liveHooks, "go/invoke.sh");
const candidate = path.join(installed, "tool-hooks");
fs.cpSync(path.join(source, "dashboard/core/cards"), path.join(root, "dashboard/core/cards"), { recursive: true });
fs.mkdirSync(path.join(root, "node_modules"));
const require = createRequire(path.join(source, "dashboard/package.json"));
fs.symlinkSync(path.dirname(require.resolve("yaml/package.json")), path.join(root, "node_modules/yaml"));
put(root, "src/tracked.ts", "export {};\n");
put(root, "src/requirement.md", "Requirement: FIXTURE-1 The fixture holds\n");
put(root, ".plans/studio/README.md", "---\ntitle: Studio\nprefix: FIXTURE\nstatus: active\n---\n# Studio\n");
ok(["git", "init", "-q"], root);
ok(["git", "add", "--", "src/tracked.ts"], root);
ok([bash, "-c", "! command -v node && ! command -v npm"], root);

const long = "src/" + "é".repeat(3000) + "/x.ts";
const expand = (s: string) => s.replaceAll("$ROOT", root).replaceAll("$PARENT", work).replaceAll("$LONG", long);
const args = (hook: string) => {
  const original = path.join(kitchen, "hooks", hook + ".sh");
  const leaf = path.join(liveHooks, hook + ".sh");
  return { Bun: [bash, original], registered: [leaf], adapter: [bash, adapter, leaf], executableAdapter: [adapter, leaf], direct: [candidate, leaf] };
};
const input = (c: (typeof cases)[number]) => JSON.stringify(c.payload, (_k, v: unknown) => typeof v === "string" ? expand(v) : v);
const vars = { ...env, CLAUDE_PROJECT_DIR: root };

function expectedStderr(c: (typeof cases)[number], reference: boolean): string {
  const stderr = expand(c.expect.stderr ?? "");
  return reference ? stderr : stderr.replace(/`bun .*?\/invariants\/invariants\.ts`/, JSON.stringify(path.join(installed, "invariants")));
}

function capped(r: Run, expected: string, label: string) {
  const suffix = /\n\[cut at 4 KB; full text in (\.scratch\/hooks\/\d{8}T\d{6}-\d+\.log)\]\n$/.exec(r.stderr);
  assert.ok(suffix, label + ": cap suffix");
  assert.equal(fs.readFileSync(path.join(root, suffix[1]!), "utf8"), expected, label + ": complete log");
  assert.ok(Buffer.byteLength(r.stderr) <= 4096, label + ": cap size");
  const raw = Buffer.from(expected).subarray(0, 4096 - Buffer.byteLength(suffix[0]) - 7);
  const excerpt = new TextDecoder().decode(raw).replace(/\uFFFD$/, "").replace(/\n+$/, "");
  assert.equal(r.stderr.slice(0, suffix.index), excerpt, label + ": exact UTF-8 excerpt");
}

for (const c of cases) {
  const files = Object.entries(c.files ?? {});
  for (const [rel, body] of files) put(root, rel, body);
  try {
    for (const [mode, argv] of Object.entries(args(c.hook))) {
      const label = mode + ": " + c.hook + "/" + c.id;
      const r = run(argv, root, input(c), vars);
      assert.equal(r.exit, c.expect.exit, label + ": exit: " + r.stderr);
      assert.equal(r.stdout, c.expect.stdout ?? "", label + ": stdout");
      const stderr = expectedStderr(c, mode === "Bun");
      if (c.capped) capped(r, stderr, label);
      else assert.equal(r.stderr, stderr, label + ": stderr");
    }
    console.log("parity: " + c.hook + "/" + c.id);
  } finally {
    for (const [rel] of files) fs.unlinkSync(path.join(root, rel));
  }
}
console.log(cases.length + " named cases: Bun " + process.versions.bun + " reference and installed Go matched");

const negatives = [
  ["missing selector", [], "{}", /^usage: tool-hooks/],
  ["extra selector", ["archive-not-delete.sh", "relative-paths.sh"], "{}", /^usage: tool-hooks/],
  ["unknown selector", ["no-such-hook.sh"], "{}", /^tool-hooks: unknown hook/],
  ...[ ["empty stdin", ""], ["malformed JSON", "{"], ["array payload", "[]"], ["null payload", "null"], ["trailing JSON", "{}\n{}"] ]
    .map(([id, stdin]) => [id, ["archive-not-delete.sh"], stdin, /^tool-hooks: stdin must contain one JSON object/ ] as const),
] as const;
for (const [id, argv, stdin, stderr] of negatives) {
  for (const caller of [[bash, adapter], [candidate]]) {
    const r = run([...caller, ...argv], root, stdin, vars);
    assert.equal(r.exit, 2, id);
    assert.equal(r.stdout, "", id);
    assert.match(r.stderr, stderr, id);
  }
  console.log("rejected: " + id);
}

// Keep the tracked/indexed and main-checkout approval regressions on the installed hook paths.
const regression = path.join(work, "regression");
const hooks = path.join(regression, "jstack/hooks");
fs.cpSync(path.join(source, "hooks"), hooks, { recursive: true });
ok(["git", "init", "-q"], regression);
for (const test of fs.readdirSync(path.join(hooks, "test")).filter(f => f.endsWith(".test.sh")).sort()) {
  const r = run([bash, path.join(hooks, "test", test)], regression, "", { ...env, JSTACK_NATIVE_DIR: installed }, 20_000);
  assert.equal(r.exit, 0, test + ": " + r.stdout + r.stderr);
  console.log("Go regression: " + r.stdout.trim());
}

const measured = ["Prep smoke", "known requirement", "approved dispatch", "invalid card after an edit", "claim only backed last turn"];
console.log("Full Bash caller launches: 2 warm-ups then 9 per implementation and input; alternating order, captured stdout/stderr, 10 s timeout; wall ms");
for (const id of measured) {
  const c = cases.find(c => c.id === id)!;
  const files = Object.entries(c.files ?? {});
  for (const [rel, body] of files) put(root, rel, body);
  const command = args(c.hook);
  const stdin = input(c);
  const timings = { Bun: [] as number[], Go: [] as number[] };
  const pair = ["Bun", "Go"] as const;
  try {
    for (let i = -2; i < 9; i++) {
      for (const side of i % 2 ? [pair[1], pair[0]] : pair) {
        const start = performance.now();
        const r = run(side === "Bun" ? command.Bun : command.adapter, root, stdin, vars);
        const ms = performance.now() - start;
        assert.equal(r.exit, c.expect.exit, side + ": " + r.stderr);
        assert.equal(r.stdout, c.expect.stdout ?? "", side);
        assert.equal(r.stderr, expectedStderr(c, side === "Bun"), side);
        if (i >= 0) timings[side].push(Number(ms.toFixed(2)));
      }
    }
    const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
    console.log(JSON.stringify({ id, ms: timings, medians: { Bun: median(timings.Bun), Go: median(timings.Go) } }));
  } finally {
    for (const [rel] of files) fs.unlinkSync(path.join(root, rel));
  }
}
