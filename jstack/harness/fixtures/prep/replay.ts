import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { checkout, git, gitState, kitchen, tmp } from "../../../prep/test/helpers.js";
import expected from "./expected.json" with { type: "json" };

// Use the real run and plain face, keeping the macOS display, Keychain and LaunchAgent out as in undo.test.js.
const core = `
  const [oct, cwd] = process.argv.slice(1);
  const { Run } = await import(oct + '/jstack/prep/src/flow.js');
  const { Events } = await import(oct + '/jstack/prep/src/events.js');
  const { attach } = await import(oct + '/jstack/prep/src/plain.js');
  const flags = { yes: true, plain: true };
  const events = new Events(flags);
  const face = await attach(events, flags);
  const run = new Run(flags, events, { oct, cwd });
  run.mac = false;
  process.exitCode = await run.go();
  await face.close();
`;

function call(exe: string, args: string[], cwd: string, env = process.env) {
  const r = spawnSync(exe, args, { cwd, env, encoding: "utf8", timeout: 15_000, maxBuffer: 2 ** 22 });
  if (r.error) throw r.error;
  return r;
}

function snapshot(dir: string) {
  const files = new Map<string, unknown>();
  function record(rel: string) {
    const file = path.join(dir, rel);
    const s = fs.lstatSync(file);
    if (s.isDirectory()) {
      for (const name of fs.readdirSync(file)) if (name !== ".git") record(path.join(rel, name));
      return;
    }
    const content = s.isSymbolicLink() ? fs.readlinkSync(file) : createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    files.set(rel, [s.mode, s.mtimeMs, content]);
  }
  record("");
  if (fs.existsSync(path.join(dir, ".git/jstack"))) record(".git/jstack");
  return { files, git: gitState(dir), config: git(dir, "config", "--local", "--list") };
}

function stable(line: string, dir: string, oct: string) {
  return line.replaceAll(dir, "<kitchen>").replaceAll(oct, "<checkout>")
    .replace(/sha256:[a-f0-9]{12}\b/g, "<version>")
    .replace(/done in .*? s\./, "done.")
    .replace(/added \d+, changed/, "added <files>, changed")
    .replace(/port \d+$/, "port <port>")
    .replace(/committed [a-f0-9]+$/, "committed <commit>")
    .replace(/\/runs\/\d{4}-[\dT-]+\.json\./, "/runs/<run>.json.");
}

function setup(which: "fresh" | "rerun" | "refused", dir: string, oct: string) {
  const r = call(process.execPath, ["--no-env-file", "-e", core, oct, dir], dir);
  assert.equal(r.status, expected[which].exit, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  const stdout = r.stdout.split("\n").filter(line => /^(?:Step (?:[4-8]|12): done|Step 2: failed|Step (?:9|10|11): skipped|Done\.|Stopped,|Fix:|This run's record:|convention:|commit:)/.test(line));
  assert.deepEqual(stdout.map(line => stable(line, dir, oct)), expected[which].stdout, which);
  if (which === "fresh") {
    const bun = "bun run --no-install --no-env-file";
    for (const command of [`${bun} ../open-coding-tools/jstack/cli/jstack.ts sync`, "kitchen/invariants/invariants --tighten", `${bun} ../open-coding-tools/jstack/orders/orders.ts new`, `${bun} kitchen/cli/jstack.ts hooks`]) {
      const prefix = `Running ${command}`;
      assert.ok(r.stdout.includes(`\n${prefix} `) || r.stdout.includes(`\n${prefix}\n`), command);
    }
  } else {
    assert.doesNotMatch(r.stdout, /^Step [4-9] of /m, `${which} must stop before writes`);
  }
}

function launcher(oct: string, bin: string) {
  // Only these actual OS executables, plus Bun, can be found in the child. No aliases for Node or npm.
  const env = { ...process.env, PATH: bin };
  const shell = call("/bin/sh", ["-c", "command -v bun && ! command -v node && ! command -v npm"], oct, env);
  assert.equal(shell.status, 0, shell.stdout + shell.stderr);
  assert.equal(shell.stdout.trim(), path.join(bin, "bun"));
  const exe = path.join(oct, "jstack/prep/prep");
  const flags = ["--repo", ".", "--plain", "--dry-run"];
  const before = gitState(oct);
  const refused = call(exe, flags, oct, env);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /^prep: not a terminal: .*--yes/m);
  assert.equal(refused.stdout, "");
  const dry = call(exe, [...flags, "--yes"], oct, env);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.equal(dry.stderr, "");
  assert.match(dry.stdout, /would run bun run --no-install --no-env-file jstack\/harness\/frozen-install\.ts/);
  assert.match(dry.stdout, /^Done\. dry run: nothing written$/m);
  assert.equal(gitState(oct), before);
}

assert.equal(process.versions.bun, "1.4.5", "Run the Prep replay with Bun 1.4.5");
process.env.JSTACK_NATIVE_DIR ??= path.resolve(import.meta.dirname, "../../../..", ".scratch/jstack-bin");
assert.ok(fs.existsSync(path.join(process.env.JSTACK_NATIVE_DIR, "jstack")), "Install the native tools with bash jstack/harness/go/install.sh first");
const parent = tmp("prep-replay-");
try {
  const home = path.join(parent, "home");
  const bin = path.join(parent, "bin");
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.symlinkSync(fs.realpathSync(process.execPath), path.join(bin, "bun"));
  for (const cmd of ["bash", "dirname", "git", "id", "jq", "sh", "uname", ...(process.platform === "darwin" ? ["sw_vers"] : [])]) {
    const found = call("/bin/sh", ["-c", 'command -v "$1"', "sh", cmd], parent);
    assert.equal(found.status, 0, `Missing OS command: ${cmd}`);
    fs.symlinkSync(found.stdout.trim(), path.join(bin, cmd));
  }
  for (const key of Object.keys(process.env)) if (key.startsWith("GIT_") || key === "ENV" || key === "BASH_ENV") delete process.env[key];
  Object.assign(process.env, {
    HOME: home, XDG_CONFIG_HOME: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    LC_ALL: "C", TZ: "UTC", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
  });
  process.umask(0o022);
  const { oct } = checkout(parent, { approved: true });
  launcher(oct, bin);
  process.env.PATH = `${path.join(parent, "fixture-bin")}:${bin}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const runtimes = call("/bin/sh", ["-c", "! command -v node && ! command -v npm"], parent);
  assert.equal(runtimes.status, 0, `Prep replay must not find Node or npm: ${runtimes.stdout}`);

  const dir = kitchen(parent);
  const head = git(dir, "rev-parse", "HEAD");
  const source = gitState(oct);
  setup("fresh", dir, oct);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.deepEqual(git(dir, "log", `${head}..HEAD`, "--format=%s").split("\n").map(line => stable(line, dir, oct)), expected.commits);
  assert.equal(git(dir, "config", "--local", "--get", "core.hooksPath"), expected.hooksPath);
  for (const [rel, file] of Object.entries(expected.files)) {
    const out = path.join(dir, rel);
    assert.equal((fs.statSync(out).mode & 0o777).toString(8), file.mode, rel);
    if ("text" in file) assert.equal(fs.readFileSync(out, "utf8"), file.text, rel);
    if ("contains" in file) {
      const text = fs.readFileSync(out, "utf8");
      for (const fragment of file.contains) assert.ok(text.includes(fragment), `${rel}: ${fragment}`);
    }
  }
  const lock = JSON.parse(fs.readFileSync(path.join(dir, "kitchen/jstack.lock"), "utf8"));
  assert.ok(lock.files["worker.md"]);
  const extensions: Record<string, string | undefined> = {
    "runtimes/omp/house-rules.ts": ".omp/extensions/house-rules.ts",
    "runtimes/omp/todos.ts": ".omp/extensions/jstack-todos.ts",
  };
  for (const [rel, hash] of Object.entries(lock.files)) {
    const target = path.join(dir, extensions[rel] ?? (rel.startsWith("dashboard/") ? rel : `kitchen/${rel}`));
    const from = path.join(oct, "jstack", rel);
    assert.equal(fs.statSync(target).mode & 0o777, fs.statSync(from).mode & 0o777, rel);
    const bytes = fs.readFileSync(target);
    assert.deepEqual(bytes, fs.readFileSync(from), rel);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash, rel);
  }
  assert.equal(fs.existsSync(path.join(dir, "dashboard/.next")), false);
  assert.equal(fs.existsSync(path.join(dir, ".git/jstack/owner.pub")), false);
  assert.equal(fs.existsSync(path.join(home, "Library/LaunchAgents")), false);
  const plated = snapshot(dir);
  setup("rerun", dir, oct);
  assert.deepEqual(snapshot(dir), plated, "rerun must not change the tree, log, HEAD or local git config");
  assert.equal(gitState(oct), source, "the source checkout stays clean");

  const refused = kitchen(parent, "refused");
  const pristine = snapshot(refused);
  fs.appendFileSync(path.join(oct, "jstack/worker.md"), "\nnot committed\n");
  setup("refused", refused, oct);
  assert.deepEqual(snapshot(refused), pristine, "refusal must not leave partial setup files");
  console.log("Prep: fresh setup, no-op rerun and refused setup match the Node capture; real launcher passed without Node/npm on PATH");
} finally {
  fs.rmSync(parent, { recursive: true, force: true });
}
