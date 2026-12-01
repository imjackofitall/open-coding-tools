// Test 5: after a run, prep undo brings back git status and the tree; a file edited after the run is kept and
// named; a run with a commit refuses and names git revert. The display steps (7 to 9) are off here (mac false):
// they need npm and a real build, which the fence test (4) covers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Run } from "../src/flow.js";
import { undo } from "../src/manifest.js";
import { checkout, git, gitState, kitchen, scripted, tree } from "./helpers.js";

const { parent, oct } = checkout();
const SKIP = [".git", ".scratch/prep"];

async function run(dir, answers) {
  const { events, seen } = scripted({ commit: false, ...answers });
  const r = new Run({}, events, { oct, cwd: dir });
  r.mac = false;
  const exit = await r.go();
  return { exit, seen };
}

test("undo puts the tree and git status back, ignored files included", async () => {
  // This kitchen ignores .claude/, as many do, so git can't see the settings.json the gates write.
  const dir = kitchen(parent, "undo-all", { ignore: ".claude/\n" });
  const before = { tree: tree(dir, SKIP), git: gitState(dir) };
  const { exit, seen } = await run(dir);
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
  assert.ok(fs.existsSync(path.join(dir, ".claude/settings.json")));
  assert.ok(seen.some((e) => e.type === "note" && /ignores \.claude\/settings\.json/.test(e.text)));
  assert.notEqual(gitState(dir), before.git);

  const u = scripted();
  assert.equal(await undo({ repo: dir }, u.events, null), 0);
  assert.deepEqual(tree(dir, SKIP), before.tree);
  // prep's own record stays, ignored by its own .gitignore.
  const after = gitState(dir).split("\n").filter((l) => !l.startsWith("!! .scratch/")).join("\n");
  assert.equal(after.trimEnd(), before.git.trimEnd());
});

test("undo puts core.hooksPath back: unset when it was unset, .githooks when it was that", async () => {
  const get = (dir, key) => {
    try {
      return git(dir, "config", "--get", key);
    } catch {
      return null;
    }
  };
  for (const was of [null, ".githooks"]) {
    const dir = kitchen(parent, `undo-hooks-${was ?? "none"}`);
    if (was) git(dir, "config", "core.hooksPath", was);
    const { exit, seen } = await run(dir);
    assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
    assert.equal(get(dir, "core.hooksPath"), "kitchen/git-hooks");
    assert.equal(get(dir, "jstack.hooks.chain"), was);
    const u = scripted();
    assert.equal(await undo({ repo: dir }, u.events, null), 0);
    assert.ok(u.seen.some((e) => e.type === "note" && /core\.hooksPath/.test(e.text)));
    assert.equal(get(dir, "core.hooksPath"), was);
    assert.equal(get(dir, "jstack.hooks.chain"), null);
  }
});

test("a file edited after the run is kept and named", async () => {
  const dir = kitchen(parent, "undo-kept");
  await run(dir);
  fs.appendFileSync(path.join(dir, "kitchen/worker.md"), "mine now\n");
  const u = scripted();
  assert.equal(await undo({ repo: dir }, u.events, null), 0);
  assert.ok(u.seen.some((e) => e.type === "note" && e.level === "warn" && e.text === "keep kitchen/worker.md: edited since the run"));
  assert.ok(fs.existsSync(path.join(dir, "kitchen/worker.md")));
  assert.ok(!fs.existsSync(path.join(dir, "kitchen/jstack.lock")));
});

test("a run that committed: undo refuses and names git revert", async () => {
  const dir = kitchen(parent, "undo-commit");
  const { exit, seen } = await run(dir, { commit: true });
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed" || e.type === "line").slice(-8)));
  const sha = git(dir, "rev-parse", "HEAD");
  const u = scripted();
  assert.equal(await undo({ repo: dir }, u.events, null), 3);
  const failed = u.seen.find((e) => e.type === "failed");
  assert.equal(failed.fix, `git revert ${sha}`);
  assert.equal(git(dir, "rev-parse", "HEAD"), sha);
});

test("undo deletes the Keychain item only when the run made it", async () => {
  // security is a stub on the PATH that logs each call; the real Keychain is never touched. The display steps are
  // off here, so each manifest gets what step 9 records.
  const bin = path.join(parent, "stub-bin");
  const calls = path.join(parent, "security.log");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "security"), `#!/bin/sh\necho "$*" >> "${calls}"\nexit 0\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    for (const existed of [false, true]) {
      const dir = kitchen(parent, `undo-keychain-${existed}`);
      await run(dir);
      const runs = path.join(dir, ".scratch/prep/runs");
      const file = path.join(runs, fs.readdirSync(runs)[0]);
      const m = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...m, keychainExisted: existed }));
      fs.rmSync(calls, { force: true });
      assert.equal(await undo({ repo: dir }, scripted().events, null), 0);
      const log = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8") : "";
      const deletes = log.split("\n").filter((l) => l.startsWith("delete-generic-password"));
      assert.deepEqual(deletes, existed ? [] : [`delete-generic-password -s jstack dash owner -a ${m.kitchen}`]);
    }
  } finally {
    process.env.PATH = PATH;
  }
});

test.after(() => fs.rmSync(parent, { recursive: true, force: true }));
