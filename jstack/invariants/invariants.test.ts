// Tests for invariants.ts. Run: node --test jstack/invariants/
// Each test builds a small kitchen under .scratch/test/invariants/ with invariants.ts copied into kitchen/invariants/,
// as jstack sync puts it, and runs the real CLI there.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(HERE, "../../.scratch/test/invariants");

type Row = { id: string; status: string; tests: { name: string }[]; proved: { file: string; law: string; result: string }[] };
type Envelope = { verb: string; exit: number; ok: boolean; data: { requirements: Row[]; counts: Record<string, number> } | null; errors: { code: string; message: string; fix: string }[]; sources: unknown[] };

function kitchen(name: string, files: Record<string, string>): string {
  const k = path.join(TMP, name);
  fs.rmSync(k, { recursive: true, force: true });
  // The whole folder, as jstack sync copies it, so the tool's own requirements find their tests (seven, all ok).
  for (const f of ["invariants.ts", "invariants.test.ts", "package.json"]) put(k, `kitchen/invariants/${f}`, fs.readFileSync(path.join(HERE, f), "utf8"));
  for (const [rel, text] of Object.entries(files)) put(k, rel, text);
  return k;
}

function put(k: string, rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(k, rel)), { recursive: true });
  fs.writeFileSync(path.join(k, rel), text);
}

function cli(k: string, ...args: string[]) {
  return spawnSync(process.execPath, [path.join(k, "kitchen/invariants/invariants.ts"), ...args], { encoding: "utf8" });
}

function json(k: string, ...args: string[]): Envelope {
  const p = cli(k, "--json", ...args);
  const env = JSON.parse(p.stdout) as Envelope;
  assert.equal(env.exit, p.status, p.stderr);
  assert.equal(env.ok, env.exit === 0);
  return env;
}

const statuses = (env: Envelope) => Object.fromEntries(env.data!.requirements.filter((r) => !r.id.startsWith("REQ-")).map((r) => [r.id, r.status]));
const codes = (env: Envelope) => env.errors.map((e) => e.code).sort();
// The fixture kitchens state no source check, so only the requirement rules speak.
const NO_CHECKS = JSON.stringify({ checks: { "skipped-test": null, "silenced-check": null } });

test("REQ-1 each block takes the status its links and tests give", () => {
  const k = kitchen("statuses", {
    "kitchen/invariants-baseline.json": NO_CHECKS,
    "src/a.py": [
      "# Requirement: AB-1 The first thing holds", "# Relied on: AB-1 test_AB_1_holds", "x = 1",
      "# Requirement: AB-2 The second thing holds", "# Relied on: AB-2 test_gone", "y = 1",
      "# Requirement: AB-3 The third thing holds", "z = 1",
      "# Requirement: AB-4 The fourth thing holds", "# Planned",
      "# Requirement: AB-5 The fifth thing holds", "# Stated", "",
      "# Requirement: AB-6 The sixth thing holds", "w = 1", "",
    ].join("\n"),
    "tests/test_a.py": "def test_AB_1_holds():\n    pass\n\ndef test_AB_3_holds():\n    pass\n",
    ".plans/studio/plan.md": "## Requirement: AB-7 The board shows every card\nThe board SHALL show each card.\n- Relied on: AB-7 shows the board\n\n```\nRequirement: AB-9 An example in a fence\n```\n",
    "web/board.test.ts": 'test("AB-7 shows the board", () => {});\n',
    "kitchen/hooks/gate.sh": "# Requirement: AB-8 The gate refuses\n# Relied on: AB-8 gate.test.sh\nset -u\n",
    "kitchen/hooks/test/gate.test.sh": "exit 0\n",
    "src/b.ts": "// Requirement: AB-5 Another name for the fifth\n// Stated\n",
  });
  const env = json(k);
  assert.deepEqual(statuses(env), { "AB-1": "ok", "AB-2": "missing", "AB-3": "unmarked", "AB-4": "planned", "AB-5": "stated", "AB-6": "missing", "AB-7": "ok", "AB-8": "ok" });
  assert.deepEqual(env.data!.counts, { ok: 3 + 7, missing: 2, unmarked: 1, planned: 1, stated: 1 });
  assert.equal(env.exit, 1);
  assert.deepEqual(codes(env), ["clash", "missing", "missing", "unmarked"]);
  const unmarked = env.errors.find((e) => e.code === "unmarked")!;
  assert.match(unmarked.message, /test_AB_3_holds .*Relied on: AB-3 test_AB_3_holds/);
  assert.equal(unmarked.fix, '"${EDITOR:-vi}" +7 src/a.py');
  assert.match(env.errors.find((e) => e.message.includes("AB-2"))!.message, /"AB-2 test_gone", which is no test/);
});

test("REQ-2 a test counts only for its exact ID", () => {
  const files = {
    "kitchen/invariants-baseline.json": NO_CHECKS,
    "src/a.py": "# Requirement: CARD-3 The card holds\n# Stated\n",
    "tests/test_c.py": ["CARD_30", "XCARD_3", "card_3", "CARD3"].map((n) => `def test_${n}_other():\n    pass\n`).join(""),
    "web/c.test.ts": 'test("CARD-30 is another card", () => {});\n',
  };
  const near = json(kitchen("exact", files));
  assert.deepEqual([near.data!.requirements[0].status, near.data!.requirements[0].tests], ["stated", []]);
  const k = kitchen("exact", { ...files, "tests/test_d.py": "def test_CARD_3_holds():\n    pass\n" });
  const hit = json(k).data!.requirements[0];
  assert.deepEqual([hit.status, hit.tests.map((t) => t.name)], ["unmarked", ["test_CARD_3_holds"]]);
});

test("REQ-3 a fix commit names its requirement or adds one", () => {
  const k = kitchen("commits", { "kitchen/invariants-baseline.json": NO_CHECKS, "src/a.py": "# Requirement: AB-1 The thing holds\n# Stated\n" });
  const git = (...args: string[]) => execFileSync("git", ["-C", k, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const commit = (message: string, rel: string, text: string) => {
    fs.appendFileSync(path.join(k, rel), text);
    git("add", "-A");
    git("commit", "-qm", message);
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  commit("fix: restores AB-1, the thing holds again", "src/a.py", "x = 1\n");
  commit("fix(cli): retry the sync", "src/a.py", "y = 1\n");
  commit("fix: guard the edge", "src/b.py", "# Requirement: AB-2 The edge holds\n# Stated\n");
  commit("fix: restores ZZ-9", "src/a.py", "z = 1\n");
  commit("feat: a new thing", "src/a.py", "w = 1\n");
  const env = json(k, "--commits", "HEAD~5..HEAD");
  assert.deepEqual(codes(env), ["fix-names-nothing", "fix-names-nothing"]);
  assert.match(env.errors[0].message, /fix: restores ZZ-9: a fix names the requirement it restores/);
  assert.match(env.errors[1].message, /fix\(cli\): retry the sync/);
  assert.match(env.errors[1].fix, /^git rebase -i [0-9a-f]{8}~1$/);
  assert.equal(json(k, "--commits", "HEAD~1..HEAD").exit, 0);
  const bad = json(k, "--commits", "nowhere..HEAD");
  assert.deepEqual([bad.exit, bad.data, codes(bad)], [2, null, ["bad-range"]]);
});

test("REQ-4 a source count may only fall", () => {
  const checks = { "no-print": { why: "Print is not a log.", pattern: "print\\(", files: ["src/*.py"] }, "skipped-test": null, "silenced-check": null };
  const k = kitchen("sources", { "kitchen/invariants-baseline.json": JSON.stringify({ checks }), "src/a.py": "print(1)\nprint(2)\n" });
  const baseline = () => JSON.parse(fs.readFileSync(path.join(k, "kitchen/invariants-baseline.json"), "utf8"));
  const over = json(k);
  assert.deepEqual(codes(over), ["over-baseline"]);
  assert.match(over.errors[0].message, /^no-print: src\/a.py has 2, baseline 0\. Print is not a log\./);
  assert.match(cli(k, "--tighten").stdout, /seeded no-print: 1 files/);
  assert.deepEqual(baseline().sources, { "no-print": { "src/a.py": 2 } });
  assert.deepEqual(baseline().checks, checks);
  assert.equal(json(k).exit, 0);
  put(k, "src/a.py", "print(1)\nprint(2)\nprint(3)\n");
  assert.deepEqual(codes(json(k)), ["over-baseline"]);
  cli(k, "--tighten");
  assert.deepEqual(baseline().sources, { "no-print": { "src/a.py": 2 } });
  put(k, "src/a.py", "print(1)\n");
  const text = cli(k);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /lower the baseline .*: no-print: src\/a.py is down to 1 from 2/);
  cli(k, "--tighten");
  assert.deepEqual(baseline().sources, { "no-print": { "src/a.py": 1 } });
});

test("REQ-5 json is the cli envelope and an ID picks one", () => {
  const k = kitchen("envelope", {
    "kitchen/invariants-baseline.json": NO_CHECKS,
    "src/a.ts": "// Requirement: AB-1 The first thing holds\n// Stated\n// Requirement: AB-2 The second thing holds\n// Planned\n",
  });
  const env = json(k);
  assert.deepEqual([env.verb, env.exit, env.ok, env.errors], ["invariants", 0, true, []]);
  assert.deepEqual(env.data!.counts, { ok: 7, missing: 0, unmarked: 0, planned: 1, stated: 1 });
  const [row] = env.data!.requirements;
  assert.deepEqual({ ...row, body: undefined }, { id: "AB-1", name: "The first thing holds", file: "src/a.ts", line: 1, status: "stated", tests: [], relied: [], proved: [], body: undefined });
  assert.ok(env.sources.length > 0);
  assert.deepEqual(json(k, "AB-2").data!.requirements.map((r) => r.id), ["AB-2"]);
  const none = json(k, "ZZ-1");
  assert.deepEqual([none.exit, none.data, codes(none)], [2, null, ["no-such-requirement"]]);
  const quiet = cli(k, "--check");
  assert.deepEqual([quiet.status, quiet.stdout, quiet.stderr], [0, "", ""]);
  const help = cli(k, "--help");
  assert.deepEqual([help.status, help.stderr], [0, ""]);
  assert.match(help.stdout, /^usage: node /);
});

test("REQ-6 a proved law must exist and its last result shows", () => {
  const files = {
    "kitchen/invariants-baseline.json": NO_CHECKS,
    "formal/laws/card.bend": "def only_human_moves(card: Card) -> Bool:\n  return True\n",
    "src/a.py": "# Requirement: AB-1 Only a human moves a card to ready\n# Proved: formal/laws/card.bend!only_human_moves\n# Stated\n",
  };
  const k = kitchen("proved", files);
  assert.deepEqual([json(k).exit, json(k).data!.requirements[0].proved], [0, [{ file: "formal/laws/card.bend", law: "only_human_moves", result: "unknown" }]]);
  const results = (r: string) => put(k, ".scratch/formal/results.json", JSON.stringify({ "formal/laws/card.bend!only_human_moves": r }));
  results("proved");
  assert.equal(json(k).data!.requirements[0].proved[0].result, "proved");
  put(k, "src/a.py", files["src/a.py"].replace("formal/laws/", "laws/"));
  assert.deepEqual(json(k).data!.requirements[0].proved, [{ file: "laws/card.bend", law: "only_human_moves", result: "proved" }]);
  put(k, "src/a.py", files["src/a.py"]);
  results("failed");
  const failed = json(k);
  assert.deepEqual([failed.exit, failed.data!.requirements[0].proved[0].result, codes(failed)], [1, "failed", ["proof-failed"]]);
  const gone = json(kitchen("proved", { ...files, "src/a.py": "# Requirement: AB-1 Only a human moves a card\n# Proved: laws/card.bend!gone\n# Stated\n" }));
  assert.deepEqual(codes(gone), ["no-proof"]);
  assert.match(gone.errors[0].message, /formal\/laws\/card.bend holds no gone/);
});

test("REQ-7 a block jstack copied is held by jstack's tests", () => {
  const block = (id: string) => `// Requirement: ${id} The board shows every card\n// Relied on: ${id} a test only jstack has\nexport {};\n`;
  const lock = JSON.stringify({ version: "x", from: "../jstack", files: { "dashboard/modules/board/derive.ts": "0", "orders/orders.ts": "0" } });
  const k = kitchen("copied", {
    "kitchen/invariants-baseline.json": NO_CHECKS,
    "kitchen/jstack.lock": lock,
    "dashboard/modules/board/derive.ts": block("BOARD-1"),
    "kitchen/orders/orders.ts": block("ORD-1"),
    "src/own.ts": block("OWN-1"),
  });
  const env = json(k);
  assert.deepEqual(statuses(env), { "BOARD-1": "ok", "ORD-1": "ok", "OWN-1": "missing" });
  assert.deepEqual(codes(env), ["missing"]);
  // Without a lock (jstack itself), the same copied blocks name tests that do not exist.
  fs.rmSync(path.join(k, "kitchen/jstack.lock"));
  assert.deepEqual(statuses(json(k)), { "BOARD-1": "missing", "ORD-1": "missing", "OWN-1": "missing" });
});
