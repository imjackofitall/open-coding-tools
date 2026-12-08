// Tests for the Git gates and the card commits they check (core/cards/proof.ts). Run: bun test jstack/git-hooks/
// Each test makes a git repo from cli/fixtures/kitchen/ with core.hooksPath at this folder, as `jstack hooks
// --runtime git` sets it, and commits the way an agent or the display does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitCard, newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import { Refused } from "../dashboard/core/cards/rules.ts";
import { change, loadCard } from "../dashboard/core/cards/store.ts";

const HOOKS = fileURLToPath(new URL(".", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../cli/fixtures/kitchen/", import.meta.url));
const JSTACK = fileURLToPath(new URL("../cli/jstack.ts", import.meta.url));
const CARD = ".plans/studio/cards/PS-13.md";
const ben = { kind: "human" as const, name: "Ben" };

let k: string;
const git = (...args: string[]) => spawnSync("git", ["-C", k, ...args], { encoding: "utf8" });
const head = () => git("rev-parse", "HEAD").stdout.trim();
const subject = () => git("log", "-1", "--format=%s").stdout.trim();
const text = () => fs.readFileSync(path.join(k, CARD), "utf8");

beforeEach(() => {
  k = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gate-")));
  fs.cpSync(FIXTURES, k, { recursive: true });
  // PS-13 waits as an idea, so moving it to ready is the human's next step. Its area has the README orders wants.
  fs.writeFileSync(path.join(k, ".plans/studio/README.md"), "---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n");
  fs.writeFileSync(path.join(k, CARD), text().replace("status: ready", "status: idea"));
  git("init", "-q", "-b", "main");
  // Every commit starts a detached `git maintenance run --auto`, which can still be writing into .git while
  // afterEach removes the repo (ENOTEMPTY). These repos are thrown away, so they never need it.
  git("config", "maintenance.auto", "false");
  git("config", "gc.auto", "0");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "the kitchen");
  git("config", "core.hooksPath", HOOKS);
});
afterEach(() => fs.rmSync(k, { recursive: true, force: true }));

/** Commits the working tree as an agent would by hand. */
function commitByHand(message: string) {
  git("add", "-A");
  return git("commit", "-q", "-m", message);
}

test("GATE-8 a card edited by hand is refused at commit", () => {
  const before = head();
  fs.writeFileSync(path.join(k, CARD), text().replace("status: idea", "status: ready"));
  const r = commitByHand("move PS-13 to ready");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /PS-13\.md was changed by hand/);
  assert.equal(head(), before);
});

test("GATE-8 a move to ready without the owner key is refused", async () => {
  writeOwnerPublic(k, publicOf(newSeed())!);
  const before = [head(), text()];
  // An agent that calls the card library as a human gets the card key's proof, but not the owner's signature.
  await assert.rejects(change(k, "PS-13", { do: "move", to: "ready" }, ben), (e: Error) => e instanceof Refused && /only the human does that/.test(e.message));
  assert.deepEqual([head(), text()], before);
});

test("GATE-8 approval needs owner proof even when the idea remains in the same lane and ownership", async () => {
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  const { owner } = await loadCard(k, "PS-13");
  const before = [head(), text()];
  await assert.rejects(change(k, "PS-13", { do: "approve" }, { kind: "human", name: owner }), /changes whether the idea is approved/);
  assert.deepEqual([head(), text()], before);
});

test("GATE-8 the human's move with the owner key goes through", async () => {
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  await change(k, "PS-13", { do: "move", to: "ready" }, ben, { owner: seed });
  assert.equal(subject(), "card: PS-13 moved to ready");
  assert.equal(git("status", "--porcelain").stdout, "");
});

test("GATE-8 an agent's take through jstack card goes through", async () => {
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  await change(k, "PS-13", { do: "move", to: "ready" }, ben, { owner: seed });
  const r = spawnSync(process.execPath, [JSTACK, "card", "take", "PS-13", "--agent", "cook-1", "--kitchen", k, "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(subject(), "card: PS-13 took the card");
  assert.equal(git("status", "--porcelain").stdout, "");
});

test("GATE-8 an agent's proposed idea goes through, and the same card as ready or with a priority does not", async () => {
  writeOwnerPublic(k, publicOf(newSeed())!);
  const r = spawnSync(process.execPath, [JSTACK, "card", "propose", "studio", "--title", "Sort the board by priority", "--body", "The chef asked.", "--agent", "exec-chef", "--kitchen", k, "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(subject(), "card: PS-14 proposed");
  assert.equal(git("status", "--porcelain").stdout, "");
  // The same card, made by the card library's commit but with what only the chef decides, and no owner signature.
  // The ready one carries PS-13's acceptance item, so the orders check passes it and only the owner key is missing.
  const idea = fs.readFileSync(path.join(k, ".plans/studio/cards/PS-14.md"), "utf8").replaceAll("PS-14", "PS-15");
  const items = /\nacceptance:\n[\s\S]*?(?=\nsuggestions:)/.exec(text())![0];
  const rel = ".plans/studio/cards/PS-15.md";
  for (const made of [idea.replace("status: idea", "status: ready").replace("\nacceptance: []", items), idea.replace("priority: null", "priority: P1")]) {
    assert.notEqual(made, idea);
    fs.writeFileSync(path.join(k, rel), made);
    await assert.rejects(commitCard(k, rel, "card: PS-15 proposed"), (e: Error) => e instanceof Refused && /only the human does that/.test(e.message));
    fs.rmSync(path.join(k, rel));
  }
  assert.equal(subject(), "card: PS-14 proposed");
});

/** An agent's set of suggested checks: five, the first named, each proved by a command (CARD-7: no look check here,
 *  since PS-13 already has one). */
const five = (first: string) => [first, "check 2", "check 3", "check 4", "check 5"].flatMap((t, n) => ["--check", t, "--command", `npm test -- check-${n + 1}`]);

test("GATE-8 a proposal's suggested checks go in unsigned; accepting one needs the owner key, and Ready needs one accepted", async () => {
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  const argv = ["card", "propose", "studio", "--title", "Sort the board", ...five("The board sorts by priority"), "--agent", "exec-chef", "--kitchen", k, "--json"];
  const r = spawnSync(process.execPath, [JSTACK, ...argv], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(subject(), "card: PS-14 proposed");
  assert.doesNotMatch(git("log", "-1", "--format=%B").stdout, /^Card-Owner:/m);
  // A suggested check is not an acceptance item: the card cannot go Ready on it.
  await assert.rejects(change(k, "PS-14", { do: "move", to: "ready" }, ben, { owner: seed }), /needs at least one acceptance item/);
  const before = head();
  await assert.rejects(change(k, "PS-14", { do: "decide", suggestion: "s1", state: "accepted" }, ben), (e: Error) => e instanceof Refused && /only the human does that/.test(e.message));
  assert.equal(head(), before);
  const c = await change(k, "PS-14", { do: "decide", suggestion: "s1", state: "accepted" }, ben, { owner: seed });
  assert.deepEqual([subject(), c.acceptance.map((i) => i.text)], ["card: PS-14 accepted s1 as a1", ["The board sorts by priority"]]);
  assert.equal((await change(k, "PS-14", { do: "move", to: "ready" }, ben, { owner: seed })).status, "ready");
});

test("GATE-8 an agent's checks suggested on an idea card go in unsigned; accepting one needs the owner key", async () => {
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  const argv = ["card", "suggest", "PS-13", ...five("An idle card shows nobody"), "--agent", "exec-chef", "--kitchen", k, "--json"];
  const r = spawnSync(process.execPath, [JSTACK, ...argv], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(subject(), "card: PS-13 suggested checks s1, s2, s3, s4, s5");
  assert.doesNotMatch(git("log", "-1", "--format=%B").stdout, /^Card-Owner:/m);
  const before = head();
  await assert.rejects(change(k, "PS-13", { do: "decide", suggestion: "s1", state: "accepted" }, ben), (e: Error) => e instanceof Refused && /only the human does that/.test(e.message));
  assert.equal(head(), before);
  const c = await change(k, "PS-13", { do: "decide", suggestion: "s1", state: "accepted" }, ben, { owner: seed });
  // The new check goes before PS-13's look check, which stays last and takes the next id (CARD-7).
  assert.deepEqual([subject(), c.acceptance.map((i) => `${i.id} ${i.text}`)], ["card: PS-13 accepted s1 as a2; renumbered a1 as a3", ["a2 An idle card shows nobody", "a3 A taken card shows its agent's name"]]);
});

test("CARD-1 a write lands as one commit of the card, with its proof", async () => {
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  fs.writeFileSync(path.join(k, "notes.md"), "a human's other work, staged\n");
  git("add", "notes.md");
  const before = head();
  await change(k, "PS-13", { do: "log", text: "Looked at it" }, ben, { owner: seed });
  assert.equal(git("rev-list", "--count", `${before}..HEAD`).stdout.trim(), "1");
  assert.equal(git("show", "--format=", "--name-only", "HEAD").stdout.trim(), CARD);
  assert.match(git("log", "-1", "--format=%B").stdout, /^Card-Write: [0-9a-f]+ [0-9a-f]+ [0-9a-f]{64} \.plans\/studio\/cards\/PS-13\.md$/m);
  assert.match(git("log", "-1", "--format=%B").stdout, /^Card-Owner: [0-9a-f]+ [0-9a-f]+ [0-9a-f]{128} \.plans\/studio\/cards\/PS-13\.md$/m);
  // The other staged work is still staged, and not in the card's commit.
  assert.equal(git("diff", "--cached", "--name-only").stdout.trim(), "notes.md");
});

test("CARD-1 approval and editing title and words each land as one signed commit", async () => {
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  const r = spawnSync(process.execPath, [JSTACK, "card", "suggest", "PS-13", ...five("An idle card shows nobody"), "--agent", "exec-chef", "--kitchen", k, "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  let before = head();
  const c = await change(k, "PS-13", { do: "approve" }, ben, { owner: seed });
  assert.equal(git("rev-list", "--count", `${before}..HEAD`).stdout.trim(), "1");
  assert.equal(subject(), "card: PS-13 approved the idea");
  assert.match(git("log", "-1", "--format=%B").stdout, /^Card-Owner: /m);
  assert.equal(c.status, "idea");
  assert.equal(c.suggestions.filter((s) => s.state === "open").length, 5);
  before = head();
  await change(k, "PS-13", [{ do: "edit", field: "title", was: c.title, to: "A new title" }, { do: "edit", field: "body", was: c.body, to: "New words.\n" }], ben, { owner: seed });
  assert.equal(git("rev-list", "--count", `${before}..HEAD`).stdout.trim(), "1");
  assert.equal(subject(), `card: PS-13 edited the title from “${c.title}” to “A new title”; edited the words`);
  assert.equal(git("status", "--porcelain").stdout, "");
});

test("CARD-5 an executive chef's merge is one signed commit, and its undo puts both cards back", () => {
  writeOwnerPublic(k, publicOf(newSeed())!);
  const card = (...argv: string[]) => spawnSync(process.execPath, [JSTACK, "card", ...argv, "--kitchen", k, "--json"], { encoding: "utf8" });
  const both = () => [".plans/studio/cards/PS-12.md", CARD].map((rel) => fs.readFileSync(path.join(k, rel), "utf8"));
  // CARD-7: one look check a card, so the merge waits until the executive chef gives PS-12's a command.
  assert.match(card("merge", "PS-13", "PS-12", "--chef", "executive-chef").stdout, /at most one look check a card/);
  const e = card("edit", "PS-12", "--check", "a2", "--how", "test", "--command", "npm test -- lanes", "--chef", "executive-chef");
  assert.equal(e.status, 0, e.stdout + e.stderr);
  assert.equal(subject(), "card: PS-12 changed how a2 is checked from a look to `npm test -- lanes`");
  const was = both();
  // A cook has no such verb: without --chef it is a usage error, and nothing changes.
  assert.equal(card("merge", "PS-13", "PS-12").status, 2);
  let before = head();
  const r = card("merge", "PS-13", "PS-12", "--chef", "executive-chef");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(git("rev-list", "--count", `${before}..HEAD`).stdout.trim(), "1");
  assert.equal(git("show", "--format=", "--name-only", "HEAD").stdout.trim().split("\n").sort().join(" "), `.plans/studio/cards/PS-12.md ${CARD}`);
  assert.equal(subject(), "card: PS-13 merged PS-12 into it; renumbered a1 as a4; PS-12 archived; merged into PS-13");
  assert.match(git("log", "-1", "--format=%B").stdout, /^Card-By: executive-chef$/m);
  assert.match(text(), /## From PS-12: Board: open it fast/);
  // Undo, by the executive chef here (the board's History does it with the owner key): one commit, both back.
  const merged = head();
  before = merged;
  const u = card("undo", merged.slice(0, 7), "--chef", "executive-chef");
  assert.equal(u.status, 0, u.stdout + u.stderr);
  assert.equal(git("rev-list", "--count", `${before}..HEAD`).stdout.trim(), "1");
  assert.match(subject(), new RegExp(`^card: PS-12, PS-13 undid ${merged.slice(0, 7)} \\(PS-13 merged PS-12 into it`));
  const [ps12, ps13] = both().map((t) => t.replace(/\nupdated: .*\n/, "\n").replace(/\nlog:[\s\S]*?\n---/, "\n---"));
  const [w12, w13] = was.map((t) => t.replace(/\nupdated: .*\n/, "\n").replace(/\nlog:[\s\S]*?\n---/, "\n---"));
  assert.deepEqual([ps12, ps13], [w12, w13]);
  assert.equal(git("status", "--porcelain").stdout, "");
});

test("CARD-1 a refused commit puts the card back", async () => {
  // No owner key in this clone at all: the human-only move cannot be signed, so git refuses it.
  const before = [head(), text()];
  await assert.rejects(change(k, "PS-13", { do: "move", to: "ready" }, ben), /git refused to commit/);
  assert.deepEqual([head(), text()], before);
  assert.equal(git("status", "--porcelain").stdout, "");
});

test("CARD-1 a card with uncommitted edits is refused", async () => {
  fs.writeFileSync(path.join(k, CARD), text().replace("status: idea", "status: ready"));
  await assert.rejects(change(k, "PS-13", { do: "log", text: "Hi" }, ben, { owner: newSeed() }), (e: Error) => e instanceof Refused && /edits nobody committed/.test(e.message));
});

test("a card is never deleted, and a fix commit names its requirement", () => {
  git("rm", "-q", CARD);
  let r = git("commit", "-q", "-m", "drop PS-13");
  assert.match(r.stderr, /A card is never deleted/);
  git("reset", "-q", "HEAD", "--", CARD);
  git("checkout", "--", CARD);
  fs.writeFileSync(path.join(k, "notes.md"), "x\n");
  git("add", "notes.md");
  r = git("commit", "-q", "-m", "fix(notes): retry it");
  assert.match(r.stderr, /names no requirement ID/);
  r = git("commit", "-q", "-m", "fix(notes): restores GATE-8");
  assert.equal(r.status, 0, r.stderr);
});

test("GATE-9 only what is staged decides the invariants check", () => {
  // Another cook's unfinished work: a requirement whose test does not exist yet, untracked.
  fs.writeFileSync(path.join(k, "wip.ts"), "// Requirement: WIP-1 Half done\n// Relied on: WIP-1 a test nobody wrote yet\n");
  fs.writeFileSync(path.join(k, "notes.md"), "clean\n");
  git("add", "notes.md");
  let r = git("commit", "-q", "-m", "notes");
  assert.equal(r.status, 0, r.stderr);
  git("add", "wip.ts");
  const before = head();
  r = git("commit", "-q", "-m", "wip");
  assert.match(r.stderr, /invariants check fails on what this commit stages[\s\S]*WIP-1/);
  assert.equal(head(), before);
});

test("GATE-10 the gate copies the commit into a folder Spotlight never indexes", () => {
  // Its own temp folder, so what the gate leaves there is all that is there.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gate-tmp-"));
  try {
    fs.writeFileSync(path.join(k, "notes.md"), "clean\n");
    git("add", "notes.md");
    const r = spawnSync("git", ["-C", k, "commit", "-q", "-m", "notes"], { encoding: "utf8", env: { ...process.env, TMPDIR: tmp } });
    assert.equal(r.status, 0, r.stderr);
    // The copy is gone; only its unindexed parent stays.
    assert.deepEqual(fs.readdirSync(tmp, { recursive: true }), ["jstack-gate.noindex"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** A bare remote, inside .git so it is never in the tree, holding main as it is now; and a kitchen.config, never
 *  committed, that keeps .plans/, work/ and itself private. Commits made here skip the commit gates: only the push is tested. */
function remote(): string {
  const bare = path.join(k, ".git", "remote.git");
  spawnSync("git", ["init", "-q", "--bare", bare]);
  git("remote", "add", "origin", bare);
  git("push", "-q", "--no-verify", "origin", "main");
  fs.writeFileSync(path.join(k, "kitchen.config"), '[paths.shared]\ntrail = ".plans/trail"\n\n[paths]\nprivate = [".plans/", "work/", "kitchen.config"]\n');
  fs.appendFileSync(path.join(k, ".git/info/exclude"), "kitchen.config\n");
  return bare;
}
const commitAll = (message: string) => {
  git("add", "-A");
  return git("commit", "-q", "--no-verify", "-m", message);
};
const short = () => git("rev-parse", "--short", "HEAD").stdout.trim();
const remoteMain = (bare: string) => spawnSync("git", ["-C", bare, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();

test("GATE-11 a push that adds a private path is refused, naming the path and the commit", () => {
  const bare = remote();
  const before = remoteMain(bare);
  fs.mkdirSync(path.join(k, ".plans/trail"), { recursive: true });
  fs.writeFileSync(path.join(k, ".plans/trail/o.tsv"), "a row\n");
  fs.writeFileSync(path.join(k, "notes.md"), "public\n");
  commitAll("the trail");
  const trail = short();
  git("add", "-f", "kitchen.config");
  git("commit", "-q", "--no-verify", "-m", "the config");
  const config = short();
  // A folder whose name only starts like a private one is not private.
  fs.mkdirSync(path.join(k, "workshop"));
  fs.writeFileSync(path.join(k, "workshop/a.md"), "public\n");
  commitAll("the workshop");
  const r = git("push", "origin", "main");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Push refused by jstack's pre-push gate/);
  assert.match(r.stderr, new RegExp(`\\.plans/trail/o\\.tsv, added by ${trail} the trail`));
  assert.match(r.stderr, new RegExp(`kitchen\\.config, added by ${config} the config`));
  assert.doesNotMatch(r.stderr, /notes\.md|workshop/);
  assert.equal(remoteMain(bare), before);
});

test("GATE-11 a push that deletes a private path or touches none goes through", () => {
  const bare = remote();
  // A private file that reached the remote before the gate: taking it out must push.
  fs.mkdirSync(path.join(k, "work"));
  fs.writeFileSync(path.join(k, "work/old.md"), "leaked\n");
  commitAll("leaked");
  git("push", "-q", "--no-verify", "origin", "main");
  git("rm", "-q", "work/old.md");
  fs.writeFileSync(path.join(k, "notes.md"), "public\n");
  commitAll("take the leak out");
  // The kitchen's own pre-push still runs after jstack's, with git's ref lines.
  const own = path.join(k, ".git/hooks/pre-push");
  fs.writeFileSync(own, `#!/bin/sh\ncat > "${path.join(k, ".git", "own-pre-push")}"\n`, { mode: 0o755 });
  const r = git("push", "origin", "main");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(remoteMain(bare), head());
  assert.match(fs.readFileSync(path.join(k, ".git", "own-pre-push"), "utf8"), new RegExp(`^refs/heads/main ${head()} refs/heads/main [0-9a-f]{40}\\n$`));
});

test("GATE-11 a push from a station or worktree is checked against the main checkout's kitchen.config", () => {
  // The worktree's own kitchen.config is tracked and older: it predates [paths] private.
  fs.writeFileSync(path.join(k, "kitchen.config"), '[paths.shared]\ntrail = ".plans/trail"\n');
  commitAll("the old config");
  const bare = remote();
  const before = remoteMain(bare);
  const wt = `${k}-wt`;
  try {
    git("worktree", "add", "-q", "-b", "w", wt, "main");
    const inWt = (...args: string[]) => spawnSync("git", ["-C", wt, ...args], { encoding: "utf8" });
    fs.mkdirSync(path.join(wt, "work"));
    fs.writeFileSync(path.join(wt, "work/x.md"), "secret\n");
    inWt("add", "work/x.md");
    inWt("commit", "-q", "--no-verify", "-m", "add work/x");
    const x = inWt("rev-parse", "--short", "HEAD").stdout.trim();
    const r = inWt("push", "origin", "w:main");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`work/x\\.md, added by ${x} add work/x`));
    assert.equal(remoteMain(bare), before);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("GATE-12 a push holding a commit by an email [git] emails doesn't list is refused, naming the commit and email", () => {
  const bare = remote();
  fs.appendFileSync(path.join(k, "kitchen.config"), '\n[git]\nemails = ["test@example.com"]\n');
  const before = remoteMain(bare);
  fs.writeFileSync(path.join(k, "a.md"), "mine\n");
  commitAll("mine");
  // Committed by the kitchen's email, but written under the other one: the author counts too.
  fs.writeFileSync(path.join(k, "b.md"), "theirs\n");
  git("add", "-A");
  git("commit", "-q", "--no-verify", "--author", "Other <me@work.example>", "-m", "theirs");
  const theirs = short();
  const r = git("push", "origin", "main");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`${theirs} theirs, by me@work\\.example`));
  assert.doesNotMatch(r.stderr, / mine,/);
  assert.equal(remoteMain(bare), before);
  // Rewritten under the kitchen's email, the same work pushes.
  git("commit", "-q", "--amend", "--no-verify", "--reset-author", "--no-edit");
  const ok = git("push", "origin", "main");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(remoteMain(bare), head());
});

const cookGit = (dir: string, ...args: string[]) =>
  spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, COOK_SLICE: "G1", COOK_ORCH: path.join(k, ".scratch/orchestration") },
  });

function cookStation() {
  const dir = path.join(k, ".stations", "G1");
  const brief = path.join(k, ".scratch/orchestration/sent/G1.md");
  fs.mkdirSync(path.dirname(brief), { recursive: true });
  fs.writeFileSync(brief, "Owns: notes.md, allowed/ (the fixtures). Changes stay there.\n");
  const made = git("worktree", "add", "-qb", "slice/G1", dir, "main");
  assert.equal(made.status, 0, made.stderr);
  return dir;
}

const cookTip = () => git("rev-parse", "refs/heads/slice/G1").stdout.trim();

test("STATION-GATE-1 a cook cannot commit on main", () => {
  cookStation();
  const refs = [head(), cookTip()];
  fs.writeFileSync(path.join(k, "notes.md"), "clean\n");
  git("add", "notes.md");
  const r = cookGit(k, "commit", "-qm", "notes");
  assert.match(r.stderr, /STATION-GATE-1.*refs\/heads\/main.*slice\/G1/);
  assert.deepEqual([head(), cookTip()], refs);
});

test("STATION-GATE-1 a station cannot commit an undeclared path", () => {
  const dir = cookStation();
  const refs = [head(), cookTip()];
  fs.writeFileSync(path.join(dir, "notes.md"), "clean\n");
  fs.writeFileSync(path.join(dir, "allowed-other.md"), "outside the owned folder\n");
  git("-C", dir, "add", "notes.md", "allowed-other.md");
  // The station still has a role when the launching shell's environment is absent.
  const r = git("-C", dir, "commit", "-qm", "notes");
  assert.match(r.stderr, /STATION-GATE-1.*allowed-other\.md.*Owns:/);
  assert.deepEqual([head(), cookTip()], refs);
});

test("STATION-GATE-2 a cook may commit its staged paths while unrelated edits remain unstaged", () => {
  fs.writeFileSync(path.join(k, "other.md"), "the version on main\n");
  assert.equal(commitAll("seed other.md").status, 0);
  const dir = cookStation();
  const main = head();
  fs.mkdirSync(path.join(dir, "allowed"));
  fs.writeFileSync(path.join(dir, "allowed/check.md"), "clean\n");
  fs.writeFileSync(path.join(dir, "other.md"), "unrelated work\n");
  git("-C", dir, "add", "allowed/check.md");
  const r = cookGit(dir, "commit", "-qm", "notes");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([
    git("diff", "--name-only", main, cookTip()).stdout.trim(),
    git("-C", dir, "diff", "--name-only").stdout.trim(),
    head(),
  ], ["allowed/check.md", "other.md", main]);
});

test("STATION-GATE-3 a cook cannot push its station commit", () => {
  const bare = remote();
  const before = remoteMain(bare);
  const dir = cookStation();
  fs.writeFileSync(path.join(dir, "notes.md"), "public\n");
  git("-C", dir, "add", "notes.md");
  assert.equal(git("-C", dir, "commit", "-q", "--no-verify", "-m", "notes").status, 0);
  const r = cookGit(dir, "push", "origin", "HEAD:main");
  assert.match(r.stderr, /STATION-GATE-3.*cook.*integration/);
  assert.equal(remoteMain(bare), before);
});

test("STATION-GATE-3 integration may fast-forward the remote but cannot rewind it", () => {
  const bare = remote();
  const before = head();
  fs.writeFileSync(path.join(k, "notes.md"), "public\n");
  assert.equal(commitAll("notes").status, 0);
  fs.writeFileSync(path.join(k, "notes.md"), "unrelated unstaged edit\n");
  const ok = git("push", "origin", "main");
  assert.equal(ok.status, 0, ok.stderr);
  const landed = remoteMain(bare);
  assert.equal(landed, head());
  const force = git("push", "origin", `+${before}:refs/heads/main`);
  assert.match(force.stderr, /STATION-GATE-3.*refs\/heads\/main.*fast-forward/);
  assert.equal(remoteMain(bare), landed);
});

test("STATION-GATE-4 forbidden runtime files require a declared path exception", () => {
  fs.writeFileSync(path.join(k, "script.py"), "print('ok')\n");
  fs.writeFileSync(path.join(k, "launcher"), "#!/usr/bin/env -S java --source 21\n");
  const before = head();
  const rejected = commitByHand("add launchers");
  assert.match(rejected.stderr, /STATION-GATE-4.*script\.py.*runtime_exceptions/);
  assert.match(rejected.stderr, /STATION-GATE-4.*launcher.*runtime_exceptions/);
  assert.equal(head(), before);

  fs.writeFileSync(path.join(k, "kitchen.config"), '[git]\nruntime_exceptions = ["script.py", "launcher"]\n');
  const allowed = git("commit", "-qm", "add declared launchers");
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.deepEqual(git("diff", "--name-only", before, head()).stdout.trim().split("\n"), ["launcher", "script.py"]);
});

test("a kitchen can commit dependencies and imported prose outside a station", () => {
  fs.writeFileSync(path.join(k, "package.json"), JSON.stringify({ dependencies: { added: "1" } }));
  fs.writeFileSync(path.join(k, "imported.md"), "The format's name is YAML.\n");
  const built = commitByHand("Build the kitchen from jstack");
  assert.equal(built.status, 0, built.stderr);
});

test("STATION-GATE-4 new and changed dependencies require declared name exceptions", () => {
  const rel = "allowed/package.json";
  fs.mkdirSync(path.join(k, "allowed"), { recursive: true });
  const manifest = path.join(k, rel);
  fs.writeFileSync(manifest, JSON.stringify({ dependencies: { existing: "1", changed: "1" } }));
  assert.equal(commitAll("seed package.json").status, 0);
  const dir = cookStation();
  const before = cookTip();
  fs.writeFileSync(path.join(dir, rel), JSON.stringify({ dependencies: { existing: "1", changed: "2" }, devDependencies: { added: "1" } }));
  assert.equal(cookGit(dir, "add", "--", rel).status, 0);
  const rejected = cookGit(dir, "commit", "-qm", "change dependencies");
  assert.match(rejected.stderr, /STATION-GATE-4.*package\.json.*changed.*dependency_exceptions/);
  assert.match(rejected.stderr, /STATION-GATE-4.*package\.json.*added.*dependency_exceptions/);
  assert.doesNotMatch(rejected.stderr, /existing/);
  assert.equal(cookTip(), before);

  fs.writeFileSync(path.join(k, "kitchen.config"), '[git]\ndependency_exceptions = ["changed", "added"]\n');
  const allowed = cookGit(dir, "commit", "-qm", "change declared dependencies");
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.deepEqual(JSON.parse(cookGit(dir, "show", `HEAD:${rel}`).stdout), {
    dependencies: { existing: "1", changed: "2" }, devDependencies: { added: "1" },
  });
});

test("STATION-GATE-5 a touched prose file is checked whole, except quotes and commands", () => {
  const rel = "notes.md";
  const existing = "Old behavior — keep this line.\n";
  fs.writeFileSync(path.join(k, rel), existing);
  assert.equal(commitAll("seed notes").status, 0);
  const dir = cookStation();
  const notes = path.join(dir, rel);
  const before = cookTip();
  const phrase = "Organize the YAML — then check the color.";
  fs.appendFileSync(notes, phrase + "\n");
  assert.equal(cookGit(dir, "add", "--", rel).status, 0);
  const rejected = cookGit(dir, "commit", "-qm", "add a note");
  assert.match(rejected.stderr, /STATION-GATE-5.*notes\.md:2.*Organize.*Organise/);
  assert.match(rejected.stderr, /STATION-GATE-5.*notes\.md:2.*YAML.*front matter/);
  assert.match(rejected.stderr, /STATION-GATE-5.*notes\.md:2.*em dash/);
  assert.match(rejected.stderr, /STATION-GATE-5.*notes\.md:2.*color.*colour/);
  // The line that was already there is refused too: touching the file means fixing it (the scout rule).
  assert.match(rejected.stderr, /STATION-GATE-5.*notes\.md:1.*behavior.*behaviour/);
  assert.match(rejected.stderr, /STATION-GATE-5.*notes\.md:1.*em dash/);
  assert.equal(cookTip(), before);

  const literal = `\n> ${phrase}\n\nRun \`echo "${phrase}"\`.\n\nThe tool printed “${phrase}”.\n\n~~~sh\necho "${phrase}"\n~~~\n`;
  const fixed = "Old behaviour, keep this line.\n";
  fs.writeFileSync(notes, fixed + literal);
  assert.equal(cookGit(dir, "add", "--", rel).status, 0);
  const allowed = cookGit(dir, "commit", "-qm", "fix the old line and quote the command");
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(cookGit(dir, "show", `HEAD:${rel}`).stdout, fixed + literal);
});
