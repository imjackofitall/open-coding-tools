// What would let a cook start on a card nobody marked Ready, or start one and leave the board saying otherwise:
// a gate that passes an Idea or unknown card, a take the chef's History never shows, or a taster that moves the
// card it serves. Each test copies the card fixtures (cli/fixtures/kitchen/) into a temp dir.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, take } from "./ready-gate.ts";

const FIXTURES = fileURLToPath(new URL("../cli/fixtures/kitchen/", import.meta.url));
let k: string;
const file = (id: string) => path.join(k, ".plans/studio/cards", `${id}.md`);
const text = (id: string) => fs.readFileSync(file(id), "utf8");
const git = (...a: string[]) => spawnSync("git", ["-C", k, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });

beforeEach(() => {
  k = fs.mkdtempSync(path.join(os.tmpdir(), "ready-gate-"));
  fs.cpSync(FIXTURES, k, { recursive: true });
});
afterEach(() => fs.rmSync(k, { recursive: true, force: true }));

test("READY-1 a Ready card starts and moves to Doing, the cook its agent", async () => {
  // A kitchen that keeps its cards in git: the take is its own card commit, which is what the History lists.
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "cards");
  const gate = await check(k, { card: "PS-13" }, "cook-1");
  assert.deepEqual(gate, { ok: true, says: 'PS-13 "Show who holds each card", in Ready: moves to Doing, taken by cook-1, as the cook starts' });
  assert.equal(await take(k, { card: "PS-13" }, "cook-1"), "PS-13: took the card");
  assert.match(text("PS-13"), /\nstatus: doing\n[\s\S]*\nagent: cook-1\n/);
  assert.match(git("log", "-1", "--format=%s").stdout, /^card: PS-13 took the card/);
  assert.equal(git("status", "--porcelain").stdout, "");
});

test("READY-1 an Idea card is refused with its title and lane, and stays in Idea", async () => {
  fs.writeFileSync(file("PS-13"), text("PS-13").replace("status: ready", "status: idea"));
  const was = text("PS-13");
  const gate = await check(k, { card: "PS-13" }, "cook-1");
  assert.equal(gate.ok, false);
  assert.match(gate.ok ? "" : gate.why, /^PS-13 "Show who holds each card" is in Idea, not Ready: the chef moves it to Ready.*card move PS-13 ready --chef <name>.*card list --ready/);
  assert.equal(text("PS-13"), was);
});

test("READY-1 an unknown card is refused", async () => {
  const gate = await check(k, { card: "PS-99" }, "cook-1");
  assert.equal(gate.ok, false);
  assert.match(gate.ok ? "" : gate.why, /^--card PS-99: no card PS-99 under \.plans\/\*\/cards\/\n {2}fix: .*card list/);
});

test("READY-1 a cook that names no card is refused", async () => {
  const none = await check(k, {}, "cook-1");
  assert.match(none.ok ? "" : none.why, /^no card named: .*--card <ID>.*--serves <ID>/);
  // A card already being worked is a taster's to serve, never a second cook's to take.
  const worked = await check(k, { card: "PS-12" }, "cook-1");
  assert.match(worked.ok ? "" : worked.why, /^PS-12 "Board: open it fast" is in Review, worked by .*--serves PS-12/);
});

test("READY-1 a taster names the card it serves, in Doing or Review, and nothing moves", async () => {
  const was = text("PS-12");
  assert.deepEqual(await check(k, { serves: "PS-12" }, "taster-1"), { ok: true, says: 'PS-12 "Board: open it fast", in Review: served, moved nowhere' });
  assert.equal(await take(k, { serves: "PS-12" }, "taster-1"), "PS-12: served, moved nowhere");
  assert.equal(text("PS-12"), was);
  // A Ready card is a cook's to take, not a taster's to serve.
  const ready = await check(k, { serves: "PS-13" }, "taster-1");
  assert.match(ready.ok ? "" : ready.why, /^PS-13 "Show who holds each card" is in Ready: a taster serves a card being worked/);
});
