import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Actor } from "../dashboard/core/cards/rules.ts";
import { change, create, loadCards } from "../dashboard/core/cards/store.ts";
import { matches, wordsOf } from "../dashboard/modules/board/face.ts";
import { parseMenu } from "../dashboard/modules/board/work-items.ts";
import { LANDINGS } from "./kitchen.ts";
import { bind, fence } from "../dashboard/core/cards/binding.testkit.ts";

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const command = path.join(import.meta.dirname, "detective-chip.ts");
const owner: Actor = { kind: "human", name: "Owner" };
const cook: Actor = { kind: "agent", name: "Cook" };
const firstLine = "const cache = new Map();";
const observation = "The trace creates two caches for one lookup.\nResult: two allocations.\nLiteral template evidence: {% drawing \"/not-a-local-drawing.svg\" %}";

function git(root: string, ...args: string[]) {
  const result = spawnSync("git", ["-C", root, ...args], { env, encoding: "utf8", timeout: 5_000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout.trim();
}

async function kitchen(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "detective-kitchen-")));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const plans = path.join(root, ".plans");
  const menu = path.join(plans, "menus/DC001-detective.md");
  const html = path.join(plans, "menus/DC001-detective.html");
  const source = path.join(root, "cache.js");
  fs.mkdirSync(path.join(plans, "studio"), { recursive: true });
  fs.writeFileSync(path.join(plans, "studio/README.md"), "---\ntitle: Studio\nprefix: ST\n---\n");
  git(root, "init", "-q", "-b", "main", "--template=");
  git(root, "config", "user.name", "Detective fixture");
  git(root, "config", "user.email", "detective@example.test");
  git(root, "config", "commit.gpgSign", "false");
  fs.writeFileSync(path.join(root, ".gitignore"), ".plans/\n.scratch/\n");
  fs.writeFileSync(source, "// Original scaffold\n");
  git(root, "add", ".gitignore", "cache.js");
  git(root, "commit", "-qm", "Start the fixture");
  const from = git(root, "rev-parse", "HEAD");
  fs.writeFileSync(source, `${firstLine}\nexport const get = k => cache.get(k);\n`);
  git(root, "commit", "-qam", "Land the cache implementation");
  const revision = git(root, "rev-parse", "HEAD");
  assert.notEqual(revision, from);
  for (const title of ["Add the cache", "Read from the cache"]) {
    const { id } = await create(root, { area: "studio", title }, owner);
    await change(root, id, [{ do: "addItem", text: "Cache is declared", how: "command", command: "node --check cache.js" }, { do: "move", to: "ready" }], owner);
    await change(root, id, [{ do: "move", to: "doing" }, { do: "move", to: "review" }], cook);
    await change(root, id, [{ do: "verify", item: "a1", result: "pass" }, { do: "move", to: "done" }], owner);
  }
  const origins = ["ST-1", "ST-2"];
  const landings = path.join(root, LANDINGS);
  fs.mkdirSync(path.dirname(landings), { recursive: true });
  fs.writeFileSync(landings, origins.map(card => JSON.stringify({ card, from, to: revision, head: revision, slice: `${card}-S1`, at: "2026-12-06T00:00:00Z" })).join("\n") + "\n");
  const findings = [{
    key: "copy-cache", category: "performance", title: "Share the lookup cache", origins,
    impact: "Each lookup allocates twice.", correction: "Use the existing cache for both lookups.",
    check: "One lookup allocates at most once.", evidence: { path: "cache.js", line: 1, observation },
  }, {
    key: "guard-empty", category: "bug", title: "Handle a missing cache entry", origins: ["ST-2"],
    impact: "Missing keys have no fallback.", correction: "Use the documented default on a miss.",
    check: "A miss returns the documented default.", evidence: { path: "cache.js", line: 2, observation: "Map.get returns undefined for an absent key." },
  }];
  const input = { area: "studio", menu: "DC001", revision, origins, findings };
  const run = (mode: "draft" | "publish", report: unknown = input) => spawnSync(process.execPath, ["--no-install", "--no-env-file", command, mode, root], {
    input: JSON.stringify(report), cwd: root, env, encoding: "utf8", timeout: 10_000,
  });
  const head = () => git(plans, "rev-parse", "HEAD");
  const deck = async () => (await loadCards(root)).cards;
  return { root, plans, menu, html, source, landings, input, run, head, deck, revision };
}

// About 5 s alone, past the runner's default; two gates sharing the cores took it past 12 s.
test("draft validates without writing; publish makes searchable Ideas and a private evidenced menu; replay adds nothing", { timeout: 60_000 }, async t => {
  const k = await kitchen(t);
  const before = k.head();
  fs.writeFileSync(k.source, "uncommitted working tree text\n");
  const draft = k.run("draft");
  assert.equal(draft.status, 0, draft.stderr);
  const projected = JSON.parse(draft.stdout);
  assert.deepEqual(projected.findings.map(({ card }: { card: string | null }) => card), [null, null]);
  assert.match(projected.markdown, /cache\.js:1/);
  assert.ok(projected.markdown.includes(firstLine) && projected.markdown.includes("    Result: two allocations."));
  assert.equal(k.head(), before);
  assert.ok(!fs.existsSync(k.menu) && !fs.existsSync(k.html));

  const result = k.run("publish");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).created, ["ST-3", "ST-4"]);
  const cards = await k.deck();
  const performance = cards.filter(card => matches(card, wordsOf("detective:performance")));
  assert.deepEqual(performance.map(card => [card.id, card.status, card.acceptance]), [["ST-3", "idea", []]]);
  assert.match(performance[0]!.body, /Origins: \[ST-1\]\(#board\/ST-1\), \[ST-2\]\(#board\/ST-2\)/);
  assert.match(performance[0]!.body, /\[DC001\]\(#board\/DC001\)/);
  assert.ok(!performance[0]!.body.includes(observation));
  assert.deepEqual(cards.filter(card => card.status === "done").map(card => card.id), ["ST-1", "ST-2"]);
  const doc = fs.readFileSync(k.menu, "utf8");
  const menu = parseMenu(doc, k.menu);
  assert.ok(!("why" in menu), JSON.stringify(menu));
  assert.deepEqual(menu.cards.map(card => card.id), ["ST-3", "ST-4"]);
  assert.equal(menu.approved, false);
  assert.ok(doc.includes(k.revision) && doc.includes(firstLine) && doc.includes("    Result: two allocations."));
  assert.ok(!doc.includes("uncommitted working tree text"));
  const html = fs.readFileSync(k.html, "utf8");
  assert.match(html, /<!doctype html>/);
  assert.match(html, /Result: two allocations/);
  assert.match(html, /\{% drawing/);

  const saved = k.head();
  // A replay restores a missing menu or HTML sibling, and adds no card.
  for (const missing of [k.menu, k.html, null]) {
    if (missing) fs.unlinkSync(missing);
    const replay = k.run("publish");
    assert.equal(replay.status, 0, replay.stderr);
    assert.deepEqual(JSON.parse(replay.stdout), { menu: ".plans/menus/DC001-detective.md", html: ".plans/menus/DC001-detective.html", cards: ["ST-3", "ST-4"], created: [] });
  }
  assert.equal(k.head(), saved);
  assert.equal(fs.readFileSync(k.menu, "utf8"), doc);
  assert.equal(fs.readFileSync(k.html, "utf8"), html);
  for (const [file, sibling, original, other] of [[k.menu, k.html, doc, html], [k.html, k.menu, html, doc]] as const) {
    fs.writeFileSync(file, "Edited outside Detective");
    fs.unlinkSync(sibling);
    const refused = k.run("publish");
    assert.equal(refused.status, 3);
    assert.match(refused.stderr, /Private report conflict/);
    assert.equal(fs.existsSync(sibling), false);
    assert.equal(fs.readFileSync(file, "utf8"), "Edited outside Detective");
    fs.writeFileSync(file, original);
    fs.writeFileSync(sibling, other);
  }
  assert.equal(k.head(), saved);
});

test("incomplete origins and unsupported source evidence cannot partially publish", async t => {
  const k = await kitchen(t);
  const before = k.head();
  const trail = fs.readFileSync(k.landings, "utf8");
  fs.writeFileSync(k.landings, trail.split("\n", 1)[0] + "\n");
  const origin = k.run("draft");
  assert.equal(origin.status, 3);
  assert.match(origin.stderr, /ST-2: origin must be a committed Done card landed/);
  fs.writeFileSync(k.landings, trail);
  const invalid = structuredClone(k.input);
  invalid.findings[1]!.evidence.line = 9;
  const evidence = k.run("publish", invalid);
  assert.equal(evidence.status, 3);
  assert.match(evidence.stderr, /cache.js:9: no source evidence/);
  assert.equal(k.head(), before);
  assert.equal(fs.existsSync(k.menu), false);
});

test("linked boards and managed checkouts refuse direct writes", async t => {
  const k = await kitchen(t);
  const before = k.head();
  const aside = path.join(k.root, "aside");
  fs.renameSync(k.plans, aside);
  fs.symlinkSync(aside, k.plans);
  const linked = k.run("publish");
  assert.equal(linked.status, 3);
  assert.match(linked.stderr, /private directory without links/);
  fs.unlinkSync(k.plans);
  fs.renameSync(aside, k.plans);
  // Card writes already made it, for the old source lock.
  fs.mkdirSync(path.join(k.root, ".git/jstack"), { recursive: true });
  fs.writeFileSync(path.join(k.root, ".git/jstack/spec-card-checkout.json"), "{}");
  const managed = k.run("publish");
  assert.equal(managed.status, 3);
  assert.match(managed.stderr, /registered project writer/);
  assert.equal(k.head(), before);
  assert.equal(fs.existsSync(k.menu), false);
});

test("no findings records the private investigation without a remediation card", async t => {
  const k = await kitchen(t);
  const before = k.head();
  const result = k.run("publish", { ...k.input, findings: [] });
  assert.equal(result.status, 0, result.stderr);
  const doc = fs.readFileSync(k.menu, "utf8");
  const menu = parseMenu(doc, k.menu);
  assert.ok(!("why" in menu), JSON.stringify(menu));
  assert.deepEqual(menu.cards, []);
  assert.match(doc, /No evidenced findings/);
  assert.equal(k.head(), before);
});

test("R-JSTK-18 publish refuses in a bound kitchen before any effect, naming report filing", async t => {
  for (const [state, code, says] of [["live", "bound", /report filing and fault rows through jstack itself, from jstack level 4/], ["switching", "cutover", /being cut over/]] as const) {
    const k = await kitchen(t);
    const before = k.head();
    bind(k.root, state);
    const refused = k.run("publish");
    assert.equal(refused.status, 3, refused.stderr);
    assert.match(refused.stderr, new RegExp(`^Detective Chip: ${code}: `));
    assert.match(refused.stderr, says);
    assert.equal(k.head(), before);
    assert.equal(fs.existsSync(k.menu), false);
    assert.equal((await k.deck()).length, 2);
  }
});

test("DETECTIVE-1 after the cutover took the old board away, publish names the binding before it reads the report", async t => {
  const k = await kitchen(t);
  bind(k.root, "live");
  fs.rmSync(path.join(k.root, ".plans"), { recursive: true, force: true });
  const refused = k.run("publish", {});
  assert.equal(refused.status, 3, refused.stderr);
  assert.match(refused.stderr, /^Detective Chip: bound: .*from jstack level 4/);
});

test("R-PLANS-20 publish waits for the cutover's fence, then refuses", async t => {
  const k = await kitchen(t);
  const before = k.head();
  await fence(k.root, "switching");
  const refused = k.run("publish");
  assert.equal(refused.status, 3, refused.stderr);
  assert.match(refused.stderr, /^Detective Chip: cutover: /);
  assert.equal(k.head(), before);
  assert.equal(fs.existsSync(k.menu), false);
});
