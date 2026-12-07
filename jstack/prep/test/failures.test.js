// Test 6: a stub sync exiting 1, 2 or 3 with canned output (a refused envelope among them) stops prep at step 4,
// shows the fix, offers a retry, and runs nothing after it.
// Test 7: SIGINT during a long stub command ends its process group, marks the step stopped and writes the manifest.
// The plain face has no screen to restore; restoring the terminal is the show's, under a pty.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, gitState, kitchen, prep, tmp, tree } from "./helpers.js";

// A jstack.ts whose dry run is fine and whose real sync does what STUB says.
const STUB = String.raw`import { spawn } from "node:child_process";
import fs from "node:fs";
const a = process.argv.slice(2);
const say = (env) => console.log(JSON.stringify(env));
if (a[0] === "sync" && a.includes("--dry-run")) {
  say({ verb: "sync", exit: 0, ok: true, errors: [], sources: [],
    data: { version: "sha256:000000000000", added: ["worker.md"], changed: [], removed: [], dryRun: true } });
  process.exit(0);
}
const how = process.env.STUB ?? "";
if (how === "refused") {
  say({ verb: "sync", exit: 3, ok: false, data: null, sources: [],
    errors: [{ code: "edited-in-place", message: "kitchen/worker.md differs from jstack.lock",
      fix: "cp kitchen/worker.md ../open-coding-tools/jstack/worker.md" }] });
  process.exit(3);
}
if (how === "two") {
  console.error("no-kitchen: there is no kitchen\n  fix: mkdir -p plate");
  process.exit(2);
}
if (how === "one") {
  console.log("something broke");
  process.exit(1);
}
if (how === "long") {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  fs.writeFileSync(process.env.STUB_PID, String(child.pid));
  console.log("syncing");
  child.on("exit", () => process.exit(0));
}
`;

const { parent, oct } = checkout(tmp(), { stub: STUB, approved: true });

const cases = [
  { how: "refused", exit: 3, code: "edited-in-place", fix: "cp kitchen/worker.md ../open-coding-tools/jstack/worker.md" },
  { how: "two", exit: 2, fix: "mkdir -p plate" },
  { how: "one", exit: 1, fix: null },
];

for (const c of cases) {
  test(`sync exiting ${c.exit} stops the run at step 4 with its fix`, async () => {
    const dir = kitchen(parent, `fail-${c.how}`);
    const r = await prep(oct, ["--plain", "--yes"], { cwd: dir, env: { STUB: c.how } });
    assert.equal(r.exit, 1, r.out + r.err);
    assert.match(r.out, new RegExp(`Step 4: failed, exit ${c.exit}\\.`));
    if (c.fix) assert.ok(r.out.includes(`Fix: ${c.fix}`), r.out);
    else assert.doesNotMatch(r.out, /^Fix:/m);
    assert.match(r.out, /Run prep again to retry\./);
    assert.match(r.out, /Full log: .*\.scratch\/prep\/logs\/.*\/4-sync\.log/);
    // Nothing after it ran.
    const after = r.out.slice(r.out.indexOf("Step 4: failed"));
    assert.doesNotMatch(after, /^Step \d+ of|^Running/m);
    assert.doesNotMatch(r.out, /^Step ([5-9]|10) of/m);
    assert.equal(fs.existsSync(path.join(dir, "dashboard")), false);

    const json = await prep(oct, ["--plain", "--yes", "--json"], { cwd: dir, env: { STUB: c.how } });
    const env = JSON.parse(json.out);
    assert.equal(env.exit, 1);
    assert.equal(env.ok, false);
    assert.equal(env.data.steps.find((s) => s.n === 4).state, "failed");
    if (c.code) assert.equal(env.errors[0].code, c.code);
  });
}

test("SIGINT stops the running command's group, marks the step stopped and writes the manifest", async () => {
  const dir = kitchen(parent, "stop");
  const pidFile = path.join(parent, "sleep.pid");
  let sent = false;
  const r = await prep(oct, ["--plain", "--yes"], {
    cwd: dir,
    env: { STUB: "long", STUB_PID: pidFile },
    onOut: (out, child) => {
      if (!sent && out.includes("\nsyncing\n")) {
        sent = true;
        child.kill("SIGINT");
      }
    },
  });
  assert.ok(sent, r.out);
  assert.equal(r.exit, 1, r.out + r.err);
  assert.match(r.out, /Step 4: stopped by you at \d\d:\d\d\./);
  const sleep = Number(fs.readFileSync(pidFile, "utf8"));
  assert.throws(() => process.kill(sleep, 0), "the stub's own child went with its group");
  const runs = path.join(dir, ".scratch/prep/runs");
  const [file] = fs.readdirSync(runs);
  const m = JSON.parse(fs.readFileSync(path.join(runs, file), "utf8"));
  assert.equal(m.exit, 1);
  assert.equal(m.steps.at(-1).n, 4);
  assert.equal(m.steps.at(-1).state, "stopped");
});

test("PREP-4 a checkout without its packages stops at step 2 before anything is written", async () => {
  const bare = checkout(tmp(), { stub: STUB, installed: false });
  const dir = kitchen(bare.parent, "not-installed");
  for (const args of [["--plain", "--yes", "--dry-run"], ["--plain", "--yes"]]) {
    const r = await prep(bare.oct, args, { cwd: dir });
    assert.equal(r.exit, 2, r.out + r.err);
    assert.match(r.out, /Step 2: failed, exit 2\. the checkout's card library can't load/);
    assert.ok(r.out.includes(`Fix: cd ${bare.oct} && bun run --no-install --no-env-file jstack/harness/frozen-install.ts`), r.out);
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), [".git", "README.md"]);
  fs.rmSync(bare.parent, { recursive: true, force: true });
});

test("an unapproved kitchen write stops before creating a run or changing the checkout", async (t) => {
  const unapproved = checkout(tmp(), { stub: STUB });
  t.after(() => fs.rmSync(unapproved.parent, { recursive: true, force: true }));
  const { parent, oct } = unapproved;
  const dir = kitchen(parent, "unapproved");
  const bin = path.join(parent, "fixture-bin");
  fs.writeFileSync(path.join(bin, "jstack"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const before = { files: tree(dir), git: gitState(dir), source: tree(oct, [".git", "node_modules"]) };
  const r = await prep(oct, ["--json", "--yes", "--repo", dir], { cwd: oct, env: { JSTACK_NATIVE_DIR: bin } });
  assert.equal(r.exit, 3, r.out + r.err);
  const result = JSON.parse(r.out);
  assert.equal(result.errors[0]?.code, "checkout-approval-required", r.out);
  assert.deepEqual({ files: tree(dir), git: gitState(dir), source: tree(oct, [".git", "node_modules"]) }, before);
  assert.equal(fs.existsSync(path.join(dir, ".scratch")), false);
});

test.after(() => fs.rmSync(parent, { recursive: true, force: true }));
