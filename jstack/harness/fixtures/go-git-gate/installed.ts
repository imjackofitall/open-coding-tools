import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [checkout, ...extra] = process.argv.slice(2);
assert.ok(checkout && !extra.length, "usage: installed.ts KITCHEN_ROOT (disposable, synced and registered)");
const root = fs.realpathSync(checkout);
const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_PROJECT_DIR: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
delete env.JSTACK_NATIVE_DIR;
delete env.COOK_SLICE;
delete env.COOK_ORCH;
const run = (command: string, args: string[], input?: string) => {
  const r = spawnSync(command, args, { cwd: root, env, input, encoding: "utf8", timeout: 5000 });
  if (r.error) throw r.error;
  assert.notEqual(r.status, null, `${command} ${args.join(" ")}: ${r.signal}`);
  return r;
};
const expect = (r: { status: number | null; stdout: string; stderr: string }, code: number, reason?: RegExp) => {
  assert.equal(r.status, code, r.stdout + r.stderr);
  if (reason) assert.match(r.stderr, reason);
  return r.stdout;
};
const git = (...args: string[]) => expect(run("git", args), 0).trim();
const hook = (name: string, ...args: string[]) => run("git", ["hook", "run", name, ...args]);
const put = (rel: string, body: string, mode?: number) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode });
};
const settings = JSON.parse(fs.readFileSync(path.join(root, ".claude/settings.json"), "utf8"));
const claude = (event: string, gate: string, payload: unknown) => {
  const commands: string[] = settings.hooks[event].flatMap((entry: { hooks: { command: string }[] }) => entry.hooks.map(h => h.command));
  const command = commands.find(cmd => cmd.includes(`/kitchen/hooks/${gate}.sh`));
  assert.ok(command, `${event} must register ${gate}`);
  return run("/bin/sh", ["-c", command], typeof payload === "string" ? payload : JSON.stringify(payload));
};
const fix = (message: string) => ({ cwd: root, tool_name: "Bash", tool_input: { command: `git commit -m '${message}'` } });
const native = (name: string, args: string[], input?: string) => run(path.join(root, ".scratch/jstack-bin", name), args, input);

assert.equal(git("config", "core.hooksPath"), "kitchen/git-hooks");
const file = "hook-playback/policy.md";
const known = "# Requirement: PLAYBACK-1 Installed hook requirement\nStated\n";
const broken = "# Requirement: PLAYBACK-2 Installed hook requirement with a missing test\nRelied on: PLAYBACK-2 missing proof\n";
put(file, known);
git("add", "--", file);
put(file, broken);
expect(hook("pre-commit"), 0);
git("add", "--", file);
put(file, known);
const index = git("ls-files", "--stage", "--", file);
expect(hook("pre-commit"), 1, /PLAYBACK-2/);
assert.equal(git("ls-files", "--stage", "--", file), index);
assert.equal(fs.readFileSync(path.join(root, file), "utf8"), known);
git("add", "--", file);
git("-c", "user.name=Hook playback", "-c", "user.email=hook-playback@example.invalid", "commit", "-qm", "test: add playback requirement", "--", file);

const message = "hook-playback/message.txt";
put(message, "fix: restores PLAYBACK-1\n");
expect(hook("commit-msg", "--", message), 0);
put(message, "fix: restores UNKNOWN-991\n# PLAYBACK-1\n");
expect(hook("commit-msg", "--", message), 1, /no requirement ID/);
expect(claude("PreToolUse", "invariants-commit", fix("fix: restores PLAYBACK-1")), 0);
expect(claude("PreToolUse", "invariants-commit", fix("fix: restores UNKNOWN-991")), 2, /no requirement ID/);
const requirement = JSON.parse(expect(native("invariants", ["--json", "PLAYBACK-1"]), 0));
assert.equal(requirement.data.requirements[0].id, "PLAYBACK-1");
const baseline = path.join(root, "kitchen/invariants-baseline.json");
const before = fs.existsSync(baseline) ? fs.readFileSync(baseline, "utf8") : null;
const unknown = JSON.parse(expect(native("invariants", ["--json", "UNKNOWN-991"]), 2));
assert.equal(unknown.errors[0].code, "no-such-requirement");
expect(native("invariants", ["--tighten", "--bogus"]), 2, /unknown argument --bogus/);
assert.equal(fs.existsSync(baseline) ? fs.readFileSync(baseline, "utf8") : null, before);

assert.equal(JSON.parse(expect(claude("Stop", "status-claim", { last_assistant_message: "Tests passed." }), 0)).decision, "block");
assert.equal(expect(claude("Stop", "status-claim", { stop_hook_active: true, last_assistant_message: "Tests passed." }), 0), "");
expect(claude("Stop", "status-claim", '{}\n{}'), 2, /stdin must contain one JSON object/);
expect(native("tool-hooks", ["unregistered.sh"], "{}"), 2, /unknown hook/);
expect(native("git-gate", ["pre-commit", "unexpected"]), 2, /^usage: git-gate/);

const plan = ".plans/hook-playback/README.md";
put(plan, "---\ntitle: Hook playback\nprefix: PLAYBACK\nstatus: active\n---\n");
const card = ".plans/hook-playback/cards/PLAYBACK-1.md";
put(card, "not a card\n");
expect(claude("PostToolUse", "orders-check", { cwd: root, tool_name: "Write", tool_input: { file_path: card } }), 2, /card format/);
git("add", "--", plan, card);
expect(hook("pre-commit"), 1, /orders check fails on what this commit stages/);
assert.equal(fs.readFileSync(path.join(root, card), "utf8"), "not a card\n");

const sha = git("rev-parse", "HEAD");
const ref = `refs/heads/playback ${sha} refs/heads/playback ${"0".repeat(sha.length)}\n`;
const chain = ".git/hook-playback-chain";
put(`${chain}/pre-push`, '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > .git/hook-playback-args\ncat > .git/hook-playback-stdin\nexit 37\n', 0o755);
git("config", "jstack.hooks.chain", chain);
const push = (input: string) => {
  put("hook-playback/refs", input);
  return run("git", ["hook", "run", "--to-stdin=hook-playback/refs", "pre-push", "--", "origin", "target with spaces"]);
};
expect(push("malformed ref update\n"), 1, /invalid ref update/);
expect(push(`${ref}\0`), 1, /invalid ref update/);
assert.ok(!fs.existsSync(path.join(root, ".git/hook-playback-stdin")), "refusal never calls downstream");
expect(push(ref), 37);
assert.equal(fs.readFileSync(path.join(root, ".git/hook-playback-stdin"), "utf8"), ref);
assert.equal(fs.readFileSync(path.join(root, ".git/hook-playback-args"), "utf8"), "origin\ntarget with spaces\n");
assert.equal(git("rev-parse", "HEAD"), sha);

const worktree = fs.mkdtempSync(path.join(root, ".scratch/hook-playback-worktree."));
git("worktree", "add", "--quiet", "--detach", worktree, sha);
try {
  fs.cpSync(path.join(root, "kitchen/git-hooks"), path.join(worktree, "kitchen/git-hooks"), { recursive: true });
  fs.mkdirSync(path.join(worktree, "kitchen/hooks"), { recursive: true });
  fs.copyFileSync(path.join(root, "kitchen/hooks/_native"), path.join(worktree, "kitchen/hooks/_native"));
  assert.ok(!fs.existsSync(path.join(worktree, ".scratch/jstack-bin")));
  fs.writeFileSync(path.join(worktree, file), `${known}\nWorktree edit.\n`);
  git("-C", worktree, "add", "--", file);
  const linkedHook = () => run("git", ["-C", worktree, "hook", "run", "pre-commit"]);
  expect(linkedHook(), 0);
  const gate = path.join(root, ".scratch/jstack-bin/git-gate");
  fs.renameSync(gate, `${gate}.hidden`);
  try {
    expect(linkedHook(), 1, /git-gate is missing or not executable.*bash jstack\/harness\/go\/install\.sh/);
  } finally {
    fs.renameSync(`${gate}.hidden`, gate);
  }
} finally {
  git("worktree", "remove", "--force", worktree);
}
console.log("Installed Git and Claude hooks: staged content, Orders, requirement IDs, refusal without writes, Stop JSON and downstream stdin");
