// Tests for orders.ts check, list, stale and new. Run: bun test jstack/orders/
// Each test builds a small kitchen in its own temporary folder, outside any checkout, and runs the real CLI on it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { bind, fence } from "../dashboard/core/cards/binding.testkit.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORDERS = path.join(HERE, "orders.ts");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "jstack-orders-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const K = path.join(ROOT, "kitchen");

type Envelope = { verb: string; exit: number; ok: boolean; data: Record<string, never> | null; errors: { code: string; message: string; fix: string }[] };

function run(args: string[], stdin = ""): Envelope {
  const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", ORDERS, ...args, "--kitchen", K, "--json"], { input: stdin, encoding: "utf8" });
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

/** A card file. Front matter reads JSON values, so each field is written as JSON. */
function card(area: string, id: string, fields: Record<string, unknown> = {}, file = `${id}.md`) {
  const c = { id, title: `Card ${id}`, area, status: "idea", owner: "Ben", agent: null, size: null, created: T, updated: T, acceptance: [], suggestions: [], log: [], ...fields };
  put(`.plans/${area}/cards/${file}`, `---\n${Object.entries(c).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n\nThe human's words.\n`);
}

beforeEach(() => {
  fs.rmSync(K, { recursive: true, force: true });
  put(".plans/README.md", "# Plans\n\nBen's own words.\n");
  put(".plans/studio/README.md", "---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n# Studio\n");
});

test("a kept kitchen passes, and list shows it without writing anything", () => {
  card("studio", "PS-1", { status: "review", agent: "claude", estimate: { range: "0.3-0.7", confidence: "3", why: "like PS-9", by: "claude", at: T }, acceptance: [item("a1", { claim: claim("claude") })] });
  card("studio", "PS-2");
  put(".plans/studio/plans/PS002 - Routing.md", "---\nid: PS002\ntitle: Routing\nstatus: queued\n---\n");
  const env = run(["check"]);
  assert.deepEqual([env.exit, env.errors], [0, []]);
  const list = String(run(["list"]).data?.list);
  assert.match(list, /^## Review\n\n- `PS-1` \[Card PS-1\]\(studio\/cards\/PS-1\.md\) · Ben · 0\.3-0\.7% · 0\/1 verified · agent claude\n/);
  assert.match(list, /## Ideas\n\n- `PS-2`/);
  assert.match(list, /## Plans\n\n- `PS002` \[Routing\]\(<studio\/plans\/PS002 - Routing\.md>\) · queued\n/);
  assert.equal(read(".plans/README.md"), "# Plans\n\nBen's own words.\n");
});

test("check names every breach with its fix", () => {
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
  for (const code of ["self-verified", "done-unverified", "not-ready", "no-agent", "wrong-prefix", "area-mismatch", "bad-time", "bad-card", "plan-id-mismatch", "duplicate-id", "bad-plan-name", "bad-plan", "no-area-readme", "agent-moved"])
    assert.ok(codes.has(code), `${code} missing from ${[...codes.keys()].join(", ")}`);
  assert.ok(env.errors.every((e) => e.fix && e.message));
  assert.match(codes.get("self-verified")!.message, /PS-1\.md: a1 was verified by claude/);
  assert.match(codes.get("done-unverified")!.message, /a2/);
  assert.match(codes.get("wrong-prefix")!.fix, /set id: PS-10 /);
  assert.match(codes.get("agent-moved")!.message, /PS-9/);
  assert.equal(env.data?.breaches, env.errors.length);
});

test("an agent's move to ready stops breaching once a human archives the card", () => {
  card("studio", "PS-1", { status: "review", agent: "claude", size: "S", archived: T, acceptance: [item("a1", { claim: claim("claude") })],
    log: [{ at: T, by: "claude", text: "moved to ready" }, { at: T, by: "Ben", text: "archived" }] });
  assert.deepEqual(run(["check"]).errors.map((e) => e.code), []);
});

test("stale finds doing and review cards untouched past the limit, and nothing else", () => {
  card("studio", "PS-1", { status: "doing", agent: "claude", agentModel: "anthropic/claude-sonnet-4-6", agentRuntime: "omp", size: "S", acceptance: [item("a1")], created: at(20 * day), updated: at(10 * day) });
  card("studio", "PS-2", { status: "doing", agent: "claude", size: "S", acceptance: [item("a1")], created: at(20 * day), updated: at(day) });
  card("studio", "PS-3", { status: "review", agent: "codex", size: "S", acceptance: [item("a1", { claim: claim("codex") })], created: at(20 * day), updated: at(5 * day) });
  card("studio", "PS-4", { created: at(90 * day), updated: at(90 * day) });
  const env = run(["stale"]);
  assert.equal(env.exit, 1);
  assert.deepEqual((env.data!.stale as { id: string; days: number; agentModel?: string }[]).map((r) => [r.id, r.days, r.agentModel]), [
    ["PS-1", 10, "anthropic/claude-sonnet-4-6"],
    ["PS-3", 5, undefined],
  ]);
  assert.match(env.errors[1]!.fix, /tell Ben: PS-3 waits for them/);
  assert.equal(run(["stale", "--days", "30"]).exit, 0);
});

test("new makes a human's card from front matter as an idea, takes the next id and leaves .plans/README.md alone", () => {
  card("studio", "PS-4");
  const yaml = "title: The board opens fast\narea: studio\nowner: Ben\nsize: M\nstatus: shaping\nacceptance:\n  - text: Opens in under 100 ms\n    how: command\n    command: npm run bench\n  - text: Looks right in dark mode\n    why: Only Ben can judge how dark mode reads\n---\nWhy this matters, in Ben's words.\n";
  const env = run(["new"], yaml);
  assert.equal(env.exit, 0, JSON.stringify(env.errors));
  assert.deepEqual([env.data?.id, env.data?.path], ["PS-5", ".plans/studio/cards/PS-5.md"]);
  const text = read(".plans/studio/cards/PS-5.md");
  // An old spec's shaping reads as idea: there is no shaping lane now.
  assert.match(text, /^status: idea$/m);
  assert.match(text, /^owner: Ben$/m);
  assert.match(text, /command: npm run bench/);
  assert.match(text, /how: look/);
  assert.ok(text.endsWith("\nWhy this matters, in Ben's words.\n"));
  assert.equal(read(".plans/README.md"), "# Plans\n\nBen's own words.\n");
  assert.match(String(run(["list"]).data?.list), /## Ideas\n\n- `PS-4` .*\n- `PS-5` \[The board opens fast\]/);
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

test("ORDERS-1 new --help prints the usage and makes no card, whatever is on stdin", () => {
  const p = spawnSync(process.execPath, ["--no-install", "--no-env-file", ORDERS, "new", "--kitchen", K, "--help"], { input: "title: X\narea: studio\nowner: Ben\n", encoding: "utf8" });
  assert.deepEqual([p.status, p.stdout.split("\n")[0], fs.existsSync(path.join(K, ".plans/studio/cards"))], [0, "bun --no-install --no-env-file orders.ts <verb> [--kitchen DIR] [--json]", false]);
});

test("R-JSTK-18 new is refused in a bound kitchen before any write, naming the display and Chiperus's tools", () => {
  spawnSync("git", ["-C", K, "init", "-q"]);
  for (const [state, code, says] of [["live", "bound", /kitchen display and from Chiperus through its tools, from jstack level 1/], ["switching", "cutover", /being cut over/]] as const) {
    bind(K, state);
    const env = run(["new"], "title: Ship it\narea: studio\nowner: Ben\n");
    assert.deepEqual([env.exit, env.errors[0]?.code], [3, code]);
    assert.match(env.errors[0]!.message, says);
    assert.equal(fs.existsSync(path.join(K, ".plans/studio/cards")), false);
  }
  bind(K, "pending");
  assert.equal(run(["new"], "title: Ship it\narea: studio\nowner: Ben\n").exit, 0);
});

test("ORDERS-2 after the cutover took the old board away, new names the binding, not the missing .plans/", () => {
  spawnSync("git", ["-C", K, "init", "-q"]);
  bind(K, "live");
  fs.rmSync(path.join(K, ".plans"), { recursive: true, force: true });
  const env = run(["new"], "title: Ship it\narea: studio\nowner: Ben\n");
  assert.deepEqual([env.exit, env.errors[0]?.code], [3, "bound"]);
});

test("R-PLANS-20 new waits for the cutover's fence, then refuses", async () => {
  spawnSync("git", ["-C", K, "init", "-q"]);
  await fence(K, "switching");
  const env = run(["new"], "title: Ship it\narea: studio\nowner: Ben\n");
  assert.deepEqual([env.exit, env.errors[0]?.code], [3, "cutover"]);
  assert.equal(fs.existsSync(path.join(K, ".plans/studio/cards")), false);
});
