// Chiperus's level-1 routes, driven as Chipolata drives them: the route as an argument, JSON on stdin and stdout.
// Each test builds its own kitchen (a code checkout with a signed managed grant, and a separate plans checkout) under
// the system's temporary folder, and a fake pane host on localhost; no real nodeterm is reached.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { newSeed, publicOf, signOwner, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import { prepareSpecCard } from "./spec-card-admission.ts";
import { approveSpecCard } from "./spec-card-owner.ts";

const SCRIPT = fileURLToPath(new URL("chiperus.ts", import.meta.url));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
// No test may reach a real pane host: every NODETERM_* goes, and a test sets the fake host's own.
const quiet: NodeJS.ProcessEnv = { ...gitEnv };
for (const name of Object.keys(quiet)) if (name.startsWith("NODETERM_")) delete quiet[name];

function git(dir: string, ...args: string[]) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: gitEnv, timeout: 5_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

const CONFIG = '[paths.shared]\ntrail = ".plans/pilot/trail"\n\n[team]\ncook_limit = 2\npark_minutes = 10\ncook_model = "openai-codex/gpt-6.2-sol"\n';

function kitchen(t: TestContext, { grant = true, config = CONFIG } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chiperus-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const code = path.join(dir, "code"), plans = path.join(dir, "plans");
  for (const repo of [code, plans]) {
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main", "--template=");
    git(repo, "config", "user.name", "Chiperus test");
    git(repo, "config", "user.email", "chiperus@example.test");
    git(repo, "config", "commit.gpgSign", "false");
  }
  fs.writeFileSync(path.join(code, "project.md"), "# Pilot\n\n## Work\nRequirement: REQ-PILOT-001\n\nThe kitchen records its decisions.\n");
  git(code, "add", "project.md");
  git(code, "commit", "-qm", "spec");
  fs.writeFileSync(path.join(code, "kitchen.config"), config);
  fs.mkdirSync(path.join(plans, ".plans/pilot/cards"), { recursive: true });
  fs.mkdirSync(path.join(plans, ".plans/menus"));
  if (grant) {
    const revision = git(code, "rev-parse", "HEAD");
    const request = {
      project: "pilot", code, plans, ref: "refs/heads/main", spec: "project.md", requirement: "REQ-PILOT-001", check: "true",
      managed: { integrationRef: "refs/heads/main", paths: ["project.md"], actions: ["assign"], checkRevision: revision },
    };
    const owner = newSeed();
    writeOwnerPublic(code, publicOf(owner)!);
    const prepared = prepareSpecCard(request);
    approveSpecCard(request, prepared.digest, (p) => ({
      checkout: signOwner(owner, "spec-card-checkout", "", sha(p.checkoutPayload)),
      outcome: signOwner(owner, "spec-card-outcome", "", sha(p.outcomePayload)),
    }));
  }
  const sessions = path.join(dir, "sessions");
  fs.mkdirSync(sessions);
  return { code, plans, sessions, trail: path.join(plans, ".plans/pilot/trail") };
}

type Reply = { exit: number | null; out: Record<string, any> };
function route(name: string, input: unknown, env: NodeJS.ProcessEnv = quiet): Reply {
  const r = spawnSync(process.execPath, ["--no-install", "--no-env-file", SCRIPT, name], { input: JSON.stringify(input), encoding: "utf8", env, timeout: 30_000 });
  assert.equal(r.stderr, "");
  return { exit: r.status, out: JSON.parse(r.stdout) };
}
// The push route posts to the fake host, which runs in this process, so it must not block the event loop.
async function routeAsync(name: string, input: unknown, env: NodeJS.ProcessEnv): Promise<Reply> {
  const child = spawn(process.execPath, ["--no-install", "--no-env-file", SCRIPT, name], { env });
  let stdout = "";
  child.stdout.on("data", (b) => (stdout += b));
  child.stdin.end(JSON.stringify(input));
  const [exit] = await once(child, "close");
  return { exit, out: JSON.parse(stdout) };
}

const decision = (root: string, operation: string, result: string, why = "the card needs one slice") =>
  ({ root, operation, trail: "PIL-1", phase: "plan", decision: "open one cook for PIL-1", why, evidence: "PIL-1's brief", result });

test("kitchen reports an approved kitchen and its settings, and names a missing grant, cook limit and park time", (t) => {
  const k = kitchen(t);
  const { exit, out } = route("kitchen", { root: k.code });
  assert.equal(exit, 0);
  assert.deepEqual(out, {
    kitchen: "pilot", checkout: k.code, grant: "approved", plans: k.plans, trail: k.trail, on: true,
    cookLimit: 2, parkMinutes: 10, cookModel: "openai-codex/gpt-6.2-sol", problems: [], cooks: { working: 0, parked: 0 },
  });
  const bare = kitchen(t, { grant: false, config: "[paths.shared]\ntrail = \".plans/trail\"\n" });
  const missing = route("kitchen", { root: bare.code }).out;
  assert.equal(missing.grant, "missing");
  assert.deepEqual(missing.problems.map((p: { code: string }) => p.code), ["no-cook-limit", "no-park-time", "no-grant"]);
  assert.ok(missing.problems.every((p: { reason: string; next: string }) => p.reason && p.next));
  const refused = route("trail", decision(bare.code, "op-1", "planned"));
  assert.equal(refused.exit, 3);
  assert.equal(refused.out.code, "no-cook-limit");
  assert.equal(fs.existsSync(path.join(bare.plans, ".plans/trail")), false);
});

test("R-CAPI-5 R-JSTK-10 a repeated operation returns the first reply and writes no second row", (t) => {
  const k = kitchen(t);
  const first = route("trail", decision(k.code, "op-1", "planned"));
  assert.deepEqual(first, { exit: 0, out: { operation: "op-1", status: "done", result: { trail: "PIL-1", row: "planned" } } });
  const file = path.join(k.trail, "PIL-1.tsv");
  const once = fs.readFileSync(file, "utf8");
  assert.deepEqual(route("trail", decision(k.code, "op-1", "planned")), first);
  assert.equal(fs.readFileSync(file, "utf8"), once);
  // The result row shares the ID but is its own write.
  assert.equal(route("trail", decision(k.code, "op-1", "opened PIL-1-S1")).out.result.row, "result");
  const rows = fs.readFileSync(file, "utf8").trimEnd().split("\n");
  assert.equal(rows[0], "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\toperation");
  assert.deepEqual(rows.slice(1).map((r) => r.split("\t").slice(5)), [["planned", "", "op-1"], ["opened PIL-1-S1", "", "op-1"]]);
});

test("R-JSTK-11 a repeated operation with other words is refused as a conflict and changes nothing", (t) => {
  const k = kitchen(t);
  route("trail", decision(k.code, "op-1", "planned"));
  const file = path.join(k.trail, "PIL-1.tsv");
  const before = fs.readFileSync(file, "utf8");
  const records = fs.readdirSync(path.join(k.code, ".git/jstack/operations")).map((f) => fs.readFileSync(path.join(k.code, ".git/jstack/operations", f), "utf8"));
  const conflict = route("trail", decision(k.code, "op-1", "planned", "a different reason"));
  assert.equal(conflict.exit, 3);
  assert.equal(conflict.out.code, "operation-conflict");
  assert.ok(conflict.out.reason && conflict.out.next);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(fs.readdirSync(path.join(k.code, ".git/jstack/operations")).map((f) => fs.readFileSync(path.join(k.code, ".git/jstack/operations", f), "utf8")), records);
});

test("a repeat after a stop before the reply was saved finishes it without a second row", (t) => {
  const k = kitchen(t);
  const first = route("trail", decision(k.code, "op-1", "planned")).out;
  const dir = path.join(k.code, ".git/jstack/operations");
  const [name] = fs.readdirSync(dir);
  const record = JSON.parse(fs.readFileSync(path.join(dir, name!), "utf8"));
  fs.writeFileSync(path.join(dir, name!), JSON.stringify({ ...record, reply: null }));
  assert.equal(route("lookup", { root: k.code, operation: "op-1" }).out.state, "open");
  assert.deepEqual(route("trail", decision(k.code, "op-1", "planned")).out, first);
  assert.equal(fs.readFileSync(path.join(k.trail, "PIL-1.tsv"), "utf8").trimEnd().split("\n").length, 2);
});

test("R-JSTK-12 a planned row with no result shows planned in the trail and open in a lookup", (t) => {
  const k = kitchen(t);
  assert.deepEqual(route("lookup", { root: k.code, operation: "op-9" }).out, { operation: "op-9", state: "unknown", reason: "jstack has no record of this operation" });
  route("trail", decision(k.code, "op-9", "planned"));
  const rows = fs.readFileSync(path.join(k.trail, "PIL-1.tsv"), "utf8").trimEnd().split("\n").slice(1);
  assert.deepEqual(rows.map((r) => r.split("\t").slice(5)), [["planned", "", "op-9"]]);
  assert.deepEqual(route("lookup", { root: k.code, operation: "op-9" }).out, { operation: "op-9", state: "open" });
  route("trail", decision(k.code, "op-9", "opened PIL-1-S1"));
  assert.deepEqual(route("lookup", { root: k.code, operation: "op-9" }).out, { operation: "op-9", state: "done" });
});

test("a trail outside the kitchen's cards or a request with a missing or unknown field is refused and writes nothing", (t) => {
  const k = kitchen(t);
  for (const bad of [{ ...decision(k.code, "op-1", "planned"), trail: "../../escape" }, { ...decision(k.code, "op-1", "planned"), extra: "x" }]) {
    const { exit, out } = route("trail", bad);
    assert.equal(exit, 3);
    assert.ok(out.code && out.reason && out.next);
  }
  const { root: _root, ...missing } = decision(k.code, "op-1", "planned");
  assert.equal(route("trail", missing).exit, 3);
  assert.equal(fs.existsSync(k.trail), false);
  assert.equal(fs.existsSync(path.join(k.code, ".git/jstack/operations")), false);
});

// A journal as Chipolata writes it: one JSON record per line, the ready record first.
function journal(dir: string, workspace: string, grant: string, records: Record<string, unknown>[]) {
  const id = crypto.randomUUID();
  const lines = [{ type: "ready", workspace, grant, assignment: {}, version: 1, seq: 1, sessionId: id }, ...records.map((r, i) => ({ ...r, version: 1, seq: i + 2, sessionId: id }))];
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return id;
}
const notice = (kind: string, card: string, text: string) => ({ type: "notification", delivery: crypto.randomUUID(), kind, card, text });

test("R-CAPI-4 each notification reaches the pane host with its delivery ID, again after a restart, and nothing else pushes", async (t) => {
  const k = kitchen(t);
  const question = notice("question", "", "Split PIL-1 or land it whole?");
  const done = notice("done", "PIL-1", "landed and checked");
  const blocked = notice("blocked", "PIL-2", "needs your sign-off");
  journal(k.sessions, k.code, "executive-chef", [{ type: "prompt", text: "plan PIL-1" }, { type: "tool", name: "trail_append", success: true }, question, { type: "text", text: "a reply" }, done]);
  journal(k.sessions, k.code, "managed", [notice("done", "PIL-3", "a cook never pushes")]);
  journal(k.sessions, "/elsewhere", "executive-chef", [notice("done", "OTHER-1", "another kitchen's")]);

  const shown = new Map<string, Record<string, unknown>>();
  let up = true;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (b) => (body += b));
    req.on("end", () => {
      if (!up) return res.writeHead(503).end();
      const payload = JSON.parse(new URLSearchParams(body).get("payload")!);
      // The pane host drops an ID it has already shown, and acknowledges it.
      if (!shown.has(payload.delivery_id)) shown.set(payload.delivery_id, payload);
      res.writeHead(200).end();
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const env = { ...quiet, NODETERM_NODE_ID: "n1", NODETERM_HOOK_TOKEN: "t", NODETERM_HOOK_PORT: String((server.address() as AddressInfo).port) };
  const input = { root: k.code, sessions: k.sessions };

  const first = await routeAsync("push", input, env);
  assert.deepEqual(first, { exit: 0, out: { sent: [question.delivery, done.delivery], waiting: [] } });
  assert.deepEqual([...shown.keys()], [question.delivery, done.delivery]);
  assert.equal(shown.get(question.delivery)!.message, "Split PIL-1 or land it whole?");
  assert.equal(shown.get(done.delivery)!.last_assistant_message, "PIL-1 done: landed and checked");

  // A restart: a new session's record waits while the host is down, then goes; nothing acknowledged goes again.
  journal(k.sessions, k.code, "executive-chef", [blocked]);
  up = false;
  assert.deepEqual((await routeAsync("push", input, env)).out, { sent: [], waiting: [blocked.delivery] });
  up = true;
  assert.deepEqual((await routeAsync("push", input, env)).out, { sent: [blocked.delivery], waiting: [] });
  assert.equal(shown.get(blocked.delivery)!.message, "PIL-2 blocked: needs your sign-off");

  // Stopped after the host showed it but before writing it sent: it goes again with the same ID, and shows once.
  fs.rmSync(path.join(k.code, ".git/jstack/pushes", done.delivery));
  assert.deepEqual((await routeAsync("push", input, env)).out, { sent: [done.delivery], waiting: [] });
  assert.equal(shown.size, 3);

  // Outside a pane host nothing is sent, and nothing is recorded as sent.
  journal(k.sessions, k.code, "executive-chef", [notice("done", "PIL-4", "outside a pane")]);
  const outside = route("push", input).out;
  assert.equal(outside.sent.length, 0);
  assert.equal(outside.waiting.length, 1);
});
