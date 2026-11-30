// Tests for orders.ts check, board, stale and new. Run: node --test jstack/orders/
// Each test builds a small kitchen under .scratch/test/orders/ and runs the real CLI on it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORDERS = path.join(HERE, "orders.ts");
const K = path.join(HERE, "../../.scratch/test/orders");

type Envelope = { verb: string; exit: number; ok: boolean; data: Record<string, never> | null; errors: { code: string; message: string; fix: string }[] };

function run(args: string[], stdin = ""): Envelope {
  const p = spawnSync(process.execPath, [ORDERS, ...args, "--kitchen", K, "--json"], { input: stdin, encoding: "utf8" });
  const env = JSON.parse(p.stdout) as Envelope;
  assert.equal(env.exit, p.status, p.stderr);
  assert.equal(env.ok, env.exit === 0);
  return env;
}

function put(rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(K, rel)), { recursive: true });
  fs.writeFileSync(path.join(K, rel), text);
}
const read = (rel: string) => fs.readFileSync(path.join(K, rel), "utf8");

const day = 86_400_000;
const at = (ago: number) => new Date(Date.now() - ago).toISOString().replace(/\.\d+Z$/, "Z");
const T = "2026-11-01T00:00:00Z";
const claim = (by: string) => ({ result: "pass", evidence: "commit abc1234", by, at: T, note: null });
const verdict = (by: string, result = "pass") => ({ result, by, at: T, note: null });
const item = (id: string, more = {}) => ({ id, text: `Item ${id}`, how: "look", command: null, claim: null, verified: null, ...more });

/** A card file. YAML reads JSON values, so each field is written as JSON. */
function card(area: string, id: string, fields: Record<string, unknown> = {}, file = `${id}.md`) {
  const c = { id, title: `Card ${id}`, area, status: "idea", owner: "Ben", agent: null, size: null, created: T, updated: T, acceptance: [], suggestions: [], log: [], ...fields };
  put(`.plans/${area}/cards/${file}`, `---\n${Object.entries(c).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n\nThe human's words.\n`);
}

beforeEach(() => {
  fs.rmSync(K, { recursive: true, force: true });
  put(".plans/README.md", "# Plans\n\nBen's own words, above the board.\n");
  put(".plans/studio/README.md", "---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n# Studio\n");
});

test("a kept kitchen passes, and writing the board twice changes nothing", () => {
  card("studio", "PS-1", { status: "review", agent: "claude", size: "M", acceptance: [item("a1", { claim: claim("claude") })] });
  put(".plans/studio/plans/PS002 - Routing.md", "---\nid: PS002\ntitle: Routing\nstatus: queued\n---\n");
  assert.equal(run(["check"]).errors[0]?.code, "no-board");
  assert.equal(run(["board", "--write"]).data?.written, true);
  assert.equal(run(["board", "--write"]).data?.written, false);
  const env = run(["check"]);
  assert.deepEqual([env.exit, env.errors], [0, []]);
  const text = read(".plans/README.md");
  assert.ok(text.startsWith("# Plans\n\nBen's own words, above the board.\n\n<!-- board:start -->\n"));
  assert.match(text, /## Review\n\n- `PS-1` \[Card PS-1\]\(studio\/cards\/PS-1\.md\) · Ben · M · 0\/1 verified · agent claude\n/);
  assert.match(text, /## Plans\n\n- `PS002` \[Routing\]\(<studio\/plans\/PS002 - Routing\.md>\) · queued\n/);
});

test("the board is only ever rewritten between its markers", () => {
  put(".plans/README.md", "# Plans\n\nAbove.\n\n<!-- board:start -->\nold\n<!-- board:end -->\n\nBelow, Ben's words.\n");
  card("studio", "PS-1");
  assert.equal(run(["check"]).errors[0]?.code, "board-stale");
  run(["board", "--write"]);
  const text = read(".plans/README.md");
  assert.ok(text.startsWith("# Plans\n\nAbove.\n\n<!-- board:start -->\n") && text.endsWith("<!-- board:end -->\n\nBelow, Ben's words.\n"));
  assert.match(text, /## Ideas\n\n- `PS-1`/);
  assert.equal(run(["check"]).exit, 0);
});

test("broken markers are not guessed at", () => {
  const was = "# Plans\n\n<!-- board:end -->\n<!-- board:start -->\n";
  put(".plans/README.md", was);
  const env = run(["board", "--write"]);
  assert.deepEqual([env.exit, env.errors[0]?.code], [2, "board-markers"]);
  assert.equal(read(".plans/README.md"), was);
});

test("check names every breach with its fix", () => {
  run(["board", "--write"]);
  card("studio", "PS-1", { status: "done", agent: "claude", size: "S", acceptance: [item("a1", { claim: claim("claude"), verified: verdict("claude") }), item("a2", { claim: claim("claude"), verified: verdict("Ben", "fail") })] });
  card("studio", "PS-2", { status: "ready" });
  card("studio", "PS-3", { status: "doing", acceptance: [item("a1")] });
  card("studio", "PS-4", { status: "ready", agent: null, acceptance: [item("a1")], log: [{ at: T, by: "claude", text: "moved to ready" }, { at: T, by: "claude", text: "took the card" }] });
  card("studio", "XX-5");
  card("studio", "PS-6", { area: "website" });
  card("studio", "PS-7", { updated: "yesterday" });
  put(".plans/studio/cards/PS-8.md", "no front matter\n");
  put(".plans/studio/plans/PS010 - One.md", "---\nid: PS011\ntitle: One\nstatus: open\n---\n");
  put(".plans/studio/plans/PS012 - Two.md", "---\nid: PS012\ntitle: Two\nstatus: open\n---\n");
  put(".plans/studio/plans/PS013 - Three.md", "---\nid: PS012\ntitle: Three\nstatus: open\n---\n");
  put(".plans/studio/plans/Notes.md", "# no front matter\n");
  put(".plans/loose/plans/LO001 - Lost.md", "---\nid: LO001\ntitle: Lost\nstatus: open\n---\n");
  // PS-4's log shows claude moved it, but claude is not on the card: only the work's own agent is caught.
  card("studio", "PS-9", { status: "review", agent: "claude", size: "S", acceptance: [item("a1", { claim: claim("claude") })], log: [{ at: T, by: "claude", text: "moved to done" }] });
  const env = run(["check"]);
  assert.equal(env.exit, 1);
  const codes = new Map(env.errors.map((e) => [e.code, e]));
  for (const code of ["self-verified", "done-unverified", "not-ready", "no-agent", "wrong-prefix", "area-mismatch", "bad-time", "bad-card", "plan-id-mismatch", "duplicate-id", "bad-plan-name", "bad-plan", "no-area-readme", "agent-moved", "board-stale"])
    assert.ok(codes.has(code), `${code} missing from ${[...codes.keys()].join(", ")}`);
  assert.ok(env.errors.every((e) => e.fix && e.message));
  assert.match(codes.get("self-verified")!.message, /PS-1\.md: a1 was verified by claude/);
  assert.match(codes.get("done-unverified")!.message, /a2/);
  assert.match(codes.get("wrong-prefix")!.fix, /set id: PS-10 /);
  assert.match(codes.get("agent-moved")!.message, /PS-9/);
  assert.equal(env.data?.breaches, env.errors.length);
});

test("stale finds doing and review cards untouched past the limit, and nothing else", () => {
  card("studio", "PS-1", { status: "doing", agent: "claude", size: "S", acceptance: [item("a1")], created: at(20 * day), updated: at(10 * day) });
  card("studio", "PS-2", { status: "doing", agent: "claude", size: "S", acceptance: [item("a1")], created: at(20 * day), updated: at(day) });
  card("studio", "PS-3", { status: "review", agent: "codex", size: "S", acceptance: [item("a1", { claim: claim("codex") })], created: at(20 * day), updated: at(5 * day) });
  card("studio", "PS-4", { created: at(90 * day), updated: at(90 * day) });
  const env = run(["stale"]);
  assert.equal(env.exit, 1);
  assert.deepEqual((env.data!.stale as { id: string; days: number }[]).map((r) => [r.id, r.days]), [["PS-1", 10], ["PS-3", 5]]);
  assert.match(env.errors[1]!.fix, /tell Ben: PS-3 waits for them/);
  assert.equal(run(["stale", "--days", "30"]).exit, 0);
});

test("new makes a human's card from YAML, takes the next id and redraws the board", () => {
  card("studio", "PS-4");
  const yaml = "title: The board opens fast\narea: studio\nowner: Ben\nsize: M\nstatus: shaping\nacceptance:\n  - text: Opens in under 100 ms\n    how: command\n    command: npm run bench\n  - text: Looks right in dark mode\n---\nWhy this matters, in Ben's words.\n";
  const env = run(["new"], yaml);
  assert.equal(env.exit, 0, JSON.stringify(env.errors));
  assert.deepEqual([env.data?.id, env.data?.path, env.data?.board], ["PS-5", ".plans/studio/cards/PS-5.md", "written"]);
  const text = read(".plans/studio/cards/PS-5.md");
  assert.match(text, /^status: shaping$/m);
  assert.match(text, /^owner: Ben$/m);
  assert.match(text, /command: npm run bench/);
  assert.match(text, /how: look/);
  assert.ok(text.endsWith("\nWhy this matters, in Ben's words.\n"));
  assert.match(read(".plans/README.md"), /## Shaping\n\n- `PS-5` \[The board opens fast\]/);
  assert.equal(run(["check"]).exit, 0);
});

test("new refuses what only a human does, and input it cannot use, writing nothing", () => {
  const refused = run(["new"], "title: Ship it\narea: studio\nowner: Ben\nstatus: ready\n");
  assert.deepEqual([refused.exit, refused.errors[0]?.code], [3, "human-only"]);
  assert.equal(run(["new"], "title: No owner\narea: studio\n").errors[0]?.code, "bad-spec");
  assert.equal(run(["new"], "title: X\narea: studio\nowner: Ben\nagent: claude\n").exit, 2);
  assert.equal(run(["new"], "title: X\narea: studio\nowner: Ben\nacceptance:\n  - text: Runs\n    how: command\n").exit, 2);
  assert.equal(fs.existsSync(path.join(K, ".plans/studio/cards")), false);
});
