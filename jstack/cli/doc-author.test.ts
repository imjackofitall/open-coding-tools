import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { frontMatter } from "../../packages/design/kit/header.ts";
import fixture from "../harness/fixtures/doc-author/MBT001.json" with { type: "json" };

const writer = fileURLToPath(new URL("doc-author.ts", import.meta.url));
const input = fileURLToPath(new URL("../harness/fixtures/doc-author/MBT001.json", import.meta.url));
const menu = "MBT001-faster-scripts.md";
const html = "MBT001-faster-scripts.html";
const names = [html, menu, "cards/BT-1.md", "cards/BT-6.md", "slices/BT-1-S1.md", "slices/BT-1-S2.md", "slices/BT-1-S3.md", "slices/BT-6-S1.md"];
const author = { by: "Executive chef", model: "openai-codex/gpt-6.2-sol", effort: "high" };
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function root() {
  const path = mkdtempSync(join(tmpdir(), "doc-author-"));
  roots.push(path);
  return path;
}

function run(cwd: string, out: string, draft?: unknown, ambient?: { TZ: string; LANG: string }) {
  const source = draft === undefined ? input : join(cwd, "draft.json");
  if (draft !== undefined) writeFileSync(source, JSON.stringify(draft));
  const result = spawnSync(process.execPath, [writer, source, "--out", out], {
    cwd, encoding: "utf8", env: { ...process.env, ...ambient },
  });
  if (result.error) throw result.error;
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function success(result: ReturnType<typeof run>) {
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
}

function refused(result: ReturnType<typeof run>, error: RegExp) {
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, error);
  assert.equal(result.stdout, "");
}

function tree(dir: string, prefix = ""): [string, Buffer | null][] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1).flatMap((entry): [string, Buffer | null][] => {
    const path = join(dir, entry.name), name = `${prefix}${entry.name}`;
    return entry.isDirectory() ? [[`${name}/`, null], ...tree(path, `${name}/`)] : [[name, readFileSync(path)]];
  });
}

function unchanged(dir: string, before: ReturnType<typeof tree>) {
  const after = tree(dir);
  assert.deepEqual(after.map(([name]) => name), before.map(([name]) => name));
  for (const [i, [name, bytes]] of before.entries()) {
    const [, actual] = after[i];
    assert.ok(bytes === null ? actual === null : actual?.equals(bytes), `${name} bytes changed`);
  }
}

test("writes three types with ordered keys, authors and verification commands", () => {
  const cwd = root(), out = join(cwd, "drafts");
  success(run(cwd, "drafts"));
  assert.deepEqual(tree(out).filter(([, bytes]) => bytes !== null).map(([name]) => name), names);
  assert.deepEqual(readdirSync(out).sort(), [html, menu, "cards", "slices"]);
  const plan = frontMatter(readFileSync(join(out, menu), "utf8"));
  assert.deepEqual(plan.data, {
    title: "Build the fastest deterministic harness tools", swipe: "fastest", summary: fixture.summary,
    status: "Draft", key: "MBT001", approvals: { description: false, implementation: false },
    cards: [
      { id: "BT-1", title: "Prep and installs", slices: [
        { id: "BT-1-S1", title: "Freeze installs", phase: "Bun" },
        { id: "BT-1-S2", title: "Set up a clean kitchen", phase: "Bun" },
        { id: "BT-1-S3", title: "Build the Prep executable", phase: "Go" },
      ] },
      { id: "BT-6", title: "Write work-item documents", slices: [{ id: "BT-6-S1", title: "Build the document writer", phase: "Bun" }] },
    ], author,
  });
  assert.match(plan.rest, /## In one ==paragraph==[\s\S]*## ==Implementation==[\s\S]*<details class="plan-card" id="BT-1">[\s\S]*<code id="BT-1-S3">BT-1-S3<\/code>[\s\S]*<details class="plan-card" id="BT-6">/);
  assert.match(plan.rest, /Run `bun test jstack\/cli\/doc-author\.test\.ts` against the MBT001 fixture/);
  for (const file of names.slice(2)) {
    const id = file.slice(file.indexOf("/") + 1, -3);
    const item = frontMatter(readFileSync(join(out, file), "utf8"));
    assert.equal(item.data.id, id);
    assert.equal(item.data.menu, "MBT001");
    assert.equal(item.data.status, "Draft");
    assert.deepEqual(item.data.author, id === "BT-6-S1" ? { ...author, by: id } : author);
  }
  const card = frontMatter(readFileSync(join(out, "cards/BT-6.md"), "utf8"));
  assert.deepEqual(card.data.acceptance, fixture.cards[1].checks.map((check, i) => ({ id: `a${i + 1}`, ...check, how: "command" })));
  assert.match(card.rest, /## ==Slices==\n\n- BT-6-S1 · Bun: Build the document writer\./);
  const slice = frontMatter(readFileSync(join(out, "slices/BT-6-S1.md"), "utf8"));
  assert.equal(slice.data.card, "BT-6");
  assert.match(slice.rest, /Reader: Ben and the agent[\s\S]*Merges: slice\/BT-1-S1/);
  assert.match(slice.rest, /<code>bun test jstack\/cli\/doc-author\.test\.ts<\/code>/);
  const page = readFileSync(join(out, html), "utf8");
  assert.match(page, /<title>Build the fastest deterministic harness tools<\/title>/);
  assert.match(page, /<h1>Build the <span class="swipe">fastest<\/span> deterministic harness tools<\/h1>/);
  assert.match(page, /One repeatable process for every harness tool/);
});

test("writes byte-identical output in two clean roots", () => {
  const a = root(), b = root();
  success(run(a, "drafts", undefined, { TZ: "UTC", LANG: "C" }));
  success(run(b, "second root/drafts", undefined, { TZ: "Australia/Brisbane", LANG: "en_AU.UTF-8" }));
  unchanged(join(b, "second root/drafts"), tree(join(a, "drafts")));
});

test("refuses invalid IDs, edges and required fields before writing", () => {
  const cwd = root();
  const cases: [RegExp, (draft: typeof fixture) => unknown][] = [
    [/invalid menu ID/, (m) => m.id = "../MBT001"],
    [/invalid menu shortname/, (m) => m.shortname = "../faster-scripts"],
    [/invalid card ID/, (m) => m.cards[1].id = "BT-0"],
    [/duplicate card ID/, (m) => m.cards[1].id = "BT-1"],
    [/invalid slice ID/, (m) => m.cards[1].slices[0].id = "BT-6-S01"],
    [/duplicate slice ID/, (m) => m.cards[0].slices[1].id = "BT-1-S1"],
    [/orphan slice ID/, (m) => m.cards[1].slices[0].id = "BT-9-S1"],
    [/merge target BT-9-S1 is not an earlier slice/, (m) => m.cards[1].slices[0].merges = ["BT-9-S1"]],
    [/merge target BT-6-S1 is not an earlier slice/, (m) => m.cards[0].slices[0].merges = ["BT-6-S1"]],
    [/duplicate merge target/, (m) => m.cards[1].slices[0].merges = ["BT-1-S1", "BT-1-S1"]],
    [/menu\.author\.by: expected/, (m) => m.author.by = ""],
    [/BT-6\.checks\[4\]\.command: expected/, (m) => m.cards[1].checks[4].command = " "],
    [/menu\.description\.problem: expected/, (m) => m.description.problem = ""],
    [/exactly one Implementation section/, (m) => m.description.design += "\n\n## ==Implementation==\n\nNot the proposed section."],
    [/cannot load drawings or prototypes from disk/, (m) => m.implementation.speedCheck += '\n\n{% drawing "from-disk.svg" %}'],
    [/cannot load drawings or prototypes from disk/, (m) => m.implementation.speedCheck += "\n\n```prototype\nsrc: from-disk.html\n```"],
  ];
  for (const [error, edit] of cases) {
    const draft = structuredClone(fixture);
    edit(draft);
    refused(run(cwd, "drafts", draft), error);
    assert.equal(lstatSync(join(cwd, "drafts"), { throwIfNoEntry: false }), undefined, error.source);
  }
});

test("preserves approvals from the saved menu and refuses changed approved text without mutation", () => {
  const cwd = root(), out = join(cwd, "drafts"), saved = join(out, menu);
  refused(run(cwd, "drafts", { ...fixture, approvals: { description: true, implementation: true } }), /menu\.approvals: not an input field/);
  assert.equal(lstatSync(out, { throwIfNoEntry: false }), undefined);
  success(run(cwd, "drafts"));
  const original = readFileSync(saved, "utf8");
  const descriptionOnly = original.split("\n## ==Implementation==\n")[0];
  writeFileSync(saved, `${descriptionOnly.replace(/^approvals:.*$/m, "approvals: { description: true, implementation: false }").trimEnd()}\n`);
  const draft = structuredClone(fixture);
  draft.implementation.speedCheck += " Record any tie.";
  success(run(cwd, "drafts", draft));
  const descriptionApproved = readFileSync(saved, "utf8");
  assert.deepEqual(frontMatter(descriptionApproved).data.approvals, { description: true, implementation: false });
  assert.match(frontMatter(descriptionApproved).rest, /Record any tie\./);
  writeFileSync(saved, descriptionApproved.replace(/^status: Draft$/m, "status: Approved")
    .replace(/^approvals:.*$/m, "approvals: { description: true, implementation: true }"));
  success(run(cwd, "drafts", draft));
  assert.deepEqual(frontMatter(readFileSync(saved, "utf8")).data.approvals, { description: true, implementation: true });
  const before = tree(out);
  refused(run(cwd, "drafts", { ...draft, summary: "A different headline." }), /approved text in Description/);
  unchanged(out, before);
  refused(run(cwd, "drafts", { ...draft, description: { ...draft.description, problem: "A different problem." } }), /approved text in Description/);
  unchanged(out, before);
  refused(run(cwd, "drafts", fixture), /approved text in Implementation/);
  unchanged(out, before);
  refused(run(cwd, "drafts", { ...draft, shortname: "rename" }), /already uses MBT001/);
  unchanged(out, before);
  writeFileSync(saved, original.replace(/^approvals:.*$/m, "approvals: { description: false, implementation: true }"));
  const malformed = tree(out);
  refused(run(cwd, "drafts", draft), /Implementation approval requires Description approval/);
  unchanged(out, malformed);
});

test("leaves the live board untouched through direct, symlink and hardlink paths", () => {
  const cwd = root(), board = join(cwd, ".plans/faster-scripts"), cards = join(board, "cards");
  mkdirSync(cards, { recursive: true });
  const live = join(cards, "BT-6.md");
  writeFileSync(live, "live board card\n");
  const before = tree(board);
  refused(run(cwd, board), /live board destination/);
  refused(run(cwd, ".plans/faster-scripts/new"), /live board destination/);
  symlinkSync(board, join(cwd, "alias"), "dir");
  refused(run(cwd, "alias/new"), /live board destination/);
  mkdirSync(join(cwd, "drafts"));
  symlinkSync(cards, join(cwd, "drafts/cards"), "dir");
  refused(run(cwd, "drafts"), /live board/);
  assert.deepEqual(readdirSync(join(cwd, "drafts")), ["cards"]);
  mkdirSync(join(cwd, "indirect/cards"), { recursive: true });
  symlinkSync(live, join(cwd, "indirect/cards/BT-6.md"));
  refused(run(cwd, "indirect"), /live board/);
  assert.deepEqual(readdirSync(join(cwd, "indirect")), ["cards"]);
  mkdirSync(join(cwd, "linked/cards"), { recursive: true });
  linkSync(live, join(cwd, "linked/cards/BT-6.md"));
  refused(run(cwd, "linked"), /live board/);
  assert.deepEqual(readdirSync(join(cwd, "linked")), ["cards"]);
  assert.deepEqual(readdirSync(join(cwd, "linked/cards")), ["BT-6.md"]);
  mkdirSync(join(cwd, "collision", html), { recursive: true });
  refused(run(cwd, "collision"), /not a regular unlinked file/);
  assert.deepEqual(readdirSync(join(cwd, "collision")), [html]);
  unchanged(board, before);
});
