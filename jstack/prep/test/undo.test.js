// Test 5: after a run, prep undo brings back git status and the tree; a file edited after the run is kept and
// named; a run that committed comes back out whole, its commits included, unless someone committed on top. The
// display steps (7 to 9) are off here (mac false): they need npm and a real build, which the fence test (4) covers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, git, gitState, kitchen, prep, scripted, tree } from "./helpers.js";

const { parent, oct } = checkout(undefined, { approved: true });
const { Run } = await import(path.join(oct, "jstack/prep/src/flow.js"));
const { undo } = await import(path.join(oct, "jstack/prep/src/manifest.js"));
const SKIP = [".git", ".scratch/prep"];
const extraSkill = path.join(oct, "jstack/skills/fixture-extra");
fs.cpSync(path.join(oct, "jstack/skills/fast-checks"), extraSkill, { recursive: true });
git(oct, "add", "--", "jstack/skills/fixture-extra");
git(oct, "commit", "-m", "Add another fixture skill");

async function run(dir, answers, onEvent) {
  const { events, seen } = scripted({ commit: false, ...answers });
  if (onEvent) events.on(onEvent);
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

test("undo keeps a retargeted managed link but takes out a dangling one it created", async () => {
  const dir = kitchen(parent, "undo-managed-links");
  const skill = (name) => path.join(dir, ".omp/skills", name);
  const user = skill("my-skill");
  const { exit, seen } = await run(dir, {}, (e) => {
    if (e.type === "step" && e.n === 5) fs.symlinkSync("my-original-target", user);
  });
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
  const managed = skill("fast-checks");
  fs.unlinkSync(managed);
  fs.symlinkSync("my-new-target", managed);
  fs.renameSync(extraSkill, path.join(parent, "moved-fixture-skill"));
  try {
    const u = scripted();
    assert.equal(await undo({ repo: dir }, u.events, null), 0);
    assert.ok(u.seen.some((e) => e.type === "note" && e.text === "keep .omp/skills/fast-checks: edited since the run"));
    assert.equal(fs.readlinkSync(managed), "my-new-target");
    assert.equal(fs.readlinkSync(user), "my-original-target");
    assert.throws(() => fs.readlinkSync(skill("fixture-extra")), { code: "ENOENT" });
  } finally {
    fs.renameSync(path.join(parent, "moved-fixture-skill"), extraSkill);
  }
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

test("undo after revocation restores local hook settings without overriding inherited or edited values", async () => {
  const home = path.join(parent, "inherited-git-home");
  fs.mkdirSync(home);
  const global = path.join(home, ".gitconfig");
  const old = process.env.GIT_CONFIG_GLOBAL;
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  process.env.GIT_CONFIG_GLOBAL = global;
  try {
    for (const edit of [false, true]) {
      const dir = kitchen(parent, `undo-layered-hooks-${edit}`);
      const marker = path.join(dir, ".git/jstack-installation");
      fs.writeFileSync(marker, `${"d".repeat(64)}\n`);
      git(dir, "config", "--file", global, "core.hooksPath", ".inherited-hooks");
      git(dir, "config", "--local", "jstack.hooks.chain", ".previous-chain");
      const { exit, seen } = await run(dir);
      assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
      assert.equal(git(dir, "config", "--local", "--get", "jstack.hooks.chain"), ".inherited-hooks");
      fs.renameSync(marker, path.join(dir, ".git/jstack-removal-pending"));
      const u = scripted();
      if (edit) u.events.on((e) => {
        if (e.type === "ask" && e.id === "undo") git(dir, "config", "--local", "jstack.hooks.chain", ".owner-edited-chain");
      });
      assert.equal(await undo({ repo: dir }, u.events, null), 0);
      assert.equal(git(dir, "config", "--get", "core.hooksPath"), ".inherited-hooks");
      assert.throws(() => git(dir, "config", "--local", "--get", "core.hooksPath"), { status: 1 });
      assert.equal(git(dir, "config", "--local", "--get", "jstack.hooks.chain"), edit ? ".owner-edited-chain" : ".previous-chain");
    }
  } finally {
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    if (old === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = old;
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

test("a kitchen receipt binds undo to its approval and does not mark a failed undo", async () => {
  const dir = kitchen(parent, "approval-main");
  const nonce = "0123456789abcdef".repeat(4);
  const marker = path.join(dir, ".git/jstack-installation");
  fs.writeFileSync(marker, `${nonce}\n`);
  const { exit, seen } = await run(dir);
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed")));
  const file = seen.find((e) => e.type === "end").run;
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  const { id, repo, route, approval } = read();
  assert.deepEqual({ id, repo, route, approval }, { id: path.basename(file, ".json"), repo: fs.realpathSync(dir), route: "kitchen", approval: nonce });

  fs.writeFileSync(marker, `${"f".repeat(64)}\n`);
  assert.equal(await undo({ repo: dir }, scripted().events, null), 3);
  assert.equal(read().undoneAt, undefined);
  fs.unlinkSync(marker);
  assert.equal(await undo({ repo: dir }, scripted().events, null), 3);
  const foreign = kitchen(parent, "copied-prep-receipt");
  const foreignRuns = path.join(foreign, ".scratch/prep/runs");
  fs.mkdirSync(foreignRuns, { recursive: true });
  fs.copyFileSync(file, path.join(foreignRuns, path.basename(file)));
  fs.writeFileSync(path.join(foreign, ".git/jstack-installation"), `${nonce}\n`);
  assert.equal(await undo({ repo: foreign }, scripted().events, null), 3);
  fs.writeFileSync(marker, `${nonce}\n`);

  // Locking the index makes undo's required removal of the board from the index fail.
  const indexLock = git(dir, "rev-parse", "--path-format=absolute", "--git-path", "index.lock");
  fs.closeSync(fs.openSync(indexLock, "wx"));
  try {
    assert.equal(await undo({ repo: dir }, scripted().events, null), 1);
    assert.equal(read().undoneAt, undefined);
  } finally {
    fs.unlinkSync(indexLock);
  }
});

test("an approval that changes after the run sheet leaves no active receipt or setup files", async () => {
  const dir = kitchen(parent, "approval-changed");
  const marker = path.join(dir, ".git/jstack-installation");
  fs.writeFileSync(marker, `${"a".repeat(64)}\n`);
  const before = tree(dir, SKIP);
  const { exit } = await run(dir, {}, (e) => {
    if (e.type === "sheet") fs.writeFileSync(marker, `${"b".repeat(64)}\n`);
  });
  assert.equal(exit, 3);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".scratch/prep/runs")), []);
  assert.deepEqual(tree(dir, SKIP), before);
});

test("revocation at the commit prompt stops plating without staging files", async () => {
  const dir = kitchen(parent, "approval-revoked-before-commit");
  const marker = path.join(dir, ".git/jstack-installation");
  fs.writeFileSync(marker, `${"e".repeat(64)}\n`);
  const firstHead = git(dir, "rev-parse", "HEAD");
  const { exit, seen } = await run(dir, { commit: true }, (e) => {
    if (e.type === "ask" && e.id === "commit") fs.renameSync(marker, path.join(dir, ".git/jstack-removal-pending"));
  });
  assert.equal(exit, 3);
  assert.equal(seen.find((e) => e.type === "failed").n, 12);
  assert.equal(git(dir, "rev-list", "--count", `${firstHead}..HEAD`), "2");
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
  assert.equal(await undo({ repo: dir }, scripted().events, null), 0);
  assert.equal(git(dir, "rev-parse", "HEAD"), firstHead);
});

test("a pre-existing login service is not offered for removal", { skip: process.platform !== "darwin" }, async () => {
  const dir = kitchen(parent, "owner-service");
  const home = path.join(parent, "service-home");
  const agents = path.join(home, "Library/LaunchAgents");
  fs.mkdirSync(agents, { recursive: true });
  const file = path.join(agents, "com.jstack.dash.owner-service.plist");
  fs.writeFileSync(file, "the owner's service");
  const r = await prep(oct, ["--dry-run", "--plain", "--yes"], { cwd: dir, env: { HOME: home } });
  assert.equal(r.exit, 0, r.out + r.err);
  assert.match(r.out, /Step 11: skipped, already on/);
  assert.doesNotMatch(r.out, /^login:|dash service remove/m);
  assert.equal(fs.readFileSync(file, "utf8"), "the owner's service");
});

test("Prep refuses to create a kitchen receipt in a linked worktree", async () => {
  const root = kitchen(parent, "linked-main");
  const dir = path.join(parent, "linked-kitchen");
  git(root, "worktree", "add", "-qb", "prep-fixture", dir);
  const before = gitState(dir);
  const { exit, seen } = await run(dir);
  assert.equal(exit, 3);
  assert.match(seen.find((e) => e.type === "failed").message, /main checkout/);
  assert.equal(gitState(dir), before);
  assert.equal(fs.existsSync(path.join(dir, ".scratch")), false);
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
  const marker = path.join(dir, ".git/jstack-installation");
  fs.writeFileSync(marker, `${"c".repeat(64)}\n`);
  const user = ".omp/skills/fixture-extra";
  fs.mkdirSync(path.join(dir, ".omp/skills"), { recursive: true });
  fs.symlinkSync("../../README.md", path.join(dir, user));
  git(dir, "add", "--", user);
  const before = { tree: tree(dir, SKIP), git: gitState(dir), head: git(dir, "rev-parse", "HEAD") };
  const { exit, seen } = await run(dir, { commit: true });
  assert.equal(exit, 0, JSON.stringify(seen.filter((e) => e.type === "failed" || e.type === "line").slice(-8)));
  assert.equal(git(dir, "rev-list", "--count", `${before.head}..HEAD`), "3", "the board's, the first card's and step 12's");
  assert.equal(config(dir, "core.hooksPath"), "kitchen/git-hooks");
  assert.match(git(dir, "ls-tree", "HEAD", "--", ".omp/skills/fast-checks"), /^120000 blob \w+\t/);
  assert.equal(git(dir, "ls-tree", "HEAD", "--", user), "");
  fs.renameSync(marker, path.join(dir, ".git/jstack-removal-pending"));

  // The plain face, as the chef runs it: what it took back and the next command, never "run prep again to retry".
  const r = await prep(oct, ["undo", "--plain", "--yes"], { cwd: dir });
  assert.equal(r.exit, 0, r.out + r.err);
  const done = r.out.split("\n").find((l) => l.startsWith("Done. "));
  assert.match(done, /took back its 3 commits \(\w{7}, \w{7}, \w{7}\), git's core\.hooksPath, the card key and the \d+ files it wrote\. /);
  assert.ok(done.endsWith("To set the kitchen up again: ../open-coding-tools/jstack/prep/prep"), done);
  assert.equal(git(dir, "rev-parse", "HEAD"), before.head);
  assert.equal(config(dir, "core.hooksPath"), null);
  assert.match(JSON.parse(fs.readFileSync(seen.find((e) => e.type === "end").run, "utf8")).undoneAt, /^\d{4}-/);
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

test("undo deletes the owner key only when the run made it", async () => {
  // security and jstack's owner-key helper are stubs that log each call; the chef's key is never touched. The
  // display steps are off here, so each manifest gets what step 9 records.
  const bin = path.join(parent, "stub-bin");
  const calls = path.join(parent, "security.log");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "security"), `#!/bin/sh\necho "$*" >> "${calls}"\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "owner-key"), `#!/bin/sh\necho "owner-key $*" >> "${calls}"\nexit 0\n`, { mode: 0o755 });
  const [PATH, helper] = [process.env.PATH, process.env.DASH_OWNER_KEY];
  process.env.PATH = `${bin}:${PATH}`;
  process.env.DASH_OWNER_KEY = path.join(bin, "owner-key");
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
      const deletes = log.split("\n").filter((l) => l.startsWith("owner-key remove"));
      assert.deepEqual(deletes, existed ? [] : [`owner-key remove --account ${m.kitchen}`]);
    }
  } finally {
    process.env.PATH = PATH;
    process.env.DASH_OWNER_KEY = helper;
  }
});

test.after(() => fs.rmSync(parent, { recursive: true, force: true }));
