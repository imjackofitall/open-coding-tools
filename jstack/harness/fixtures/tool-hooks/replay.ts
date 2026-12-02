import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cases from "./cases.json" with { type: "json" };

type Fixture = (typeof cases)[number];
type Run = { exit: number; stdout: string; stderr: string };
const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const long = `src/${"é".repeat(3000)}/x.ts`;
const require = createRequire(path.join(repo, "jstack/dashboard/package.json"));
const tools = ["awk", "basename", "bash", "cat", "comm", "date", "dirname", "git", "grep", "head", "iconv", "jq", "ls", "mkdir", "sed", "sort", "tr", "wc"];
const binaries = spawnSync("/bin/sh", ["-c", 'for tool do command -v "$tool" || exit; done', "sh", ...tools], { encoding: "utf8" });
assert.equal(binaries.status, 0, `required OS tools: ${tools.join(", ")}`);
const paths = binaries.stdout.trimEnd().split("\n");
const yaml = path.dirname(require.resolve("yaml/package.json"));
const decoder = new TextDecoder("utf-8", { fatal: true });

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, input = ""): Run {
  const r = spawnSync(cmd, args, { cwd, env, input, timeout: 10_000 });
  if (r.error) throw r.error;
  assert.ok(r.status !== null, `${cmd} ${args.join(" ")}: ${r.signal}`);
  return { exit: r.status, stdout: decoder.decode(r.stdout), stderr: decoder.decode(r.stderr) };
}

function put(root: string, rel: string, text: string) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function setup(work: string, source: string, runtime: string, baseline: boolean) {
  const home = path.join(work, "home");
  const bin = path.join(work, "bin");
  const root = path.join(work, "tree");
  for (const dir of [home, bin, root]) fs.mkdirSync(dir, { recursive: true });
  for (const [i, tool] of tools.entries()) fs.symlinkSync(path.resolve(paths[i]!), path.join(bin, tool));
  fs.symlinkSync(runtime, path.join(bin, baseline ? "node" : "bun"));
  const env: NodeJS.ProcessEnv = {
    PATH: bin, HOME: home, TMPDIR: home, LC_ALL: "C", TZ: "UTC", NODE_ENV: "production", CLAUDE_PROJECT_DIR: root,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
  };
  const bash = path.join(bin, "bash");
  assert.equal(run(bash, ["-c", baseline ? "command -v node && ! command -v npm" : "! command -v node && ! command -v npm"], root, env).exit, 0);

  for (const dir of ["hooks", "invariants", "orders"]) {
    fs.cpSync(path.join(source, "jstack", dir), path.join(root, "kitchen", dir), { recursive: true });
  }
  fs.cpSync(path.join(source, "jstack/dashboard/core/cards"), path.join(root, "dashboard/core/cards"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.symlinkSync(yaml, path.join(root, "node_modules/yaml"));
  put(root, "src/tracked.ts", "export {};\n");
  put(root, "src/requirement.md", "Requirement: FIXTURE-1 The fixture holds\n");
  put(root, ".plans/studio/README.md", "---\ntitle: Studio\nprefix: FIXTURE\nstatus: active\n---\n# Studio\n");
  for (const args of [["init", "-q"], ["add", "--", "src/tracked.ts"]]) {
    const r = run(path.join(bin, "git"), args, root, env);
    assert.equal(r.exit, 0, r.stderr);
  }

  const expand = (s: string) => s.replaceAll("$ROOT", root).replaceAll("$PARENT", work).replaceAll("$LONG", long);
  const hook = (name: string) => path.join(root, "kitchen/hooks", `${name}.sh`);
  const startup = ["-c", '. "$1"', hook("archive-not-delete"), hook("_common")];
  const invoke = (f: Fixture, sharedOnly = false) => run(bash, sharedOnly ? startup : [hook(f.hook)], root, env,
    JSON.stringify(f.payload, (_key, value: unknown) => typeof value === "string" ? expand(value) : value));
  function withFiles<T>(f: Fixture, fn: () => T): T {
    const files = Object.entries(f.files ?? {});
    for (const [rel, text] of files) put(root, rel, text);
    try { return fn(); }
    finally { for (const [rel] of files) fs.unlinkSync(path.join(root, rel)); }
  }
  function verify(f: Fixture) {
    const label = `${baseline ? "baseline" : "Bun"}: ${f.hook}, ${f.id}`;
    const r = withFiles(f, () => invoke(f));
    const out = f.expect.stdout ?? "";
    let err = expand(f.expect.stderr ?? "");
    if (baseline && f.hook === "invariants-commit") err = err.replaceAll("`bun ", "`node ");
    assert.equal(r.exit, f.expect.exit, `${label}: exit (${r.stderr})`);
    assert.equal(r.stdout, out, `${label}: stdout`);
    if (!f.capped) {
      assert.equal(r.stderr, err, `${label}: stderr`);
      return;
    }
    const suffix = /\n\[cut at 4 KB; full text in (\.scratch\/hooks\/\d{8}T\d{6}-\d+\.log)\]\n$/.exec(r.stderr);
    assert.ok(suffix && err.startsWith(r.stderr.slice(0, suffix.index)), `${label}: excerpt and log path`);
    const bytes = Buffer.byteLength(r.stderr);
    assert.ok(bytes >= 4000 && bytes <= 4096, `${label}: ${bytes} stderr bytes`);
    assert.equal(fs.readFileSync(path.join(root, suffix[1]!), "utf8"), err, `${label}: full log`);
  }
  return { invoke, verify, withFiles };
}

assert.equal(process.versions.bun, "1.4.5", "use the frozen Bun pin");
const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 3 && args[0] === "--benchmark"), "usage: bun replay.ts [--benchmark BASE_CHECKOUT NODE_BINARY]");
const allowed = (f: Fixture) => f.expect.exit === 0 && !f.expect.stdout;
for (const file of fs.readdirSync(path.join(repo, "jstack/hooks"))) {
  if (!file.endsWith(".sh") || file === "_common.sh") continue;
  const coverage = cases.filter(f => `${f.hook}.sh` === file);
  assert.ok(coverage.some(allowed) && coverage.some(f => !allowed(f)), `${file} needs allow and refusal cases`);
}

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jstack-tool-hooks-")));
try {
  const current = setup(path.join(work, "candidate"), repo, process.execPath, false);
  for (const f of cases) current.verify(f);
  console.log(`${cases.length} tool-hook cases matched on Bun ${process.versions.bun} without Node or npm on PATH`);
  if (args.length) {
    const base = setup(path.join(work, "baseline"), path.resolve(args[1]!), fs.realpathSync(args[2]!), true);
    for (const f of cases) base.verify(f);
    const node = spawnSync(args[2]!, ["--version"], { encoding: "utf8" }).stdout.trim();
    console.log(`${cases.length} tool-hook cases matched on baseline ${node}`);
    for (const [id, sharedOnly] of [["archive dry run", true], ["Prep smoke", false], ["known requirement", false], ["approved dispatch", false], ["invalid card after an edit", false]] as const) {
      const f = cases.find(f => f.id === id)!;
      base.withFiles(f, () => current.withFiles(f, () => {
        const ms = { baseline: [] as number[], candidate: [] as number[] };
        const pair = [[base, ms.baseline], [current, ms.candidate]] as const;
        for (let i = 0; i < 7; i++) {
          for (const [r, samples] of i % 2 ? [pair[1], pair[0]] : pair) {
            const t = performance.now();
            r.invoke(f, sharedOnly);
            samples.push(Number((performance.now() - t).toFixed(2)));
          }
        }
        console.log(JSON.stringify({ sample: sharedOnly ? "shared startup" : id, ms }));
      }));
    }
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
