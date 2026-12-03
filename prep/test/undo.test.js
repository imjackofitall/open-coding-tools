// Test 5: after a run, prep undo brings back git status and the tree; a file edited after the run is kept and
// named; a run that committed comes back out whole, its commits included, unless someone committed on top. The
// display steps (7 to 9) are off here (mac false): they need npm and a real build, which the fence test (4) covers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, git, gitState, kitchen, prep, scripted, tree } from "./helpers.js";

const { parent, oct } = checkout(undefined, { approved: true });
const { Run } = await import(path.join(oct, "prep/src/flow.js"));
const { undo } = await import(path.join(oct, "prep/src/manifest.js"));
const SKIP = [".git", ".scratch/prep"];

async function run(dir, answers) {
  const { events, seen } = scripted({ commit: false, ...answers });
  const r = new Run({}, events, { oct, cwd: dir });
  r.mac = false;
  const exit = await r.go();
  return { exit, seen };
}

test("undo puts the tree and git status back, ignored files included", async () => {
  // Git cannot see the settings or extensions in this kitchen, but undo still has to take them out.
  const dir = kitchen(parent, "undo-all", { ignore: ".claude/\n.omp/\n" });
  const before = { tree: tree(dir, SKIP), git: gitState(dir) };
  const { exit, seen } = await run(dir);
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
  assert.ok(fs.existsSync(path.join(dir, ".claude/settings.json")));
  assert.ok(fs.existsSync(path.join(dir, ".omp/extensions/house-rules.ts")));
  assert.ok(fs.existsSync(path.join(dir, ".omp/extensions/jstack-todos.ts")));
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

/** A git config value, or null when it isn't set. */
const config = (dir, key) => {
  try {
    return git(dir, "config", "--get", key);
  } catch {
    return null;
  }
};

test("PREP-6 a plated run comes back out whole: its commits, the gates and every file", async () => {
  const dir = kitchen(parent, "undo-plated");
  const before = { tree: tree(dir, SKIP), git: gitState(dir), head: git(dir, "rev-parse", "HEAD") };
  const { exit, seen } = await run(dir, { commit: true });
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed" || e.type === "line").slice(-8)));
  assert.equal(git(dir, "rev-list", "--count", `${before.head}..HEAD`), "3", "the board's, the first card's and step 12's");
  assert.equal(config(dir, "core.hooksPath"), "kitchen/git-hooks");

  // The plain face, as the chef runs it: what it took back and the next command, never "run prep again to retry".
  const r = await prep(oct, ["undo", "--plain", "--yes"], { cwd: dir });
  assert.equal(r.exit, 0, r.out + r.err);
  const done = r.out.split("\n").find((l) => l.startsWith("Done. "));
  assert.match(done, /took back its 3 commits \(\w{7}, \w{7}, \w{7}\), git's core\.hooksPath, the card key and the \d+ files it wrote\. /);
  assert.ok(done.endsWith("To set the kitchen up again: ../open-coding-tools/prep/prep"), done);
  assert.equal(git(dir, "rev-parse", "HEAD"), before.head);
  assert.equal(config(dir, "core.hooksPath"), null);
  assert.deepEqual(tree(dir, SKIP), before.tree);
  const after = gitState(dir).split("\n").filter((l) => !l.startsWith("!! .scratch/")).join("\n");
  assert.equal(after.trimEnd(), before.git.trimEnd());

  // Undone once: a second undo refuses, and says so without telling the chef to run prep.
  const again = await prep(oct, ["undo", "--plain", "--yes"], { cwd: dir });
  assert.equal(again.exit, 3);
  assert.match(again.out, /was undone at/);
  assert.doesNotMatch(again.out, /Run prep again/);
});

test("PREP-6 undo refuses a plated run once a commit sits on it, and changes nothing", async () => {
  const dir = kitchen(parent, "undo-built-on");
  await run(dir, { commit: true });
  const plated = git(dir, "rev-parse", "HEAD");
  git(dir, "commit", "-q", "--allow-empty", "--no-verify", "-m", "the chef's next commit");
  const before = { tree: tree(dir, SKIP), git: gitState(dir) };
  const u = scripted();
  assert.equal(await undo({ repo: dir }, u.events, null), 3);
  assert.equal(u.seen.find((e) => e.type === "failed").fix, `git log --oneline ${plated.slice(0, 7)}..HEAD`);
  assert.deepEqual(tree(dir, SKIP), before.tree);
  assert.equal(gitState(dir), before.git);
  assert.equal(config(dir, "core.hooksPath"), "kitchen/git-hooks");
});

test("off a terminal without --yes, prep names the command that was run", async () => {
  const dir = kitchen(parent, "undo-no-yes");
  const r = await prep(oct, ["undo", "--dry-run"], { cwd: dir });
  assert.equal(r.exit, 2);
  assert.match(r.err, /^prep: not a terminal: run prep undo --dry-run --plain --yes, or run it in a terminal$/m);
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
