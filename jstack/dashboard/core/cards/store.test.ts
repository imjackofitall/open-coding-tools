import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeTool } from "../../../cli/entry.ts";
import { q } from "../../../cli/quote.ts";
import type { ModuleDef } from "../contract.ts";
import { handleWrite, OWNER_HEADER } from "../writes.ts";
import { type Action, type Actor, parseCard, type Refused, serialiseCard } from "./index.ts";
import { newSeed, publicOf, writeOwnerPublic } from "./proof.ts";
import { checkSet } from "./rules.ts";
import { change, create, loadCard, merge, split, undo } from "./store.ts";
import { cardWrites } from "./writes.ts";
import { historyCommand, pressOf, readHistory } from "../../modules/board/history.ts";
import { bind, fence } from "./binding.testkit.ts";

const jstack = path.resolve(import.meta.dirname, "../../..");
const binaries = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "card-store-bin-")));
const gate = path.join(binaries, "fixture-gate");
let kitchen: string;
let root: string;
const ben: Actor = { kind: "human", name: "Ben" };
const cook: Actor = { kind: "agent", name: "cook-1" };
const other: Actor = { kind: "agent", name: "cook-2" };
const file = (id: string) => `${root}.plans/studio/cards/${id}.md`;

const refused = async (p: Promise<unknown>, why: RegExp) => {
  await expect(p).rejects.toThrow(why);
};
const act = (id: string, a: Action | Action[], who: Actor = ben, seen?: string) => change(root, id, a, who, { seen });
/** A card in ready with one acceptance item, a1. */
async function ready() {
  const { id } = await create(root, { area: "studio", title: "Open the board fast", body: "My words.\n" }, ben);
  await act(id, { do: "addItem", text: "Opens in under 100 ms", how: "command", command: "npm run bench" });
  await act(id, { do: "move", to: "ready" });
  return id;
}

beforeAll(() => {
  const result = spawnSync(process.env.GO || "go", ["test", "-c", "-o", gate, "./jstack/git-hooks/go"], {
    cwd: path.dirname(jstack), encoding: "utf8",
    env: { ...process.env, GO111MODULE: "off", GOTOOLCHAIN: "local", GOENV: "off", GOPROXY: "off", GOSUMDB: "off", CGO_ENABLED: "0" },
  });
  expect(result.status, result.stderr || String(result.error)).toBe(0);
  fs.symlinkSync(nativeTool("jstack", path.join(jstack, "cli/jstack.ts")), path.join(binaries, "jstack"));
}, 300_000);
afterAll(() => fs.rmSync(binaries, { recursive: true, force: true }));

beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  kitchen = `${fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "card-store-")))}/`;
  const repo = spawnSync("git", ["init", "-q", "--template=", kitchen], { encoding: "utf8" });
  expect(repo.status, repo.stderr).toBe(0);
  // These cases edit files directly, so the board is not at the Git root.
  root = `${kitchen}board/`;
  fs.mkdirSync(`${root}.plans/studio`, { recursive: true });
  fs.writeFileSync(`${root}.plans/studio/README.md`, "---\ntitle: Studio\nprefix: PS\n---\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(kitchen, { recursive: true, force: true });
});

/** The display writes through the real commit gate with a disposable, uninstalled account. */
function gated(ignored = false) {
  const k = kitchen;
  fs.renameSync(`${root}.plans`, `${k}.plans`);
  fs.writeFileSync(`${k}.plans/studio/README.md`, "---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n");
  const git = (...a: string[]) => spawnSync("git", ["-C", k, ...a], { encoding: "utf8" });
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  if (ignored) fs.writeFileSync(`${k}.gitignore`, ".plans/\n");
  git("add", "-A");
  git("commit", "-q", "-m", "the kitchen");
  const hooks = `${k}.git/card-test-hooks`;
  const account = `${k}.git/account`;
  fs.mkdirSync(hooks);
  fs.mkdirSync(account, { mode: 0o700 });
  fs.writeFileSync(`${hooks}/pre-commit`, `#!/bin/sh\nunset COOK_SLICE\nexport JSTACK_GATE_DIR=${q(jstack)}\nexec ${q(gate)} __fixture-pre-commit ${q(account)}\n`, { mode: 0o700 });
  fs.writeFileSync(`${hooks}/commit-msg`, `#!/bin/sh\nexec ${q(path.join(jstack, "git-hooks/commit-msg"))} "$@"\n`, { mode: 0o700 });
  git("config", "core.hooksPath", hooks);
  const seed = newSeed();
  writeOwnerPublic(k, publicOf(seed)!);
  const mod = { id: "board", writes: cardWrites({ chef: "Ben" }) } as unknown as ModuleDef;
  const post = (action: string, input: unknown, key = seed) =>
    handleWrite(new Request("http://127.0.0.1:3333/api/write", { method: "POST", headers: { [OWNER_HEADER]: key }, body: JSON.stringify({ module: "board", action, input }) }), [mod], { repo: { root: k, remote: "origin" } });
  return { k, git, post };
}

describe("card rules", () => {
  it("lets only a human move a card to ready or done", async () => {
    const { id } = await create(root, { area: "studio", title: "An idea" }, ben);
    await act(id, { do: "addItem", text: "It works", how: "look", why: "Only Ben can tell" });
    await refused(act(id, { do: "move", to: "ready" }, cook), /only a human moves a card to ready/);
    await act(id, { do: "move", to: "ready" });
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "move", to: "review" }, cook);
    await refused(act(id, { do: "move", to: "done" }, cook), /only a human moves a card to done/);
    await refused(act(id, { do: "move", to: "idea" }, cook), /only a human/);
    expect((await loadCard(root, id)).status).toBe("review");
  });

  it("requires new verification after a card goes back to Doing", async () => {
    const id = await ready();
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "move", to: "review" }, cook);
    await act(id, { do: "verify", item: "a1", result: "pass" }, other);
    await act(id, { do: "move", to: "doing" });
    await act(id, { do: "move", to: "review" }, cook);
    await refused(act(id, { do: "move", to: "done" }), /needs every item verified pass/);
  });

  it("moves a card to ready only with an acceptance item", async () => {
    const { id } = await create(root, { area: "studio", title: "An idea" }, ben);
    await refused(act(id, { do: "move", to: "ready" }), /at least one acceptance item/);
  });

  it("CARD-4 approves an idea without moving it or accepting its proposed checks", async () => {
    const { id } = await create(root, { area: "studio", title: "An idea" }, cook);
    const checks = Array.from({ length: 5 }, (_, n) => ({ text: `Settings check ${n}`, how: "command" as const, command: `npm test -- settings${n}` }));
    await act(id, { do: "suggestChecks", checks }, cook);
    await refused(act(id, { do: "approve" }, cook), /may not approve/);
    const card = await act(id, { do: "approve" });
    const saved = await loadCard(root, id);
    expect(saved).toMatchObject({ status: "idea", owner: "Ben", approvedAt: card.updated, acceptance: [] });
    expect(saved.suggestions.map((s) => s.state)).toEqual(checks.map(() => "open"));
    expect(saved.log.at(-1)?.text).toBe("approved the idea");
    await refused(act(id, { do: "approve" }), /already approved/);
    await refused(act(id, { do: "move", to: "ready" }), /at least one acceptance item/);
    await act(id, { do: "decide", suggestion: "s1", state: "accepted" });
    expect(await act(id, { do: "move", to: "ready" })).toMatchObject({ status: "ready", approvedAt: card.updated });
  });

  it("creates Bug and Security cards through the signed Board write", async () => {
    const { k, post } = gated();
    const common = { area: "studio", title: "Saved settings disappear", issue: "The theme resets.", fix: "Keep the selected theme.", screenshots: [] };
    expect((await post("create", { ...common, kind: "bug", issue: " " })).status).toBe(400);
    expect((await post("create", { ...common, kind: "security", screenshots: ["file:///etc/hosts"] })).status).toBe(400);
    const screenshot = "https://example.com/after.png";
    expect(await (await post("create", { ...common, kind: "bug", screenshots: [screenshot] })).json()).toMatchObject({ ok: true, text: "PS-1" });
    expect(await (await post("create", { ...common, kind: "security", title: "Review access settings" })).json()).toMatchObject({ ok: true, text: "PS-2" });
    expect(await loadCard(k, "PS-1")).toMatchObject({
      status: "idea", kind: "bug",
      body: `## Issue\n\nThe theme resets.\n\n## Proposed fix\n\nKeep the selected theme.\n\n## Screenshots\n\n![Screenshot 1](<${screenshot}>)`,
    });
    expect(await loadCard(k, "PS-2")).toMatchObject({ status: "idea", kind: "security" });
    expect((await loadCard(k, "PS-2")).body).not.toContain("Screenshots");
  });

  it("creates and reads a Feature idea without requiring a bug report", async () => {
    const { k, post } = gated();
    const body = "Let authors connect one visual to different inputs.";
    const feature = { area: "studio", title: "Connect reusable visuals", kind: "feature", body };
    const result = await (await post("create", feature)).json();
    expect(result, result.why).toMatchObject({ ok: true, text: "PS-1" });
    expect(await loadCard(k, "PS-1")).toMatchObject({ status: "idea", kind: "feature", body });
    expect((await post("create", { ...feature, kind: "unrecognised" })).status).toBe(400);
  });

  it("CARD-5 the executive chef may make the chef's changes but no verdict, and a cook may not", async () => {
    const chef: Actor = { kind: "chef", name: "executive-chef" };
    const { id } = await create(root, { area: "studio", title: "An idea", body: "Words.\n" }, chef);
    // A cook may not make the chef's changes.
    for (const a of [{ do: "archive", archived: true }, { do: "priority", priority: "P1" }, { do: "edit", field: "title", was: "An idea", to: "Mine" }, { do: "addItem", text: "It works", how: "look" }] as Action[])
      await refused(act(id, a, cook), /agents may not/);
    // The executive chef may reword, size, add a check, approve the idea, move it and archive it.
    await act(id, [{ do: "edit", field: "title", was: "An idea", to: "A better idea" }, { do: "priority", priority: "P1" }, { do: "estimate", range: "0.3-0.7" }, { do: "addItem", text: "It works", how: "look", why: "Only Ben can tell" }] as Action[], chef);
    const card = await act(id, { do: "approve" }, chef);
    expect(card).toMatchObject({ title: "A better idea", priority: "P1", status: "idea", approvedAt: card.updated, estimate: { range: "0.3-0.7", confidence: null, by: "executive-chef" } });
    await act(id, { do: "move", to: "ready" }, chef);
    // But never a verdict or a claim: a human verifies, a cook claims.
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "claim", item: "a1", result: "pass", evidence: "x.log" }, cook);
    await refused(act(id, { do: "verify", item: "a1", result: "pass" }, chef), /never claims or gives a verdict/);
    await refused(act(id, { do: "claim", item: "a1", result: "pass", evidence: "y.log" }, chef), /never claims or gives a verdict/);
    expect((await act(id, { do: "archive", archived: true }, chef)).archived).not.toBeNull();
  });

  it("BOARD-11 private card changes appear in History and the chef can undo and put them back", async () => {
    const { k, git, post } = gated(true);
    const outer = git("rev-parse", "HEAD").stdout;
    const chef: Actor = { kind: "chef", name: "executive chef" };
    const { id } = await create(k, { area: "studio", title: "Robots" }, cook);
    await change(k, id, { do: "priority", priority: "P1" }, chef);

    const [command, ...args] = historyCommand(".plans").argv;
    const history = () => {
      const r = spawnSync(command!, args, { cwd: k, encoding: "utf8" });
      return readHistory({ done: true, code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr, at: 0 });
    };
    const [moved] = history();
    expect(moved).toMatchObject({ by: "executive chef", kind: "change", live: true });
    expect(pressOf(moved!)).toBe("Undo");
    expect(await (await post("undo", { sha: moved!.sha })).json()).toMatchObject({ ok: true, value: [{ priority: null }] });
    const [undid, changeRow] = history();
    expect(undid).toMatchObject({ by: null, kind: "undid", live: true });
    expect(changeRow).toMatchObject({ live: false });
    expect(pressOf(undid!)).toBe("Put back");
    expect(await (await post("undo", { sha: undid!.sha })).json()).toMatchObject({ ok: true, value: [{ priority: "P1" }] });
    expect(git("rev-parse", "HEAD").stdout).toBe(outer);
  });

  it("CARD-5 a split is one signed commit, and its undo puts the card back and archives the new one", async () => {
    const { k, git, post } = gated();
    const chef: Actor = { kind: "chef", name: "executive chef" };
    const words = "The board.\n\nThe cooks.\n";
    await create(k, { area: "studio", title: "Board and cooks", body: words }, chef);
    const before = git("rev-parse", "HEAD").stdout.trim();
    const [kept, made] = await split(k, "PS-1", { title: "Show the cooks", body: "The cooks.\n", keep: { was: words, to: "The board.\n" } }, chef);
    expect([kept!.body, made]).toMatchObject(["The board.\n", { id: "PS-2", status: "idea", body: "The cooks.\n" }]);
    // One commit holds both cards, so History shows one row.
    expect(git("rev-list", "--count", `${before}..HEAD`).stdout.trim()).toBe("1");
    expect(git("show", "--format=", "--name-only", "HEAD").stdout).toBe(".plans/studio/cards/PS-1.md\n.plans/studio/cards/PS-2.md\n");
    expect(git("log", "-1", "--format=%s").stdout).toBe("card: PS-1 edited the words; split into PS-2; PS-2 created\n");
    expect(git("log", "-1", "--format=%b").stdout).toMatch(/^Card-By: executive chef$/m);
    // The chef's Undo from History: one commit, PS-1's words back, PS-2 archived and saying it was undone.
    const sha = git("rev-parse", "HEAD").stdout.trim();
    expect(await (await post("undo", { sha })).json()).toMatchObject({ ok: true, text: "PS-1, PS-2" });
    expect(git("rev-list", "--count", `${sha}..HEAD`).stdout.trim()).toBe("1");
    expect(await loadCard(k, "PS-1")).toMatchObject({ body: words, archived: null });
    const undone = await loadCard(k, "PS-2");
    expect(undone.archived).not.toBeNull();
    expect(undone.log.at(-1)?.text).toBe(`undid ${sha.slice(0, 7)} (PS-1 edited the words; split into PS-2; PS-2 created)`);
    // From the page too, a split is one write and one commit; a refused one leaves no new card behind.
    expect(await (await post("split", { id: "PS-1", title: "Show the board", keep: { was: "Old words", to: "" } })).json()).toMatchObject({ ok: false, why: /changed since you opened it/ });
    // Sorted: readdir's order is the runtime's and the file system's (Bun and APFS give PS-2 first), not the store's.
    expect(fs.readdirSync(`${k}.plans/studio/cards`).sort()).toEqual(["PS-1.md", "PS-2.md"]);
    const last = git("rev-parse", "HEAD").stdout.trim();
    expect(await (await post("split", { id: "PS-1", title: "Show the board", body: "The board.\n" })).json()).toMatchObject({ ok: true, text: "PS-1, PS-3", value: [{ id: "PS-1" }, { id: "PS-3" }] });
    expect(git("log", "--format=%s", `${last}..HEAD`).stdout).toBe("card: PS-1 split into PS-3; PS-3 created\n");
    expect(git("status", "--porcelain").stdout).toBe("");
  }, 60_000);

  it("CARD-5 an undone change or an undo never blocks undoing an earlier change, and a put back one undoes again", async () => {
    const { k, git } = gated();
    const chef: Actor = { kind: "chef", name: "executive chef" };
    const head = () => git("rev-parse", "HEAD").stdout.trim();
    await create(k, { area: "studio", title: "Robots" }, chef);
    await change(k, "PS-1", { do: "addItem", text: "It works", how: "look", why: "Only Ben can tell" }, chef);
    await change(k, "PS-1", { do: "move", to: "ready" }, chef);
    const moved = head();
    await change(k, "PS-1", { do: "priority", priority: "P1" }, chef);
    await undo(k, head(), chef);
    const unprioritised = head();
    expect(await undo(k, moved, chef)).toMatchObject([{ status: "idea", priority: null }]);
    const unmoved = head();
    // Undoing each undo puts its change back; a change put back is in force, so it undoes again.
    await undo(k, unmoved, chef);
    expect(await undo(k, unprioritised, chef)).toMatchObject([{ status: "ready", priority: "P1" }]);
    expect(await undo(k, moved, chef)).toMatchObject([{ status: "idea", priority: "P1" }]);
    expect(git("status", "--porcelain").stdout).toBe("");
  }, 60_000);

  it("CARD-5 an undo takes back only what its change made: later changes to other fields or suggestions stay", async () => {
    const { k, git } = gated();
    const chef: Actor = { kind: "chef", name: "executive chef" };
    const head = () => git("rev-parse", "HEAD").stdout.trim();
    await create(k, { area: "studio", title: "Robots" }, chef);
    await change(k, "PS-1", { do: "addItem", text: "It works", how: "look", why: "Only Ben can tell" }, chef);
    await change(k, "PS-1", { do: "move", to: "ready" }, chef);
    const moved = head();
    await change(k, "PS-1", { do: "priority", priority: "P1" }, chef);
    // The move first, though the priority came after it: the priority stays.
    expect(await undo(k, moved, chef)).toMatchObject([{ status: "idea", priority: "P1" }]);
    for (const text of ["Name the robots", "Count the robots", "Paint the robots"]) await change(k, "PS-1", { do: "suggest", text }, cook);
    await change(k, "PS-1", { do: "decide", suggestion: "s1", state: "rejected" }, chef);
    const rejected = head();
    await change(k, "PS-1", { do: "decide", suggestion: "s2", state: "accepted" }, chef);
    await change(k, "PS-1", { do: "decide", suggestion: "s3", state: "rejected" }, chef);
    const [card] = await undo(k, rejected, chef);
    expect(card!.suggestions.map((s) => [s.id, s.state])).toEqual([["s1", "open"], ["s2", "accepted"], ["s3", "rejected"]]);
    expect(git("status", "--porcelain").stdout).toBe("");
  }, 60_000);

  it("undoing an assignment reset restores its model, and putting it back clears it again", async () => {
    const { k, git } = gated();
    const chef: Actor = { kind: "chef", name: "executive chef" };
    const model = "anthropic/claude-sonnet-4-6";
    await create(k, { area: "studio", title: "Robots" }, chef);
    await change(k, "PS-1", { do: "addItem", text: "It works", how: "look", why: "Only Ben can tell" }, chef);
    await change(k, "PS-1", { do: "move", to: "ready" }, chef);
    await change(k, "PS-1", { do: "move", to: "doing" }, { ...cook, agentModel: model });
    await change(k, "PS-1", { do: "move", to: "idea" }, chef);
    await undo(k, git("rev-parse", "HEAD").stdout.trim(), chef);
    expect(await loadCard(k, "PS-1")).toMatchObject({ status: "doing", agent: cook.name, agentModel: model });
    await undo(k, git("rev-parse", "HEAD").stdout.trim(), chef);
    const card = await loadCard(k, "PS-1");
    expect(card).toMatchObject({ status: "idea", agent: null });
    expect(card).not.toHaveProperty("agentModel");
  }, 60_000);

  it("CARD-5 a change still blocking an undo is named by its commit and words", async () => {
    const { k, git, post } = gated();
    const chef: Actor = { kind: "chef", name: "executive chef" };
    const head = () => git("rev-parse", "HEAD").stdout.trim();
    await create(k, { area: "studio", title: "Robots" }, chef);
    await change(k, "PS-1", { do: "priority", priority: "P1" }, chef);
    const first = head();
    await change(k, "PS-1", { do: "priority", priority: "P2" }, chef);
    const second = head().slice(0, 7);
    const refusal = await undo(k, first, chef).catch((e: Refused) => e);
    expect(refusal).toMatchObject({
      code: "card-changed",
      first: second,
      message: `PS-1's priority changed again after ${first.slice(0, 7)}, in ${second} (PS-1 set the priority to P2); undo ${second} first`,
    });
    // The page gets that change as data, so it can name it as its History row reads.
    expect(await (await post("undo", { sha: first })).json()).toMatchObject({ ok: false, value: { first: second, what: "PS-1 set the priority to P2" } });
    // The named undo works, and then the first one does.
    await undo(k, second, chef);
    expect(await undo(k, first, chef)).toMatchObject([{ priority: null }]);
  }, 60_000);

  it("CARD-5 undoing an undo puts the change back, and every undo names the change itself, never an undo", async () => {
    const { k, git, post } = gated();
    const chef: Actor = { kind: "chef", name: "executive chef" };
    const head = () => git("rev-parse", "HEAD").stdout.trim();
    expect(await (await post("create", { area: "studio", title: "Board and cooks", body: "The board.\n\nThe cooks.\n" })).json()).toMatchObject({ ok: true });
    const [, made] = await split(k, "PS-1", { title: "Show the cooks", body: "The cooks.\n", keep: { was: "The board.\n\nThe cooks.\n", to: "The board.\n" } }, chef);
    // A split card is owned by the owner of the card it came from, not by whoever split it.
    expect(made!.owner).toBe("Ben");
    const sha = head();
    const told = `${sha.slice(0, 7)} (PS-1 edited the words; split into PS-2; PS-2 created)`;
    await undo(k, sha, chef);
    await undo(k, head(), chef);
    expect([await loadCard(k, "PS-1"), await loadCard(k, "PS-2")]).toMatchObject([{ body: "The board.\n" }, { archived: null }]);
    expect((await loadCard(k, "PS-1")).log.at(-1)?.text).toBe(`put back ${told}`);
    await undo(k, head(), chef);
    expect((await loadCard(k, "PS-2")).archived).not.toBeNull();
    // One undo of two cards says it once, naming both.
    expect(git("log", "-1", "--format=%s").stdout).toBe(`card: PS-1, PS-2 undid ${told}\n`);
  }, 60_000);

  it("CARD-7 a look check needs its reason, a card takes one, and it stays last", async () => {
    const { id } = await create(root, { area: "studio", title: "Robots" }, ben);
    const rule = /at most one look check a card, kept last/;
    await refused(act(id, { do: "addItem", text: "It reads well", how: "look" }), rule);
    await act(id, { do: "addItem", text: "It reads well", how: "look", why: "Only Ben can judge how it reads" });
    await refused(act(id, { do: "addItem", text: "It looks right", how: "look", why: "Taste" }), /would have 2 look checks/);
    // A command check goes before the look check, which stays last and takes the next id, as written and as read back.
    await act(id, { do: "addItem", text: "It builds", how: "command", command: "npm run build" });
    expect((await loadCard(root, id)).acceptance.map((i) => [i.id, i.how, i.why ?? null])).toEqual([
      ["a2", "command", null],
      ["a3", "look", "Only Ben can judge how it reads"],
    ]);
    // A set of suggested checks takes one look check, put last.
    const set = (looks: number) => [1, 2, 3, 4, 5].map((n) => (n <= looks ? { text: `Look ${n}`, how: "look" as const, why: "Taste" } : { text: `Run ${n}`, how: "command" as const, command: `npm test -- ${n}` }));
    expect(() => checkSet(set(2))).toThrow(rule);
    expect(checkSet(set(1)).map((k) => k.text)).toEqual(["Run 2", "Run 3", "Run 4", "Run 5", "Look 1"]);
  });

  it("CARD-7 the executive chef changes a check's metric in one signed commit, and its undo puts it back", async () => {
    const { k, git } = gated();
    const chef: Actor = { kind: "chef", name: "executive chef" };
    await create(k, { area: "studio", title: "Robots" }, chef);
    await change(k, "PS-1", { do: "addItem", text: "It works", how: "look", why: "Only Ben can tell" }, chef);
    const before = git("rev-parse", "HEAD").stdout.trim();
    const c = await change(k, "PS-1", { do: "metric", check: "a1", how: "command", command: "npm test -- robots" }, chef);
    expect(c.acceptance).toEqual([{ id: "a1", text: "It works", how: "command", command: "npm test -- robots", claim: null, verified: null }]);
    expect(git("rev-list", "--count", `${before}..HEAD`).stdout.trim()).toBe("1");
    expect(git("log", "-1", "--format=%s").stdout).toBe("card: PS-1 changed how a1 is checked from a look to `npm test -- robots`\n");
    expect(git("log", "-1", "--format=%b").stdout).toMatch(/^Card-By: executive chef$/m);
    const [back] = await undo(k, git("rev-parse", "HEAD").stdout.trim(), chef);
    expect(back!.acceptance).toMatchObject([{ id: "a1", how: "look", command: null, why: "Only Ben can tell" }]);
    expect(git("status", "--porcelain").stdout).toBe("");
  }, 60_000);

  it("CARD-7 the look check is numbered last: accepting a check, adding one and changing its metric keep ids in order", async () => {
    const { id } = await create(root, { area: "studio", title: "Robots" }, ben);
    const checks = [1, 2, 3, 4, 5].map((n) => ({ text: `Run ${n}`, how: "command" as const, command: `npm test -- ${n}` }));
    await act(id, { do: "suggestChecks", checks }, cook);
    // The third suggestion made the look check goes last, with the next id, and the log says so.
    const looked = await act(id, { do: "metric", check: "s3", how: "look", why: "Only Ben can judge it" });
    expect(looked.suggestions.map((s) => `${s.id} ${s.text}`)).toEqual(["s1 Run 1", "s2 Run 2", "s4 Run 4", "s5 Run 5", "s6 Run 3"]);
    expect(looked.log.at(-1)?.text).toBe("changed how s3 is checked from `npm test -- 3` to a look; renumbered s3 as s6");
    const approved = await act(id, looked.suggestions.map(({ id }) => ({ do: "decide", suggestion: id, state: "accepted" })));
    expect(approved.acceptance.map((i) => `${i.id} ${i.text}`)).toEqual(["a1 Run 1", "a2 Run 2", "a3 Run 4", "a4 Run 5", "a5 Run 3"]);
    // An added check goes before it, and it takes the next id: never an id another check had.
    const added = await act(id, { do: "addItem", text: "It builds", how: "command", command: "npm run build" });
    expect(added.acceptance.map((i) => `${i.id} ${i.text}`)).toEqual(["a1 Run 1", "a2 Run 2", "a3 Run 4", "a4 Run 5", "a6 It builds", "a7 Run 3"]);
    expect(added.log.at(-1)?.text).toBe("added a6; renumbered a5 as a7");
    // A check made the look check goes last with the next id.
    const other = await create(root, { area: "studio", title: "Lanes" }, ben);
    await act(other.id, { do: "addItem", text: "It opens", how: "command", command: "npm test -- open" });
    await act(other.id, { do: "addItem", text: "It reads", how: "command", command: "npm test -- read" });
    const moved = await act(other.id, { do: "metric", check: "a1", how: "look", why: "Only Ben can tell" });
    expect(moved.acceptance.map((i) => `${i.id} ${i.how}`)).toEqual(["a2 command", "a3 look"]);
    expect(moved.log.at(-1)?.text).toBe("changed how a1 is checked from `npm test -- open` to a look; renumbered a1 as a3");
  });

  it("moves a card to done only when every item is verified pass", async () => {
    const id = await ready();
    await act(id, { do: "addItem", text: "Lanes read Idea to Done", how: "look", why: "Reading order is for Ben's eyes" });
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "claim", item: "a1", result: "pass", evidence: ".scratch/bench.log" }, cook);
    await act(id, { do: "move", to: "review" }, cook);
    await refused(act(id, { do: "move", to: "done" }), /a1, a2 are not/);
    await act(id, { do: "verify", item: "a1", result: "pass" });
    await act(id, { do: "verify", item: "a2", result: "fail", note: "Done is first" });
    await refused(act(id, { do: "move", to: "done" }), /a2 is not/);
    await act(id, { do: "verify", item: "a2", result: "pass" });
    expect((await act(id, { do: "move", to: "done" })).status).toBe("done");
  });

  it("lets an agent take only a ready card, and work only its own", async () => {
    const { id: idea } = await create(root, { area: "studio", title: "An idea" }, ben);
    await refused(act(idea, { do: "move", to: "doing" }, cook), /takes only a ready card/);
    const id = await ready();
    expect((await act(id, { do: "move", to: "doing" }, cook)).agent).toBe("cook-1");
    await refused(act(id, { do: "claim", item: "a1", result: "pass", evidence: "x.log" }, other), /only the agent working/);
    await refused(act(id, { do: "move", to: "review" }, other), /only the agent working/);
  });

  it("never lets an agent fail a check, edit the human's words or decide", async () => {
    const id = await ready();
    const card = await loadCard(root, id);
    await refused(act(id, { do: "verify", item: "a1", result: "fail" }, cook), /only a pass its command gave/);
    await refused(act(id, { do: "edit", field: "body", was: card.body, to: "Better words" }, cook), /may not edit/);
    await refused(act(id, { do: "editItem", item: "a1", was: "Opens in under 100 ms", text: "Opens", how: "look" }, cook), /may not/);
    await act(id, { do: "suggest", text: "Measure a cold start too" }, cook);
    await refused(act(id, { do: "decide", suggestion: "s1", state: "accepted" }, cook), /may not decide/);
    await refused(act(id, { do: "claim", item: "a1", result: "pass", evidence: "x.log" }), /a human verifies/);
    expect((await loadCard(root, id)).body).toBe("My words.\n");
  });

  it("asks for a new verdict after a new claim", async () => {
    const id = await ready();
    await act(id, { do: "move", to: "doing" }, cook);
    await act(id, { do: "claim", item: "a1", result: "pass", evidence: "run-1.log" }, cook);
    await act(id, { do: "verify", item: "a1", result: "fail", note: "Slow when cold" });
    const card = await act(id, { do: "claim", item: "a1", result: "pass", evidence: "run-2.log" }, cook);
    expect(card.acceptance[0]).toMatchObject({ claim: { evidence: "run-2.log" }, verified: null });
  });
});

describe("card writes", () => {
  it("retries a stale write once, checking the rules again on the newer card", async () => {
    const id = await ready();
    const seen = (await loadCard(root, id)).updated;
    // Someone else changes the card after the page showed it.
    fs.writeFileSync(file(id), fs.readFileSync(file(id), "utf8").replace(`updated: "${seen}"`, `updated: "2020-01-01T00:00:00Z"`));
    const card = await act(id, { do: "log", text: "Looked at it" }, ben, seen);
    expect(card.log.at(-1)?.text).toBe("Looked at it");
    // A stale edit of words that changed since is refused, not overwritten.
    await act(id, { do: "edit", field: "title", was: "Open the board fast", to: "Open it fast" }, ben);
    await refused(act(id, { do: "edit", field: "title", was: "Open the board fast", to: "Mine" }, ben, seen), /changed since you opened it/);
    expect((await loadCard(root, id)).title).toBe("Open it fast");
  });

  it("loses nothing when writes race", async () => {
    const id = await ready();
    await act(id, { do: "move", to: "doing" }, cook);
    const before = (await loadCard(root, id)).log.length;
    const writes = Array.from({ length: 24 }, (_, n) => (n % 2 ? act(id, { do: "suggest", text: `Idea ${n}` }, cook) : act(id, { do: "log", text: `Note ${n}` }, ben)));
    await Promise.all(writes);
    const card = await loadCard(root, id);
    expect(card.log.length - before).toBe(24);
    expect(new Set(card.suggestions.map((s) => s.id)).size).toBe(12);
    expect(fs.readdirSync(`${root}.plans/studio/cards`).filter((n) => !n.endsWith(".md"))).toEqual([]);
  });

  it("waits for another writer's lock, then keeps its change", async () => {
    const id = await ready();
    fs.writeFileSync(`${file(id)}.lock`, "4242 cli\n");
    const write = act(id, { do: "log", text: "From the page" });
    // A real wait: the lock is a file another process holds, so there is no event to await.
    await new Promise((r) => setTimeout(r, 100));
    expect((await loadCard(root, id)).log.at(-1)?.text).toBe("moved to ready");
    // The other writer (say the Python CLI) saves under its lock, then lets go.
    fs.writeFileSync(file(id), fs.readFileSync(file(id), "utf8").replace("My words.", "My words, edited."));
    fs.rmSync(`${file(id)}.lock`);
    const card = await write;
    expect(card.body).toBe("My words, edited.\n");
    expect(card.log.at(-1)?.text).toBe("From the page");
  });

  it("clears a lock left behind for over 30 s, and gives up on a live one after 2 s", async () => {
    const id = await ready();
    const lock = `${file(id)}.lock`;
    fs.writeFileSync(lock, "1 old\n");
    fs.utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    await act(id, { do: "log", text: "After the old lock" });
    fs.writeFileSync(lock, "1 live\n");
    await refused(act(id, { do: "log", text: "Blocked" }), /being saved by someone else/);
    fs.rmSync(lock);
    expect((await loadCard(root, id)).log.at(-1)?.text).toBe("After the old lock");
  });

  it("CARD-6 every card shape the store writes reads back byte for byte", async () => {
    // After every write, each card's file, read and written again, is the same bytes.
    const holds = () => {
      for (const name of fs.readdirSync(`${root}.plans/studio/cards`)) {
        const rel = `.plans/studio/cards/${name}`;
        const text = fs.readFileSync(`${root}${rel}`, "utf8");
        const parsed = parseCard(text, rel);
        expect(parsed.ok, rel).toBe(true);
        if (parsed.ok) expect(serialiseCard(parsed.card), rel).toBe(text);
      }
    };
    const steps = async (id: string, who: Actor, actions: Action[]) => {
      for (const a of actions) {
        await act(id, a, who);
        holds();
      }
    };
    const checks = [1, 2, 3, 4, 5].map((n) => (n < 5 ? { text: `Check ${n}: it holds`, how: "command" as const, command: `npm test -- "c${n}"` } : { text: "It reads well", how: "look" as const, why: "Reading well is taste: no test # holds it" }));
    // An agent's idea, with its five checks, its estimate, and words with no last newline.
    const { id } = await create(root, { area: "studio", title: "Show who holds each card", body: "No last newline", checks, estimate: { range: "0.3-0.7", confidence: "3", why: "Like PS-12's # board slice" } }, cook);
    holds();
    // Its suggestions: a change, new words over several lines, a newer set of checks replacing the first.
    await steps(id, cook, [{ do: "suggest", text: "Split it in two?" }, { do: "suggestWords", text: "\nNew words,\r\nover lines\n\n" }, { do: "suggestChecks", checks }]);
    // The chef's: a priority, his own size, one suggestion rejected, the words accepted, the idea approved.
    await steps(id, ben, [{ do: "priority", priority: "P1" }, { do: "estimate", range: "1" }, { do: "decide", suggestion: "s6", state: "rejected" }, { do: "decide", suggestion: "s7", state: "accepted" }, { do: "approve" }]);
    for (let n = 8; n <= 12; ++n) await act(id, { do: "decide", suggestion: `s${n}`, state: "accepted" });
    await steps(id, ben, [{ do: "move", to: "ready" }]);
    // Worked, claimed and judged.
    await steps(id, cook, [{ do: "move", to: "doing" }, { do: "claim", item: "a1", result: "pass", evidence: ".scratch/c1.log", note: "Passes: 5 of 5" }, { do: "claim", item: "a2", result: "fail", evidence: "c2.log" }, { do: "move", to: "review" }]);
    await steps(id, ben, [{ do: "verify", item: "a1", result: "pass" }, { do: "verify", item: "a2", result: "fail", note: "null" }, { do: "log", text: "Café's tab\tand a # hash" }]);
    // Another card merged into it, then archived and brought back.
    const { id: other } = await create(root, { area: "studio", title: "Show it on the board", body: "Two at the end\n\n" }, ben);
    await steps(other, ben, [{ do: "addItem", text: "Its name shows", how: "command", command: "npm test -- name" }]);
    await merge(root, id, other, ben);
    holds();
    await steps(id, ben, [{ do: "archive", archived: true }, { do: "archive", archived: false }]);
    const card = await loadCard(root, id);
    expect(card).toMatchObject({ status: "review", priority: "P1", archived: null, estimate: { range: "1", confidence: null }, body: "\nNew words,\r\nover lines\n\n## From PS-2: Show it on the board\n\nTwo at the end\n" });
    expect(card.suggestions.map((s) => s.state).join(" ")).toBe("replaced replaced replaced replaced replaced rejected accepted accepted accepted accepted accepted accepted");
    expect((await loadCard(root, other)).archived).not.toBeNull();
  });

  it("gives racing new cards their own IDs", async () => {
    const made = await Promise.all(Array.from({ length: 8 }, (_, n) => create(root, { area: "studio", title: `Idea ${n}` }, ben)));
    expect(made.map((c) => c.id).sort()).toEqual(["PS-1", "PS-2", "PS-3", "PS-4", "PS-5", "PS-6", "PS-7", "PS-8"]);
    // An agent's new card is its proposal: an idea it is named on, with no priority.
    expect(await create(root, { area: "studio", title: "Mine" }, cook)).toMatchObject({ id: "PS-9", status: "idea", agent: "cook-1", priority: null });
  });

  it("runs through the display's write route only with the owner key, each write one commit past git's gate", async () => {
    const { k, git, post } = gated();
    expect((await post("create", { area: "studio", title: "From the page" }, "")).status).toBe(403);
    // The reply carries the card as written, so the page shows it at once.
    expect(await (await post("create", { area: "studio", title: "From the page" })).json()).toMatchObject({ ok: true, text: "PS-1", value: [{ id: "PS-1", title: "From the page", status: "idea" }] });
    expect(await (await post("move", { id: "PS-1", to: "ready" })).json()).toEqual({ ok: false, why: "PS-1 needs at least one acceptance item before it is ready" });
    expect((await post("addItem", { id: "PS-1", text: "It opens", how: "look", why: "Only Ben sees it open" })).status).toBe(200);
    const before = git("rev-parse", "HEAD").stdout.trim();
    expect((await post("move", { id: "PS-1", to: "ready" })).status).toBe(200);
    expect(git("log", "--format=%s", `${before}..HEAD`).stdout).toBe("card: PS-1 moved to ready\n");
    expect(git("show", "--format=", "--name-only", "HEAD").stdout).toBe(".plans/studio/cards/PS-1.md\n");
    expect(git("status", "--porcelain").stdout).toBe("");
    expect(git("log", "--format=%s").stdout.split("\n").slice(0, 3)).toEqual(["card: PS-1 moved to ready", "card: PS-1 added a1", "card: PS-1 created"]);
    // Archiving is the chef's too: refused without the owner key, one signed commit with it.
    expect((await post("archive", { id: "PS-1", archived: true }, "")).status).toBe(403);
    expect(await (await post("archive", { id: "PS-1", archived: true })).json()).toMatchObject({ ok: true, text: "PS-1", value: [{ id: "PS-1" }] });
    expect(git("log", "-1", "--format=%s%n%b").stdout).toMatch(/^card: PS-1 archived\n[\s\S]*^Card-Owner: /m);
    // Past the page, git's gate still refuses a change to the archive that carries no owner signature.
    await expect(change(k, "PS-1", { do: "archive", archived: false }, ben)).rejects.toThrow(/brings the card back from the archive/);
    expect((await loadCard(k, "PS-1")).archived).not.toBeNull();
  });
});

describe("a bound kitchen's in-repo board", () => {
  const tracked = (k: string, git: (...a: string[]) => { stdout: string }) => ({ head: git("rev-parse", "HEAD").stdout, status: git("status", "--porcelain", "--untracked-files=all").stdout, card: fs.readFileSync(`${k}.plans/studio/cards/PS-1.md`, "utf8") });

  it("R-JSTK-18 refuses every card write in a live kitchen before any effect, naming the display", async () => {
    const { k, git } = gated();
    await create(k, { area: "studio", title: "Before the binding" }, cook);
    bind(k, "live");
    const before = tracked(k, git);
    const writes = [
      () => create(k, { area: "studio", title: "After" }, ben),
      () => change(k, "PS-1", { do: "priority", priority: "P1" }, ben),
      () => split(k, "PS-1", { title: "Half" }, ben),
      () => undo(k, before.head.trim(), ben),
    ];
    for (const w of writes) await expect(w()).rejects.toMatchObject({ code: "bound", message: expect.stringMatching(/kitchen display and Chiperus through its tools, from jstack level 1; a cook's claim, suggest and log go over its card channel from jstack level 2/) });
    expect(tracked(k, git)).toEqual(before);
    expect(fs.existsSync(`${k}.plans/studio/cards/PS-2.md`)).toBe(false);
  });

  it("R-PLANS-19 refuses a card write while the board is cut over", async () => {
    const { k, git } = gated();
    await create(k, { area: "studio", title: "Before the cutover" }, cook);
    bind(k, "switching");
    const before = tracked(k, git);
    await expect(change(k, "PS-1", { do: "priority", priority: "P1" }, ben)).rejects.toMatchObject({ code: "cutover" });
    await expect(create(k, { area: "studio", title: "After" }, ben)).rejects.toMatchObject({ code: "cutover" });
    expect(tracked(k, git)).toEqual(before);
  });

  it("R-PLANS-20 a card write waits for the cutover's fence, then refuses", async () => {
    const { k, git } = gated();
    await create(k, { area: "studio", title: "Before the fence" }, cook);
    const before = tracked(k, git);
    await fence(k, "switching");
    await expect(change(k, "PS-1", { do: "priority", priority: "P1" }, ben)).rejects.toMatchObject({ code: "cutover" });
    expect(tracked(k, git)).toEqual(before);
  });

  it("a pending binding leaves card writes as they were", async () => {
    const { k } = gated();
    bind(k, "pending");
    const { id } = await create(k, { area: "studio", title: "Still writes" }, cook);
    expect((await change(k, id, { do: "log", text: "still here" }, cook)).log.at(-1)?.text).toBe("still here");
  });
});
