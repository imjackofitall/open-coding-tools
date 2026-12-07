import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, git, kitchen, scripted, tree } from "./helpers.js";
import { states } from "../src/probes.js";

test("native removal revokes immediately and finishes after real Prep undo", async () => {
  const { parent, oct } = checkout(undefined, { approved: true });
  const dir = kitchen(parent);
  for (const owned of [".omp/skills", ".claude"]) {
    fs.mkdirSync(path.join(dir, owned), { recursive: true });
    fs.chmodSync(path.join(dir, owned), 0o750);
  }
  const before = tree(dir, [".git", ".scratch/prep"]);
  const gitPath = (name) => path.join(dir, ".git", name);
  fs.writeFileSync(gitPath("jstack-installation"), `${"4".repeat(64)}\n`);
  git(dir, "config", "--local", "core.hooksPath", "owner-hooks");
  git(dir, "config", "--local", "jstack.hooks.chain", "previous-chain");
  const exe = path.join(parent, "fixture-bin", "jstack");
  const remove = () => spawnSync(exe, ["fixture-remove", dir], { encoding: "utf8" });

  const { Run } = await import(path.join(oct, "jstack/prep/src/flow.js"));
  const { undo } = await import(path.join(oct, "jstack/prep/src/manifest.js"));
  const { events, seen } = scripted({ commit: false });
  const setup = new Run({}, events, { oct, cwd: dir });
  setup.mac = false;
  const previous = process.env.PREP_FIXTURE_ADOPTION;
  process.env.PREP_FIXTURE_ADOPTION = "1";
  try {
    assert.equal(await setup.go(), 0, JSON.stringify(seen.filter((event) => event.type === "failed")));
  } finally {
    if (previous === undefined) delete process.env.PREP_FIXTURE_ADOPTION;
    else process.env.PREP_FIXTURE_ADOPTION = previous;
  }
  assert.ok(fs.existsSync(gitPath("jstack-adoption.json")));
  assert.equal(git(dir, "config", "--local", "--get", "jstack.hooks.chain"), "owner-hooks");

  const pending = remove();
  assert.equal(pending.status, 3, pending.stderr);
  assert.match(pending.stderr, /approval revoked; run prep undo/);
  assert.ok(!fs.existsSync(gitPath("jstack-installation")));
  const cleanup = scripted();
  assert.equal(await undo({ repo: dir }, cleanup.events, null), 0,
    JSON.stringify(cleanup.seen.filter((event) => event.type === "failed")));
  const done = remove();
  assert.equal(done.status, 0, done.stderr);
  assert.ok(!fs.existsSync(gitPath("jstack-removal-pending")));
  assert.ok(!fs.existsSync(gitPath("jstack-adoption.json")));
  assert.equal(git(dir, "config", "--local", "--get", "core.hooksPath"), "owner-hooks");
  assert.equal(git(dir, "config", "--local", "--get", "jstack.hooks.chain"), "previous-chain");
  assert.deepEqual(tree(dir, [".git", ".scratch/prep"]), before);
  for (const owned of [".omp/skills", ".claude"]) {
    assert.equal(fs.statSync(path.join(dir, owned)).mode & 0o777, 0o750);
    assert.deepEqual(fs.readdirSync(path.join(dir, owned)), []);
  }
});

test("a running display is left alone even when its build is stale", () => {
  const facts = { running: true, built: true, keychain: true };
  const running = states(facts, true);
  assert.equal(running.build.state, "skip");
  assert.equal(running.key.state, "done");
  const stopped = states({ ...facts, running: false }, true);
  assert.equal(stopped.build.state, "update");
  assert.equal(stopped.key.state, "todo");
});
