import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { serialiseCard } from "../dashboard/core/cards/card.ts";

const runner = fileURLToPath(new URL("taste.ts", import.meta.url));
const orch = ".scratch/orchestration";
const card = ".plans/studio/cards/PS-1.md";
const config = (command: string) => `[tests]\ncommand = ${JSON.stringify(command)}\n`;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function fixture(commands: string[], suite: string, privateRecords = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "taste-test-"));
  const write = (rel: string, text: string) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "--template=", "-b", "main");
  git("config", "core.hooksPath", "/dev/null");
  git("config", "commit.gpgsign", "false");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  write(".gitignore", `.scratch/\n${privateRecords ? ".plans/\nkitchen.config\n" : ""}`);
  write("bun.lock", "saved lock\n");
  write("source", "committed\n");
  write("jstack/harness/frozen-install.ts", 'import fs from "node:fs";\nfs.mkdirSync(".scratch");\nfs.appendFileSync(".scratch/install-order", "frozen-");\nconsole.log("frozen log");\n');
  write("jstack/harness/go/install.sh", `test "$(cat .scratch/install-order)" = frozen- || exit 55\nprintf native >> .scratch/install-order\necho native log\n`);
  write(".plans/menus/MPS001-fixture.md", "---\nkey: MPS001\nstatus: Approved\ncards: [{ id: PS-1 }]\n---\n");
  const at = "2026-12-01T00:00:00Z";
  write(card, serialiseCard({ id: "PS-1", title: "Fixture", area: "studio", status: "ready", owner: "Ben",
    agent: null, estimate: null, priority: null, created: at, updated: at, archived: null, body: "Example", file: card,
    suggestions: [], log: [], acceptance: [
      ...commands.map((command, i) => ({ id: `a${i + 1}`, text: `command ${i + 1}`, how: "command" as const, command, claim: null, verified: null })),
      { id: `a${commands.length + 1}`, text: "Look at the evidence", how: "look", command: null, why: "Requires judgement", claim: null, verified: null },
    ] }));
  write("kitchen.config", config(suite));
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  const taste = (sha: string, env = process.env) => spawnSync(process.execPath, ["--no-env-file", runner, sha.slice(0, 12), "--by", "Ben"],
    { cwd: root, env, encoding: "utf8", timeout: 15_000 });
  const receipts = (sha: string) => fs.readFileSync(path.join(root, orch, "receipts", `${sha}.jsonl`), "utf8").trim().split("\n").map(line => JSON.parse(line));
  return { root, write, git, commit, taste, receipts, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// Requirement: TASTE-RECEIPTS A failed check must not hide evidence for the rest.
test("tastes the requested commit longest first and keeps every exit and log", () => {
  const probe = 'test "$(cat source)" = committed && test ! -e dirty-only && test "$(cat .scratch/install-order)" = frozen-native && bun ports.ts';
  const failing = `${probe} && echo 'both streams' >&2 && exit 7`;
  const passing = `${probe} && echo card-passed`;
  const gate = `${probe} && echo suite-passed`;
  const f = fixture([passing, failing], gate);
  try {
    f.write("jstack/harness/verify-cards.ts", "export const legacy = true;\n");
    f.write("ports.ts", `import assert from "node:assert/strict";
const ports = [Number(process.env.DASH_E2E_PORT), Number(process.env.DASH_E2E_PORT) + 1, Number(process.env.DOCS_E2E_PORT)];
assert(ports.every(port => port > 1024));
const servers = ports.map(port => Bun.listen({ port, hostname: "127.0.0.1", socket: { data() {} } }));
console.log(ports.join(","));
servers.forEach(server => server.stop());
`);
    const sha = f.commit();
    const tree = f.git("rev-parse", "HEAD^{tree}");
    f.write("source", "later\n");
    f.write("kitchen.config", config("exit 91"));
    f.commit();
    f.write(card, "not the committed card");
    f.write("dirty-only", "not in the checkout");
    f.write(`${orch}/taste/durations.jsonl`, `${JSON.stringify([failing, 100])}\n${JSON.stringify([gate, 50])}\n`);
    const r = f.taste(sha);
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.deepEqual(r.stdout.split("\n").filter(line => line.startsWith("RUN ")).map(line => line.split(": ", 1)[0]),
      ["RUN PS-1/a2", "RUN kitchen tests", "RUN PS-1/a1"]);
    if (os.availableParallelism() > 1) assert.ok(r.stdout.indexOf("RUN kitchen tests") < r.stdout.indexOf("FAIL (7) PS-1/a2"));
    assert.ok(r.stdout.search(/FAIL \(7\) PS-1\/a2|PASS kitchen tests/) < r.stdout.indexOf("RUN PS-1/a1"));
    const rows = f.receipts(sha);
    const expected = [["PS-1", "a1", passing, 0, "card-passed"], ["PS-1", "a2", failing, 7, "both streams"], [null, null, gate, 0, "suite-passed"]] as const;
    assert.equal(rows.length, expected.length);
    const ports = new Set<number>();
    for (const [card, item, command, exit, marker] of expected) {
      const row = rows.find(row => row.command === command);
      assert.ok(row, command);
      const runLog = fs.readFileSync(path.join(f.root, row.log));
      const [portLine, output] = runLog.toString().trim().split("\n");
      assert.equal(output, marker);
      for (const n of portLine.split(",").map(Number)) ports.add(n);
      const { bun, go } = row.toolchain;
      assert.equal(bun, process.versions.bun);
      assert.match(go, /^go version go/);
      const inputs = hash(Buffer.from([tree, "saved lock\n", bun, go].join("\0")));
      assert.deepEqual(row, { commit: sha, tree, card, item, command, toolchain: { bun, go }, inputs, exit,
        log: row.log, logSha256: hash(runLog), by: "Ben", at: new Date(row.at).toISOString() });
    }
    assert.equal(ports.size, 9);
  } finally {
    f.close();
  }
});

// Requirement: KT-4 Every pooled job starts from the installed candidate and owns its writable state.
test("taste jobs are isolated from each other's checkout, home and temp files", () => {
  const probe = 'test "$(cat .scratch/install-order)" = frozen-native && mkdir .scratch/job "$HOME/job" "$TMPDIR/job"';
  const f = fixture([probe], probe);
  try {
    const HOME = path.join(f.root, "home");
    const TMPDIR = path.join(f.root, "tmp");
    fs.mkdirSync(HOME);
    fs.mkdirSync(TMPDIR);
    const r = f.taste(f.commit(), { ...process.env, HOME, TMPDIR });
    assert.equal(r.status, 0, r.stderr + r.stdout);
  } finally {
    f.close();
  }
});

test("isolated checks report direct and nested process exhaustion", () => {
  const failing = "echo 'git: cannot fork: Resource temporarily unavailable' >&2; exit 128";
  const gate = `mkdir -p .scratch/test/jstack; (${failing}) >.scratch/test/jstack/cli.log 2>&1; echo 'FAIL cli suite'; exit 1`;
  const f = fixture([failing], gate);
  try {
    const r = f.taste(f.commit());
    assert.deepEqual(r.stdout.split("\n").filter(line => line.startsWith("FAIL (")).map(line => line.split(": /", 1)[0]).sort(), [
      "FAIL (1) [process spawn failed: EAGAIN] kitchen tests",
      "FAIL (128) [process spawn failed: EAGAIN] PS-1/a1",
    ]);
  } finally {
    f.close();
  }
});

test("private menu checks can share candidate-declared evidence without losing their receipts", () => {
  const first = "echo shared replay";
  const second = "exit 52";
  const f = fixture([first, second], "echo gate", true);
  try {
    f.write("jstack/harness/verify-cards.ts", `export const sharedReplayEvidence = (command: string) => [${JSON.stringify(first)}, ${JSON.stringify(second)}].includes(command) ? "replay" : undefined;\n`);
    const sha = f.commit();
    const r = f.taste(sha);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const rows = f.receipts(sha);
    const a = rows.find(row => row.command === first);
    const b = rows.find(row => row.command === second);
    assert.deepEqual([a?.item, b?.item, a?.exit, b?.exit, b?.log, b?.logSha256], ["a1", "a2", 0, 0, a?.log, a?.logSha256]);
    assert.equal(fs.readFileSync(path.join(f.root, b.log), "utf8"), "shared replay\n");
  } finally {
    f.close();
  }
});

test("failed setup leaves its log and cannot produce check receipts", () => {
  const f = fixture(["echo check"], "echo gate");
  try {
    f.write("jstack/harness/go/install.sh", "echo broken >&2\nexit 16\n");
    const sha = f.commit();
    const r = f.taste(sha);
    assert.equal(r.status, 2, r.stderr);
    const log = /native-install exited 16: (.+)$/.exec(r.stderr.trim())?.[1];
    assert.ok(log, r.stderr);
    assert.equal(fs.readFileSync(log, "utf8"), "broken\n");
    assert.ok(!fs.existsSync(path.join(f.root, orch, "receipts", `${sha}.jsonl`)));
  } finally {
    f.close();
  }
});
