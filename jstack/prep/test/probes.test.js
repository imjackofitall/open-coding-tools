// Test 2: fixture kitchens (fresh, synced, synced with an old lock, a copy edited in place, config present, built)
// give the expected state for each step.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { probeKitchen, states } from "../src/probes.js";
import { checkout, kitchen } from "./helpers.js";

const { parent } = checkout();
const J = "../open-coding-tools/jstack";
const node = (dir, ...args) => execFileSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
const sync = (dir) => node(dir, `${J}/cli/jstack.ts`, "sync", "--from", J, "--to", ".");
const hooks = (dir) => {
  node(dir, "kitchen/cli/jstack.ts", "hooks", "--kitchen", ".", "--runtime", "claude-code");
  node(dir, "kitchen/cli/jstack.ts", "hooks", "--kitchen", ".", "--runtime", "git");
};
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const probe = async (dir, mac = false) => {
  const f = await probeKitchen(dir, J, mac);
  return { f, s: states(f, mac) };
};
const pick = (s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.state]));

test("fresh: everything to do", async () => {
  const { f, s } = await probe(kitchen(parent, "fresh"));
  assert.equal(f.lock, null);
  assert.equal(f.kitchen, "fresh");
  assert.deepEqual(pick(s), { sync: "todo", team: "todo", board: "todo", gates: "todo", card: "todo", build: "skip", key: "skip", login: "skip" });
});

test("synced and wired: sync and gates done, the card to do", async () => {
  const dir = kitchen(parent, "synced");
  sync(dir);
  hooks(dir);
  const { s } = await probe(dir);
  assert.deepEqual(pick(s), { sync: "done", team: "todo", board: "todo", gates: "done", card: "todo", build: "skip", key: "skip", login: "skip" });
  execFileSync("git", ["-C", dir, "config", "--unset", "core.hooksPath"]);
  assert.equal((await probe(dir)).s.gates.state, "todo", "claude-code wired but not git: the gates still have work");
});

test("an old lock: sync is an update", async () => {
  const dir = kitchen(parent, "old");
  sync(dir);
  // The lock from before jstack shipped worker.md.
  const lock = JSON.parse(fs.readFileSync(path.join(dir, "kitchen/jstack.lock"), "utf8"));
  delete lock.files["worker.md"];
  fs.writeFileSync(path.join(dir, "kitchen/jstack.lock"), JSON.stringify(lock));
  fs.rmSync(path.join(dir, "kitchen/worker.md"));
  const { f, s } = await probe(dir);
  assert.deepEqual(f.sync.data.added, ["worker.md"]);
  assert.equal(s.sync.state, "update");
});

test("a copy edited in place: sync to do, with sync's refusal as why, and check refuses", async () => {
  const dir = kitchen(parent, "edited");
  sync(dir);
  fs.appendFileSync(path.join(dir, "kitchen/worker.md"), "a local edit\n");
  const { f, s } = await probe(dir);
  assert.equal(f.sync.errors[0].code, "edited-in-place");
  assert.equal(f.copies.ok, false);
  assert.equal(s.sync.state, "todo");
  assert.match(s.sync.why, /land the change in jstack/);
});

test("config present, .scratch/ and card locks ignored: the card is done", async () => {
  const dir = kitchen(parent, "card", { ignore: ".scratch/\n*.md.lock\n" });
  sync(dir);
  write(dir, "dashboard/dash.config.ts", "export default {};\n");
  const { s } = await probe(dir);
  assert.equal(s.card.state, "done");
  write(dir, ".gitignore", ".scratch/\n");
  const { f, s: s2 } = await probe(dir);
  assert.deepEqual([f.ignoredScratch, f.ignoredLocks, s2.card.state], [true, false, "todo"], "without the lock line the card still has work");
  write(dir, ".gitignore", "");
  assert.equal((await probe(dir)).s.card.state, "todo", "without the ignore line the card still has work");
});

test("built on macOS: build done, the display to start; built before a sync update: build is an update", async () => {
  const dir = kitchen(parent, "built", { ignore: ".scratch/\n*.md.lock\n" });
  sync(dir);
  hooks(dir);
  write(dir, "dashboard/dash.config.ts", "export default {};\n");
  write(dir, "dashboard/.next/BUILD_ID", "abc\n");
  let { f, s } = await probe(dir, true);
  assert.equal(f.running, false);
  assert.deepEqual(pick(s), { sync: "done", team: "todo", board: "todo", gates: "done", card: "done", build: "done", key: "todo" });
  fs.rmSync(path.join(dir, "kitchen/worker.md"));
  const lock = JSON.parse(fs.readFileSync(path.join(dir, "kitchen/jstack.lock"), "utf8"));
  delete lock.files["worker.md"];
  fs.writeFileSync(path.join(dir, "kitchen/jstack.lock"), JSON.stringify(lock));
  ({ s } = await probe(dir, true));
  assert.equal(s.build.state, "update");
});

// security and owner-key are stubs on the PATH for the mac probes: the chef's key is never asked for. owner-key exits
// 0: the owner key is there.
const bin = path.join(parent, "stub-bin");
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "security"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
fs.writeFileSync(path.join(bin, "owner-key"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;

test.after(() => fs.rmSync(parent, { recursive: true, force: true }));
