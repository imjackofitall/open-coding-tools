import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The three gates and every forwarding-only entry point installed by core.hooksPath.
const forwarded = ["applypatch-msg", "post-applypatch", "post-checkout", "post-commit", "post-merge", "post-rewrite",
  "pre-applypatch", "pre-auto-gc", "pre-merge-commit", "pre-rebase", "prepare-commit-msg"];
const gated = ["pre-commit", "commit-msg", "pre-push"];
const hooks = fileURLToPath(new URL("../../../git-hooks/", import.meta.url));
const [mode, node] = process.argv.slice(2);
assert.ok(!mode || mode === "--capture" || mode === "--benchmark", "usage: replay.ts [--capture <node> | --benchmark [<node>]]");
assert.equal(process.versions.bun, "1.4.5", "run the replay with Bun 1.4.5");

if (mode === "--capture") assert.ok(node && path.isAbsolute(node), "pass the baseline Node executable's absolute path");
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-gates-")));
const bin = path.join(work, "bin");
const cwd = path.join(work, "repo");
const trace = path.join(work, "trace");
const env = {
  PATH: bin, HOME: work, TMPDIR: work, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", TRACE: trace,
};
const clean = (data: Buffer) => data.toString("latin1").replaceAll(work, "<work>").replaceAll(`${path.dirname(hooks)}/`, "<jstack>/");

function run(command: string, args: string[], input?: Buffer, fail = "") {
  const r = spawnSync(command, args, { cwd, env: { ...env, HOOK_FAIL: fail }, input, timeout: 10_000 });
  if (r.error) throw r.error;
  assert.notEqual(r.status, null, `${command}: ${r.signal}`);
  return { exit: r.status, stdout: clean(r.stdout), stderr: clean(r.stderr) };
}

function git(...args: string[]) {
  const r = run("git", args);
  assert.equal(r.exit, 0, `${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const cases: Record<string, unknown> = {};
function observe(name: string, command: string, args: string[], input?: Buffer, fail?: string) {
  fs.rmSync(trace, { recursive: true, force: true });
  fs.mkdirSync(trace);
  const result = run(command, args, input, fail);
  const called = path.join(trace, "called");
  const chain = fs.existsSync(called) ? fs.readFileSync(called, "utf8").trimEnd().split("\n").map(hook => ({
    hook,
    args: clean(fs.readFileSync(path.join(trace, `${hook}.args`))).split("\0").slice(0, -1),
    stdin: fs.readFileSync(path.join(trace, `${hook}.stdin`)).toString("base64"),
  })) : [];
  cases[name] = { ...result, chain };
}

function benchmark(runtime: string) {
  const warmups = 3;
  const samples = 20;
  const results = [[runtime, "-e", ""], ["git", "hook", "run", "pre-commit"]].map(([command, ...args]) => {
    const ms: number[] = [];
    for (let i = -warmups; i < samples; i++) {
      const before = performance.now();
      const r = run(command, args);
      const elapsed = performance.now() - before;
      assert.equal(r.exit, 0, r.stderr);
      if (i >= 0) ms.push(elapsed);
    }
    const sorted = ms.toSorted((a, b) => a - b);
    return { command: [command, ...args], ms, medianMs: (sorted[9]! + sorted[10]!) / 2 };
  });
  console.log(JSON.stringify({ runtime: run(runtime, ["--version"]).stdout.trim(), git: git("--version"), warmups, results }, null, 2));
}

function lookup(tool: string, PATH = process.env.PATH) {
  const probe = spawnSync("/bin/sh", ["-c", 'command -v "$1"', "sh", tool], { encoding: "utf8", env: { ...process.env, PATH } });
  if (probe.error) throw probe.error;
  return probe.stdout.trim();
}

try {
  for (const dir of [bin, cwd, trace]) fs.mkdirSync(dir);
  // The Node capture alone needs a Node executable. The replay cannot find Node, npm or security.
  for (const tool of ["git", "bash", "basename", "dirname", "cat"]) {
    const exe = lookup(tool);
    assert.ok(exe, `missing fixture tool: ${tool}`);
    fs.symlinkSync(exe, path.join(bin, tool));
  }
  fs.symlinkSync(fs.realpathSync(process.execPath), path.join(bin, "bun"));
  if (node) fs.symlinkSync(node, path.join(bin, "node"));
  else for (const tool of ["node", "npm", "security"]) assert.equal(lookup(tool, bin), "");

  git("init", "-q", "-b", "main", "--object-format=sha1", "--template=");
  for (const [key, value] of Object.entries({ "user.name": "Test", "user.email": "test@example.com", "maintenance.auto": "false", "gc.auto": "0" })) git("config", key, value);
  const source = path.join(cwd, "example.ts");
  const passing = "export const safeValue = 2;\n";
  const refused = "// Requirement: PILOT-1 The fixture names its test\n// Relied on: PILOT-1 a test nobody wrote\n";
  fs.writeFileSync(source, "export const safeValue = 1;\n");
  git("add", "example.ts");
  git("commit", "-qm", "base");
  git("config", "core.hooksPath", hooks);
  // Hooks and their child checks must ignore Bun configuration in the caller's working tree.
  fs.writeFileSync(path.join(cwd, ".env"), "COOK_SLICE=not-a-station\n");
  fs.writeFileSync(path.join(cwd, "bunfig.toml"), 'preload = ["./do-not-load.ts"]\n');
  fs.writeFileSync(path.join(cwd, "do-not-load.ts"), 'throw new Error("loaded the kitchen’s Bun config");\n');
  fs.writeFileSync(source, passing);
  git("add", "example.ts");
  fs.writeFileSync(source, refused);

  if (mode === "--benchmark") benchmark(node ? "node" : "bun");
  else {
    const previous = ".git/previous hooks";
    fs.mkdirSync(path.join(cwd, previous));
    git("config", "jstack.hooks.chain", previous);
    for (const hook of [...forwarded, ...gated]) fs.writeFileSync(path.join(cwd, previous, hook), `#!/usr/bin/env bash
hook=\${0##*/}
printf '%s\n' "$hook" >> "$TRACE/called"
if (($#)); then printf '%s\\0' "$@"; fi > "$TRACE/$hook.args"
cat > "$TRACE/$hook.stdin"
printf 'stdout %s\n' "$hook"
printf 'stderr %s\n' "$hook" >&2
[[ "$hook" != "$HOOK_FAIL" ]] || exit 37
`, { mode: 0o755 });
    const args = ["two words", "", "-flag", "last\targ"];
    const bytes = Buffer.from([0, 9, 13, 10, 255, 10, 10]);
    const inputFile = path.join(work, "stdin");
    fs.writeFileSync(inputFile, bytes);
    for (const hook of forwarded) observe(hook, "git", ["hook", "run", `--to-stdin=${inputFile}`, hook, "--", ...args]);
    observe("forwarded failure", "git", ["hook", "run", "post-rewrite", "--", "amend"], undefined, "post-rewrite");
    fs.writeFileSync(path.join(cwd, "message file"), "notes\n");
    for (const [hook, argv] of [["pre-commit", args], ["commit-msg", ["message file", ...args]]] as const) {
      observe(`${hook} downstream failure`, path.join(hooks, hook), [...argv], bytes, hook);
    }
    observe("staged passes, unstaged refuses", "git", ["commit", "-qm", "notes"], undefined, "post-commit");
    git("add", "example.ts");
    fs.writeFileSync(source, passing);
    observe("staged refuses, unstaged passes", "git", ["commit", "-qm", "notes"]);
    git("add", "example.ts");
    observe("fix without a requirement", "git", ["commit", "--allow-empty", "-qm", "fix: no requirement"]);

    const remote = path.join(work, "bare remote.git");
    git("init", "-q", "--bare", "-b", "main", "--template=", remote);
    git("remote", "add", "origin", remote);
    git("branch", "other");
    const tips = ["main", "other"];
    const push = ["push", "-q", "origin", ...tips];
    const refs = Buffer.from(tips.map(ref => `refs/heads/${ref} ${git("rev-parse", ref)} refs/heads/${ref} ${"0".repeat(40)}\n`).join(""));
    observe("pre-push downstream failure", path.join(hooks, "pre-push"), ["origin", remote, ...args], refs, "pre-push");
    observe("pre-push empty stdin", path.join(hooks, "pre-push"), ["origin", remote], Buffer.alloc(0));
    observe("push downstream failure", "git", push, undefined, "pre-push");
    observe("push accepted", "git", push);
    assert.equal(git("--git-dir", remote, "rev-parse", "main"), git("rev-parse", "main"));
    fs.writeFileSync(path.join(cwd, "kitchen.config"), '[paths]\nprivate = ["private.txt"]\n');
    fs.writeFileSync(path.join(cwd, "private.txt"), "not for the remote\n");
    git("add", "private.txt");
    git("commit", "-qm", "private");
    observe("push refused", "git", ["push", "-q", "origin", "main"]);
    assert.equal(git("--git-dir", remote, "rev-parse", "main"), git("rev-parse", "main^"));

    git("config", "--unset", "jstack.hooks.chain");
    const fallback = path.join(cwd, ".git/hooks");
    fs.mkdirSync(fallback, { recursive: true });
    fs.copyFileSync(path.join(cwd, previous, "post-rewrite"), path.join(fallback, "post-rewrite"));
    observe("default hook directory", "git", ["hook", "run", "post-rewrite", "--", "amend"]);
    fs.chmodSync(path.join(fallback, "post-rewrite"), 0o644);
    observe("non-executable downstream", "git", ["hook", "run", "post-rewrite"]);
    git("config", "jstack.hooks.chain", path.join(hooks, "."));
    observe("same hook directory", "git", ["hook", "run", "post-rewrite"]);

    if (mode === "--capture") console.log(JSON.stringify(cases, null, 2));
    else {
      const expected = JSON.parse(fs.readFileSync(new URL("expected.json", import.meta.url), "utf8"));
      assert.deepEqual(Object.keys(cases), Object.keys(expected));
      for (const [name, actual] of Object.entries(cases)) assert.deepEqual(actual, expected[name], name);
      console.log(`${Object.keys(cases).length} Git hook cases match the Node capture; no Node or npm on PATH`);
    }
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
