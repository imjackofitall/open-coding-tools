import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { copyFixture } from "../../../prep/test/helpers.js";

const [source, kitchen, empty] = process.argv.slice(2);
const bin = path.join(kitchen, ".scratch/jstack-bin");
const jstack = path.join(bin, "jstack");
const run = (file: string, args: string[], code = 0, input?: string, cwd = kitchen) => {
  const p = spawnSync(file, args, { cwd, encoding: "utf8", input, timeout: 15_000 });
  assert.equal(p.status, code, `${file} ${args.join(" ")}\n${p.error ?? ""}\n${p.stdout}\n${p.stderr}`);
  return p;
};
const json = (args: string[], code = 0, input?: string, bin = jstack) => {
  const p = run(bin, [...args, "--json"], code, input);
  const value = JSON.parse(p.stdout);
  assert.equal(value.exit, code);
  assert.equal(value.ok, code === 0);
  return value;
};
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file));
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const sync = ["sync", "--from", path.join(source, "jstack"), "--to", kitchen];
const check = ["check", "--kitchen", kitchen];
const hook = (runtime: string) => ["hooks", "--kitchen", kitchen, "--runtime", runtime];
const lockPath = "kitchen/jstack.lock";
const worker = "kitchen/worker.md";
const copy = copyFixture(path.dirname(kitchen));
const apply = (args: string[], code = 0) => json(args, code, undefined, copy);

const dry = json([...sync, "--dry-run"]);
assert.ok(dry.data.added.includes("worker.md"));
assert.ok(!fs.existsSync(path.join(kitchen, "kitchen")));
assert.equal(json(sync, 3).errors[0].code, "checkout-approval-required");
assert.deepEqual(apply(sync).data.added, dry.data.added);
const lock = read(kitchen, lockPath);
const prior = read(kitchen, worker);
assert.deepEqual(prior, read(source, "jstack/worker.md"));
assert.equal(JSON.parse(lock.toString()).files["worker.md"], hash(prior));
assert.ok(Object.keys(JSON.parse(lock.toString()).files).every(name => !name.includes("jstack-bin")));
assert.deepEqual(json(check).data.drifted, []);

const altered = Buffer.concat([prior, Buffer.from("\nlocal edit\n")]);
fs.writeFileSync(path.join(kitchen, worker), altered);
assert.deepEqual(json(check, 3).data.drifted, [worker]);
assert.equal(apply(sync, 3).errors[0].code, "edited-in-place");
assert.deepEqual(read(kitchen, worker), altered);
assert.deepEqual(read(kitchen, lockPath), lock);
fs.writeFileSync(path.join(kitchen, worker), prior);
assert.equal(json(check).exit, 0);
console.log("sync/check: dry run, committed copy and prior hash; drift and no-write refusal");

const orders = json(["orders", "new", "--kitchen", kitchen], 0, "title: >-\n  Folded title\narea: studio\nowner: Ben\n");
assert.match(read(kitchen, orders.data.path).toString(), /title: Folded title/);
assert.match(run(jstack, ["orders", "check", "--kitchen", kitchen]).stdout, /1 card/);
const card = json(["card", "list", "--kitchen", kitchen]);
assert.deepEqual(card.data.cards.map((c: { title: string }) => c.title), ["Folded title"]);
const trail = path.join(kitchen, "trail.tsv");
run(jstack, ["trail", "append", trail, "--phase", "check", "--decision", "native", "--why", "parity", "--evidence", "fixture", "--result", "pass"]);
assert.equal(JSON.parse(run(jstack, ["trail", "show", trail, "--json"]).stdout)[0].decision, "native");
console.log("dispatch: native Orders, the YAML adapter, named Bun board and native trail");

execFileSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: kitchen });
assert.equal(json([...hook("git"), "--dry-run"]).data.chain, ".githooks");
assert.equal(execFileSync("git", ["config", "--get", "core.hooksPath"], { cwd: kitchen, encoding: "utf8" }).trim(), ".githooks");
assert.equal(json(hook("git"), 3).errors[0].code, "checkout-approval-required");
assert.equal(apply(hook("git")).data.hooksPath, "kitchen/git-hooks");
assert.equal(apply(hook("git")).data.changed, false);
assert.equal(json([...hook("claude-code"), "--dry-run"]).data.added.length, 11);
assert.ok(!fs.existsSync(path.join(kitchen, ".claude/settings.json")));
assert.equal(apply(hook("claude-code")).data.added.length, 11);
const settings = read(kitchen, ".claude/settings.json");
assert.equal(apply(hook("claude-code")).data.wired.length, 11);
assert.deepEqual(read(kitchen, ".claude/settings.json"), settings);
console.log("registration: Git chain retained; Claude settings merged once");

const head = run("git", ["rev-parse", "HEAD"]).stdout;
const planStatus = run("git", ["status", "--porcelain", "--", ".plans"]).stdout;
const refused = json(["orders", "new", "--kitchen", kitchen], 3, "title: Must be approved\narea: studio\nowner: Ben\n");
assert.match(refused.errors[0].message, /no owner key yet/);
assert.ok(!fs.existsSync(path.join(kitchen, ".plans/studio/cards/PS-2.md")));
assert.equal(run("git", ["rev-parse", "HEAD"]).stdout, head);
assert.equal(run("git", ["status", "--porcelain", "--", ".plans"]).stdout, planStatus);
console.log("native Orders respects the registered Git owner gate and rolls back a refusal");

for (const args of [["unknown-verb"], ["check"], ["hooks", "--kitchen", kitchen, "--runtime", "unsupported"], ["integrate", "--unexpected"]]) {
  assert.match(run(jstack, args, 2).stderr, /usage:|unknown/i);
}
assert.deepEqual(read(kitchen, lockPath), lock);
assert.deepEqual(read(kitchen, ".claude/settings.json"), settings);
for (const [entry, args] of [["cli/jstack.ts", ["check", "--kitchen", kitchen]], ["cli/jstack.ts", ["integrate", "--help"]]] as const) {
  const prepared = spawnSync(process.execPath, ["--no-install", "--no-env-file", path.join(kitchen, "kitchen", entry), ...args], {
    cwd: kitchen, encoding: "utf8", env: { ...process.env, JSTACK_NATIVE_DIR: empty },
  });
  assert.equal(prepared.status, 2, prepared.stderr);
  assert.match(prepared.stderr, /bash jstack\/harness\/go\/install\.sh/);
}
assert.equal(run(process.execPath, ["--no-install", "--no-env-file", path.join(kitchen, "kitchen/cli/jstack.ts"), ...check]).status, 0);
console.log("arguments and missing installs: fail closed; synced CLI delegates to its installed binary");
