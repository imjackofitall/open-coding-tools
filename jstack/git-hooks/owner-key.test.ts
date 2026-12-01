// An agent's proposal goes in without the owner key; what the chef decides does not. Run:
// node --test jstack/git-hooks/owner-key.test.ts
// A git repo from cli/fixtures/kitchen/ with core.hooksPath at this folder, as `jstack hooks --runtime git` sets it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import type { Action } from "../dashboard/core/cards/rules.ts";
import { Refused } from "../dashboard/core/cards/rules.ts";
import { change } from "../dashboard/core/cards/store.ts";

const HOOKS = fileURLToPath(new URL(".", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../cli/fixtures/kitchen/", import.meta.url));
const JSTACK = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));
const ben = { kind: "human" as const, name: "Ben" };
const cook = { kind: "agent" as const, name: "cook-1" };

test("an agent's idea card with suggested checks commits unsigned; Ready, Done, priority and accepted checks need the owner key", async (t) => {
  const k = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "owner-key-")));
  t.after(() => fs.rmSync(k, { recursive: true, force: true }));
  const git = (...args: string[]) => spawnSync("git", ["-C", k, ...args], { encoding: "utf8" });
  const head = () => git("rev-parse", "HEAD").stdout.trim();
  const signed = () => /^Card-Owner: /m.test(git("log", "-1", "--format=%B").stdout);
  fs.cpSync(FIXTURES, k, { recursive: true });
  fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n");
  git("init", "-q", "-b", "main");
  // No background maintenance writing into .git while the repo is removed.
  git("config", "maintenance.auto", "false");
  git("config", "gc.auto", "0");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "the kitchen");
  git("config", "core.hooksPath", HOOKS);
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);

  const checks = [1, 2, 3, 4, 5].flatMap((n) => ["--check", `check ${n}`, "--command", `npm test -- check-${n}`]);
  const r = spawnSync(process.execPath, [JSTACK, "card", "propose", "studio", "--title", "Sort the board", ...checks, "--agent", "exec-chef", "--kitchen", k, "--json"], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(git("log", "-1", "--format=%s").stdout.trim(), "card: PS-14 proposed");
  assert.equal(signed(), false);

  /** The chef's step: git's gate refuses it without the owner key and leaves no commit; with the key it lands signed. */
  const chefs = async (action: Action) => {
    const before = head();
    await assert.rejects(change(k, "PS-14", action, ben), (e: Error) => e instanceof Refused && /only the human does that/.test(e.message));
    assert.equal(head(), before);
    const c = await change(k, "PS-14", action, ben, { owner: seed });
    assert.equal(signed(), true);
    return c;
  };
  assert.deepEqual((await chefs({ do: "decide", suggestion: "s1", state: "accepted" })).acceptance.map((i) => i.id), ["a1"]);
  assert.equal((await chefs({ do: "priority", priority: "P1" })).priority, "P1");
  assert.equal((await chefs({ do: "move", to: "ready" })).status, "ready");
  // A cook takes, claims and hands back with no key.
  for (const a of [{ do: "move", to: "doing" }, { do: "claim", item: "a1", result: "pass", evidence: "npm test -- check-1" }, { do: "move", to: "review" }] as const) {
    await change(k, "PS-14", a, cook);
    assert.equal(signed(), false);
  }
  // A pass on a command check needs no key: its command proves it (VERIFY-1). Done still does.
  await change(k, "PS-14", { do: "verify", item: "a1", result: "pass" }, ben);
  assert.equal(signed(), false);
  assert.equal((await chefs({ do: "move", to: "done" })).status, "done");
  assert.equal(git("status", "--porcelain").stdout, "");
});
