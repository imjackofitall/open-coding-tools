import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { type Card, serialiseCard, type Status } from "../../core/cards";
import type { CommandSpec } from "../../core/contract";
import { board } from "./index";
import { menuLane } from "./menu-lane";
import { boardProgress } from "./progress-snapshot";
import { MENU_COMMAND, menuCommand, readMenus } from "./work-items";
import { indexWork, MenuTile, WorkTree } from "./work-items-view";

const plan = (id: string, extra = "", body = "") => `---\nkey: ${id}\ntitle: Example ${id}\nsummary: A plan to improve the kitchen.\n${extra}---\n\nWrite the proposed work.\n${body}`;
const approval = "approvals: { description: true, implementation: true }\n";
const implementation = "\n## ==Implementation==\n\nMake it faster.\n";
const children = "cards:\n  - id: TK-1\n    title: First card\n    slices: [{ id: TK-1-S1, title: First slice, phase: Bun }]\n  - { id: TK-2, title: Second card, slices: [] }\n";
const card = (id: string, status: Status): Card => ({
  id, status, title: `Published ${id}`, area: "example", owner: "Ben", agent: "cook", estimate: null, priority: null, created: "2026-12-01", updated: "2026-12-01", archived: null,
  acceptance: [], suggestions: [], log: [], body: "", file: "",
});

// Outside Git: no binding, so the board reads its in-repo cards.
const unbound = { done: true, code: 128, stdout: "", stderr: "", at: 1 } as const;
// Exercise the actual allowlisted command against temporary kitchen files, not a hand-assembled stdout format.
const sample = (root: string, { argv: [bin, ...args] }: CommandSpec = menuCommand("planning")) => {
  const result = spawnSync(bin!, args, { cwd: root, encoding: "utf8" });
  if (result.error || result.status === null) throw result.error ?? new Error(`menu reader stopped: ${result.signal}`);
  return { done: true as const, code: result.status, stdout: result.stdout, stderr: result.stderr, at: 1 };
};

function kitchen(run: (root: string, put: (name: string, text: string) => void) => void) {
  const root = mkdtempSync(path.join(tmpdir(), "board-menu-"));
  const dir = path.join(root, "planning", "menus");
  const put = (name: string, text: string) => {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  try { run(root, put); } finally { rmSync(root, { recursive: true, force: true }); }
}

const read = (root: string) => readMenus(sample(root), "planning/menus");

test("a kitchen without menus keeps its normal Board", () => kitchen((root) => {
  expect(read(root)).toEqual({ menus: [], menuProblems: [] });
}));

test("BOARD-12 each work item kind renders its own Sketchbook top bar", () => {
  const work = indexWork([{
    id: "MP001", title: "Menu to try", summary: "", file: ".plans/menus/MP001-try.md",
    described: false, implementation: false, approved: false,
    cards: [{ id: "TK-1", title: "Card to try", slices: [{ id: "TK-1-S1", title: "Slice to try", phase: "Bun" }] }],
  }], []);
  const page = renderToStaticMarkup(createElement(WorkTree, { items: work.items, current: "TK-1-S1", searching: false }));
  const bars = [...page.matchAll(/<span class="board-work-top-bar" aria-hidden="true" style="background-color:(var\(--[\w-]+\))"><\/span>[^]*?data-work-link="([^"]+)"/g)];
  expect(bars.map(([, colour, id]) => [id, colour])).toEqual([
    ["MP001", "var(--apricot)"],
    ["TK-1", "var(--board-card-top-bar)"],
    ["TK-1-S1", "var(--lilac)"],
  ]);
});

test("the Board reads a menu's proposal, approval and child plan from Markdown, not generated HTML or the status label", () => kitchen((root, put) => {
  put("MT001-fence.md", plan("MT001", "status: Approved\n", "\n```md\n## Implementation\nNot a section.\n```\n"));
  put("MT002-empty.md", plan("MT002", "", "\n## Implementation\n\n<!-- not written -->\n\n### Steps\n\n## Something else\n\nUnrelated writing.\n"));
  put("MT003-review.md", plan("MT003", "approvals: { description: true }\n", implementation));
  put("MT004-approved.md", plan("MT004", approval + children, implementation));
  put("MT005-generated.html", "an HTML-only export");
  put("archive/MT006-ignored.md", plan("MT006", "", implementation));
  const { module, commands } = board({ dir: "planning", chef: "Ben" });
  const s = module.derive({ cards: { done: true, code: 0, stdout: "", stderr: "", at: 1 }, binding: unbound, menus: sample(root, commands[MENU_COMMAND]!), history: { done: false }, verification: { ok: false, file: module.sources.verification.path, why: "missing" }, factory: { ok: false, file: module.sources.factory.path, why: "missing" }, now: 1 });
  expect(s.menuProblems).toEqual([]);
  expect(s.menus?.map((menu) => [menu.id, menu.described, menuLane(menu, [])])).toEqual([
    ["MT001", false, "idea"], ["MT002", false, "idea"], ["MT003", true, "idea"], ["MT004", true, "ready"],
  ]);
  expect(s.menus?.at(-1)?.cards[0]?.slices).toEqual([{ id: "TK-1-S1", title: "First slice", phase: "Bun" }]);
  expect(module.tile?.(s)).toMatchObject({ label: "Approve 1 menu", value: 1 });
}));

test("an approved menu defers its own Idea cards without hiding an ordinary Idea from the chef", () => kitchen((root, put) => {
  put("MT001-approved.md", plan("MT001", approval + children, implementation));
  const { module, commands } = board({ dir: "planning", chef: "Ben" });
  const pipe = ["TK-1", "TK-4"].map((id) => `planning/example/cards/${id}.md\0${serialiseCard(card(id, "idea"))}\0`).join("");
  const s = module.derive({ cards: { done: true, code: 0, stdout: pipe, stderr: "", at: 1 }, binding: unbound, menus: sample(root, commands[MENU_COMMAND]!), history: { done: false }, verification: { ok: false, file: module.sources.verification.path, why: "missing" }, factory: { ok: false, file: module.sources.factory.path, why: "missing" }, now: 1 });
  const rows = module.text(s).filter((r) => r[0] === "needs executive chef" || r[0] === "deferred");
  expect(rows.map((r) => r.slice(0, 2))).toEqual([["needs executive chef", "TK-4"], ["deferred", "TK-1"]]);
}));

test("a partially complete approved menu is Doing until every named card exists and is Done", () => kitchen((root, put) => {
  put("MT001-order.md", plan("MT001", approval + children, implementation));
  const menu = read(root).menus[0]!;
  const published = card("TK-1", "done");
  expect([
    menuLane(menu, [card("TK-1", "ready"), card("TK-2", "idea")]),
    menuLane(menu, [published]),
    menuLane(menu, [published, card("TK-2", "review")]),
    menuLane(menu, [published, card("TK-2", "done")]),
  ]).toEqual(["ready", "doing", "doing", "done"]);
}));

test("an approved Menu shows one segment per planned card, filled only for Done", () => kitchen((root, put) => {
  put("MT001-order.md", plan("MT001", approval + children, implementation));
  const menu = read(root).menus[0]!;
  const tile = (cards: Card[]) => renderToStaticMarkup(createElement(MenuTile, { item: indexWork([menu], cards).items[0]!, tab: true, current: false }));
  for (const [n, cards] of [[], [card("TK-1", "done")], [card("TK-1", "done"), card("TK-2", "done")]].entries()) {
    const html = tile(cards);
    expect(html).toContain(`aria-label="${n} of 2 cards done"`);
    expect([...html.matchAll(/<i data-state="(passed|waiting)"/g)].map((m) => m[1])).toEqual(
      Array.from({ length: 2 }, (_, i) => i < n ? "passed" : "waiting"),
    );
  }
}));

test("a malformed menu names its source and cannot hide a valid neighbour", () => kitchen((root, put) => {
  put("MT001-different-key.md", plan("MT099"));
  put("MT002-empty.md", "");
  put("MT003-unsigned.md", plan("MT003", "approvals: { implementation: true }\n", implementation));
  put("MT004-unwritten.md", plan("MT004", approval));
  put("MT005-legacy.md", "---\nkey: MT005\n---\n\n# A legacy menu\n");
  put("elsewhere.txt", plan("MT006"));
  symlinkSync("elsewhere.txt", path.join(root, "planning", "menus", "MT006-link.md"));
  put("MT007-flags.md", plan("MT007", 'approvals: { description: "true" }\n'));
  put("MT008 invalid.md", plan("MT008"));
  const { menus, menuProblems } = read(root);
  expect(menus.map((m) => m.title)).toEqual(["A legacy menu"]);
  expect(menuProblems.map(({ file, why }) => [path.basename(file), why])).toEqual([
    ["MT001-different-key.md", expect.stringMatching(/does not match/)],
    ["MT002-empty.md", expect.stringMatching(/front matter/)],
    ["MT003-unsigned.md", expect.stringMatching(/approve Description/)],
    ["MT004-unwritten.md", expect.stringMatching(/write Implementation/)],
    ["MT006-link.md", expect.stringMatching(/regular file/)],
    ["MT007-flags.md", expect.stringMatching(/approvals\.description/)],
    ["MT008 invalid.md", expect.stringMatching(/file name/)],
  ]);
}));

test("neither menu can claim the same card ID, and a menu cannot repeat a slice", () => kitchen((root, put) => {
  put("MT001-first.md", plan("MT001", approval + children, implementation));
  put("MT002-second.md", plan("MT002", approval + children, implementation));
  const repeatedSlice = "cards: [{ id: TK-3, title: One, slices: [{ id: S3, title: One, phase: Bun }, { id: S3, title: Two, phase: Go }] }]\n";
  put("MT003-third.md", plan("MT003", approval + repeatedSlice, implementation));
  const { menus, menuProblems } = read(root);
  expect(menus).toEqual([]);
  expect(menuProblems.map((p) => p.why)).toEqual([
    expect.stringContaining("card TK-1"), expect.stringContaining("card TK-1"), expect.stringContaining("slice S3"),
  ]);
}));

test("progress keeps a cross-menu prerequisite out of Next until the source is Done", () => kitchen((root, put) => {
  put("MT001-source.md", plan("MT001", "cards: [{ id: TK-1, title: Upstream, slices: [] }]\n"));
  put("MT002-target.md", plan("MT002", "cards: [{ id: TK-2, title: Downstream, slices: [], dependsOn: [TK-1] }]\n"));
  const { module, commands } = board({ dir: "planning", chef: "Ben" });
  const menus = sample(root, commands[MENU_COMMAND]!);
  const factory = { ok: true, file: module.sources.factory.path, value: JSON.stringify({
    title: "Factory", owner: "Nothing needs the owner.", menus: [{ id: "MT001", link: ".plans/menus/MT001.md", items: ["cook"] }],
    items: [{ id: "cook", title: "Seal the hand-in", state: "fixture", evidence: "Exact fixture passed." }],
  }) } as const;
  const progress = (prior: Status) => {
    const records = [card("TK-1", prior), card("TK-2", "ready"), card("TK-3", "ready")];
    const stdout = records.map(c => `planning/example/cards/${c.id}.md\0${serialiseCard(c)}\0`).join("");
    const snapshot = boardProgress(module.derive({ cards: { done: true, code: 0, stdout, stderr: "", at: 1 }, binding: unbound,
      menus, history: { done: false }, verification: { ok: false, file: module.sources.verification.path, why: "missing" }, factory, now: 1 }));
    if (snapshot.status !== "available") throw new Error("Expected a readable board");
    return snapshot;
  };
  const waiting = progress("review");
  expect(waiting.inDevelopment.map(row => row.id)).toEqual(["TK-1"]);
  expect(waiting.next.map(row => row.id)).toEqual(["TK-3"]);
  expect(waiting.factoryProgress).toMatchObject({ ok: true, value: { items: [{ id: "cook", state: "fixture", evidence: "Exact fixture passed.", menus: ["MT001"] }] } });
  expect(waiting.blocked).toMatchObject([{ id: "TK-2", menus: ["MT002"], dependsOn: ["TK-1"], detail: "Waiting for TK-1" }]);
  const complete = progress("done");
  expect(complete.completed.map(row => row.id)).toEqual(["TK-1"]);
  expect(complete.next.map(row => row.id)).toEqual(["TK-2", "TK-3"]);
}));
