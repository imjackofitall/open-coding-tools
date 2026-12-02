// Tests for `jstack card verify` (VERIFY-1, VERIFY-2) and the executive chef's move to Done it opens (VERIFY-4).
// Run: bun test jstack/cli/verify.test.ts
// Each test makes a git repo from fixtures/kitchen/ with git's card gate on and an owner key the test never holds,
// so a write that needed the chef's key would be refused. PS-13 is in review: a cook claimed its checks, a taster
// passed the commit, and one file the first check needs is on that commit but gone from the working tree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Card, type Item, parseCard, serialiseCard } from "../dashboard/core/cards/card.ts";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";

const JSTACK = fileURLToPath(new URL("jstack.ts", import.meta.url));
const HOOKS = fileURLToPath(new URL("../git-hooks/", import.meta.url));
const FIXTURES = fileURLToPath(new URL("fixtures/kitchen/", import.meta.url));
const CARD = ".plans/studio/cards/PS-13.md";

let k: string;
const git = (...args: string[]) => spawnSync("git", ["-C", k, ...args], { encoding: "utf8" });
const read = (): Card => {
  const p = parseCard(fs.readFileSync(path.join(k, CARD), "utf8"), CARD);
  assert.ok(p.ok, p.ok ? "" : p.why);
  return p.card;
};
const item = (id: string) => read().acceptance.find((i) => i.id === id)!;
function card(...args: string[]) {
  const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", JSTACK, "card", ...args, "--kitchen", k, "--json"], { encoding: "utf8", timeout: 60_000 });
  const env = JSON.parse(p.stdout);
  assert.equal(env.exit, p.status, JSON.stringify(env));
  return env;
}
const claimed = (id: string, how: Item["how"], command: string | null): Item => ({
  id, text: `check ${id}`, how, command, ...(how === "look" ? { why: "only Ben can tell" } : {}),
  claim: { result: "pass", evidence: "npm test", by: "cook-1", at: "2026-12-01T10:00:00Z", note: null }, verified: null,
});
let landed: string;

/** PS-13 in review with these checks, committed with landed.txt; a taster's PASS names that commit. */
function kitchen(items: Item[]) {
  const p = parseCard(fs.readFileSync(path.join(k, CARD), "utf8"), CARD);
  assert.ok(p.ok);
  fs.writeFileSync(path.join(k, CARD), serialiseCard({ ...p.card, status: "review", agent: "cook-1", acceptance: items }));
  fs.writeFileSync(path.join(k, "landed.txt"), "on main\n");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "the kitchen");
  landed = git("rev-parse", "HEAD").stdout.trim();
  fs.mkdirSync(path.join(k, ".scratch/orchestration/lanes/taste-1"), { recursive: true });
  fs.writeFileSync(path.join(k, ".scratch/orchestration/lanes/taste-1/verdict.md"), `PASS ${landed.slice(0, 7)}\n\nall good\n`);
  // The working tree has moved on: only the commit has the file.
  fs.rmSync(path.join(k, "landed.txt"));
  git("config", "core.hooksPath", HOOKS);
}

beforeEach(() => {
  k = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "verify-")));
  fs.cpSync(FIXTURES, k, { recursive: true });
  fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n");
  fs.writeFileSync(path.join(k, ".gitignore"), ".scratch/\n");
  git("init", "-q", "-b", "main");
  for (const [key, v] of [["maintenance.auto", "false"], ["gc.auto", "0"], ["user.name", "Test"], ["user.email", "test@example.com"]]) git("config", key, v);
  writeOwnerPublic(k, publicOf(newSeed())!);
});
afterEach(() => fs.rmSync(k, { recursive: true, force: true }));

test("VERIFY-1 a command check whose command passes at a tasted landed commit is verified pass, signed as the agent", () => {
  kitchen([claimed("a1", "command", "test -f landed.txt"), claimed("a2", "look", null)]);
  const env = card("verify", "PS-13", "a1", "--agent", "taster-1");
  const body = git("log", "-1", "--format=%B").stdout;
  assert.deepEqual(
    [env.exit, item("a1").verified?.result, item("a1").verified?.by, item("a1").verified?.note, /^card: PS-13 verified a1: pass$/m.test(body), /^Card-(Owner|Chef):/m.test(body)],
    [0, "pass", "taster-1", `its command passed at ${landed.slice(0, 12)}, which a taster passed`, true, false],
  );
});

test("VERIFY-1 nothing is verified at a commit no taster passed, off main, by the cook who worked it, or on a look check", () => {
  kitchen([claimed("a1", "command", "test -f landed.txt"), claimed("a2", "look", null)]);
  const was = read();
  git("checkout", "-q", "-b", "side");
  git("commit", "-q", "--allow-empty", "--no-verify", "-m", "not landed");
  const side = git("rev-parse", "HEAD").stdout.trim();
  git("checkout", "-q", "main");
  const refused = [
    card("verify", "PS-13", "a1", "--agent", "taster-1", "--at", side),
    card("verify", "PS-13", "a1", "--agent", "cook-1"),
    card("verify", "PS-13", "a2", "--agent", "taster-1"),
  ].map((e) => [e.exit, e.errors[0]?.code]);
  fs.writeFileSync(path.join(k, ".scratch/orchestration/lanes/taste-1/verdict.md"), "ISSUES 1234567\n");
  const untasted = card("verify", "PS-13", "a1", "--agent", "taster-1");
  assert.deepEqual([[...refused, [untasted.exit, untasted.errors[0]?.code]], read()], [[[3, "not-landed"], [3, "self-verify"], [3, "refused"], [3, "untasted"]], was]);
});

test("VERIFY-2 a failing command leaves its check unverified, with its output as the reason", () => {
  kitchen([claimed("a1", "command", "test -f landed.txt"), claimed("a2", "command", "echo 'expected 3 lanes, got 2'; exit 1"), claimed("a3", "look", null)]);
  const env = card("verify", "PS-13", "--agent", "taster-1");
  const reason = `a2 stays unverified: its command failed at ${landed.slice(0, 12)}: expected 3 lanes, got 2`;
  assert.deepEqual(
    [env.exit, env.errors.map((e: { code: string; message: string }) => [e.code, e.message]), read().acceptance.map((i) => i.verified?.result ?? null), read().log.at(-1)?.text],
    [1, [["command-failed", reason]], ["pass", null, null], reason],
  );
});

test("VERIFY-4 the executive chef moves a card whose checks all passed to Done, and its undo puts it back", () => {
  kitchen([claimed("a1", "command", "test -f landed.txt"), claimed("a2", "command", "true")]);
  const early = card("move", "PS-13", "done", "--chef", "executive-chef");
  card("verify", "PS-13", "--agent", "taster-1");
  const done = card("move", "PS-13", "done", "--chef", "executive-chef");
  const moved = { status: read().status, body: git("log", "-1", "--format=%B").stdout };
  const undo = card("undo", git("rev-parse", "--short", "HEAD").stdout.trim(), "--chef", "executive-chef");
  assert.deepEqual(
    [early.exit, done.exit, moved.status, /^Card-By: executive-chef$/m.test(moved.body), undo.exit, read().status, read().acceptance.map((i) => i.verified?.by)],
    [3, 0, "done", true, 0, "review", ["taster-1", "taster-1"]],
  );
});
