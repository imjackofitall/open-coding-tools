// Chiperus's level-1 routes through a real installed broker: this file builds the broker as a test executable, the
// installed Bun adapter from project-read.ts, and a disposable login installation with a signed kitchen, then drives
// `__project-chef` as Chipolata does, one JSON request on stdin. Needs Go 1.27.4 and Bun 1.4.5 on PATH.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { newSeed, publicOf, signOwner, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import { prepareSpecCard } from "../executive-chef/spec-card-admission.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const gitEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", NODE_ENV: "test" };
const built = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chef-broker-")));
after(() => fs.rmSync(built, { recursive: true, force: true }));

before(() => {
  const go = spawnSync("go", ["test", "-c", "-o", path.join(built, "fixture-jstack"), "./jstack/cli/go"], {
    cwd: repoRoot, encoding: "utf8", timeout: 300_000,
    env: { ...process.env, GO111MODULE: "off", GOTOOLCHAIN: "local", GOENV: "off", GOPROXY: "off", GOSUMDB: "off", CGO_ENABLED: "0" },
  });
  assert.equal(go.status, 0, go.stderr);
  const bundle = spawnSync(process.execPath, ["build", "jstack/cli/project-read.ts", "--target=bun", "--outfile", path.join(built, "jstack-project-read.js")], {
    cwd: repoRoot, encoding: "utf8", timeout: 120_000,
  });
  assert.equal(bundle.status, 0, bundle.stderr);
});

function git(dir: string, ...args: string[]) {
  const r = spawnSync("/usr/bin/git", ["-C", dir, ...args], { env: gitEnv, encoding: "utf8", timeout: 5_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

const CONFIG = '[paths.shared]\ntrail = ".plans/trail"\n\n[team]\ncook_limit = 2\npark_minutes = 10\n';
const CARD = "---\nid: PIL-1\ntitle: A pilot card\n---\nThe card the trail rows are about.\n";

type Kitchen = { root: string; installed: string; launcher: string; code: string; plans: string; issuer: string };
function kitchen(t: TestContext): Kitchen {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chef-kitchen-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installed = path.join(root, "installed"), bin = path.join(installed, "bin");
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  fs.chmodSync(installed, 0o700);
  fs.mkdirSync(path.join(installed, "grants"));
  const launcher = path.join(bin, "fixture-jstack");
  fs.copyFileSync(path.join(built, "fixture-jstack"), launcher);
  fs.copyFileSync(process.execPath, path.join(bin, "bun"));
  fs.copyFileSync(path.join(built, "jstack-project-read.js"), path.join(bin, "jstack-project-read.js"));
  fs.chmodSync(launcher, 0o700);
  fs.chmodSync(path.join(bin, "bun"), 0o700);
  const issuer = newSeed();
  const repo = (name: string) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    git(dir, "init", "-qb", "main", "--template=");
    git(dir, "config", "user.name", "Chef fixture");
    git(dir, "config", "user.email", "chef@example.test");
    git(dir, "config", "commit.gpgSign", "false");
    writeOwnerPublic(dir, publicOf(issuer)!);
    return dir;
  };
  const plans = repo("plans");
  for (const [project, id] of [["pilot", "PIL-1"], ["beta", "BET-1"]]) {
    const cards = path.join(plans, ".plans", project, "work", "cards");
    fs.mkdirSync(cards, { recursive: true });
    fs.writeFileSync(path.join(cards, `${id}.md`), CARD.replace("PIL-1", id!));
  }
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "Two namespaces in one plans checkout");
  const common = path.join(plans, ".git"), identity = fs.statSync(common, { bigint: true });
  fs.writeFileSync(path.join(installed, "managed-destinations.json"), JSON.stringify({ version: 1, destinations: [
    { kind: "plans", root: plans, common, device: String(identity.dev), inode: String(identity.ino), ref: "refs/heads/main" },
  ] }), { mode: 0o600 });

  const code = repo("code");
  fs.writeFileSync(path.join(code, "spec.md"), "# Pilot\n\n## Work\nRequirement: REQ-PIL-01\n\nThe kitchen records its decisions.\n");
  git(code, "add", "spec.md");
  git(code, "commit", "-qm", "spec");
  fs.writeFileSync(path.join(code, "kitchen.config"), CONFIG);
  const revision = git(code, "rev-parse", "HEAD"), ref = "refs/heads/main";
  const prepared = prepareSpecCard({ code, plans, project: "pilot", ref, spec: "spec.md", check: "true", requirement: "REQ-PIL-01",
    managed: { integrationRef: ref, paths: ["spec.md"], actions: ["assign"], checkRevision: revision } });
  const digest = createHash("sha256").update(prepared.checkoutPayload).digest("hex");
  fs.writeFileSync(path.join(prepared.directory, "spec-card-checkout.json"),
    JSON.stringify({ payload: prepared.checkoutPayload, signature: signOwner(issuer, "spec-card-checkout", "", digest) }));
  const registered = spawnSync(launcher, ["__fixture-register", code], { input: issuer, env: gitEnv, encoding: "utf8", timeout: 10_000 });
  assert.equal(registered.status, 0, registered.stderr);
  return { root, installed, launcher, code, plans, issuer };
}

type Answer = { exit: number | null; out: Record<string, any> };
function chef(k: Kitchen, route: string, request: object, env: NodeJS.ProcessEnv = gitEnv): Answer {
  const r = spawnSync(k.launcher, ["__project-chef", route], { input: JSON.stringify(request), env, encoding: "utf8", timeout: 30_000 });
  return { exit: r.status, out: JSON.parse(r.stdout || "{}") };
}
async function chefAsync(k: Kitchen, route: string, request: object, env: NodeJS.ProcessEnv): Promise<Answer> {
  const child = spawn(k.launcher, ["__project-chef", route], { env });
  let stdout = "";
  child.stdout.on("data", (b) => (stdout += b));
  child.stdin.end(JSON.stringify(request));
  const [exit] = await once(child, "close");
  return { exit, out: JSON.parse(stdout || "{}") };
}

const row = (k: Kitchen, operation: string, result: string, why = "one slice is enough", trail = "PIL-1") =>
  ({ root: k.code, operation, trail, phase: "plan", decision: "open one cook for PIL-1", why, evidence: "PIL-1's brief", result });
const commits = (k: Kitchen) => Number(git(k.plans, "rev-list", "--count", "HEAD"));
const trailFile = (k: Kitchen, card = "PIL-1") => git(k.plans, "show", `HEAD:.plans/pilot/trail/${card}.tsv`).split("\n");
const recordFile = (k: Kitchen, id: string) => path.join(k.code, ".git/jstack/operations", `${createHash("sha256").update(id).digest("hex")}.json`);

test("the installed kitchen route reports the bound kitchen, and refuses a checkout with no installation", (t) => {
  const k = kitchen(t);
  const { exit, out } = chef(k, "kitchen", { root: k.code });
  assert.equal(exit, 0);
  assert.equal(out.kitchen, "pilot");
  assert.equal(out.grant, "approved");
  assert.equal(out.trail, path.join(k.plans, ".plans/pilot/trail"));
  assert.deepEqual([out.on, out.cooks, out.problems], [true, { working: 0, parked: 0 }, []]);
  assert.ok(out.defaults.some((d: string) => d.startsWith("on:")) && out.defaults.some((d: string) => d.startsWith("parked:")));

  const stranger = path.join(k.root, "stranger");
  fs.mkdirSync(stranger);
  git(stranger, "init", "-qb", "main", "--template=");
  fs.writeFileSync(path.join(stranger, "kitchen.config"), CONFIG);
  for (const [root, code] of [[stranger, "no-installation"], [path.join(k.code, "sub"), "not-a-kitchen"], ["relative", "not-a-kitchen"]]) {
    const refused = chef(k, "kitchen", { root });
    assert.equal(refused.exit, 3);
    assert.equal(refused.out.code, code);
    assert.ok(refused.out.reason && refused.out.next);
  }
});

test("R-CAPI-5 a repeated operation returns the first reply and writes no second row", (t) => {
  const k = kitchen(t);
  const start = commits(k), codeHead = git(k.code, "rev-parse", "HEAD");
  const first = chef(k, "trail", row(k, "op-1", "planned"));
  assert.equal(first.exit, 0, JSON.stringify(first.out));
  assert.deepEqual(first.out.result.row, "planned");
  assert.equal(commits(k), start + 1);
  assert.deepEqual(chef(k, "trail", row(k, "op-1", "planned")), first);
  assert.equal(commits(k), start + 1);
  // The result row shares the ID but is its own write: one more commit, holding only the trail file.
  assert.equal(chef(k, "trail", row(k, "op-1", "opened PIL-1-S1")).out.result.row, "result");
  assert.equal(commits(k), start + 2);
  assert.equal(git(k.plans, "show", "--format=", "--name-only", "HEAD"), ".plans/pilot/trail/PIL-1.tsv");
  assert.match(git(k.plans, "log", "-1", "--format=%B"), /^Plans-Operation: op-1:result$/m);
  const rows = trailFile(k);
  assert.equal(rows[0], "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\toperation");
  assert.deepEqual(rows.slice(1).filter(Boolean).map((r) => r.split("\t").slice(5)), [["planned", "", "op-1"], ["opened PIL-1-S1", "", "op-1"]]);
  assert.equal(git(k.code, "rev-parse", "HEAD"), codeHead);
  assert.equal(git(k.plans, "status", "--porcelain"), "");
});

test("R-JSTK-11 a repeated operation with other words is refused as a conflict and changes nothing", (t) => {
  const k = kitchen(t);
  chef(k, "trail", row(k, "op-1", "planned"));
  const head = git(k.plans, "rev-parse", "HEAD"), record = fs.readFileSync(recordFile(k, "op-1:planned"), "utf8");
  const conflict = chef(k, "trail", row(k, "op-1", "planned", "a different reason"));
  assert.equal(conflict.exit, 3);
  assert.equal(conflict.out.code, "operation-conflict");
  assert.ok(conflict.out.reason && conflict.out.next);
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(fs.readFileSync(recordFile(k, "op-1:planned"), "utf8"), record);
});

test("a repeat after a stop before the reply, or before the commit, finishes it with exactly one commit", (t) => {
  const k = kitchen(t);
  const start = commits(k);
  const first = chef(k, "trail", row(k, "op-1", "planned")).out;
  const file = recordFile(k, "op-1:planned");
  const { reply: _reply, ...committed } = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify(committed));
  assert.deepEqual(chef(k, "lookup", { root: k.code, operation: "op-1" }).out.state, "unknown");
  assert.deepEqual(chef(k, "trail", row(k, "op-1", "planned")).out, first);
  assert.equal(commits(k), start + 1);

  chef(k, "trail", row(k, "op-2", "planned"));
  const second = recordFile(k, "op-2:planned");
  const { reply: _r, base: _b, prepared: _p, ...begun } = JSON.parse(fs.readFileSync(second, "utf8"));
  git(k.plans, "reset", "-q", "--hard", "HEAD~1");
  fs.writeFileSync(second, JSON.stringify(begun));
  assert.equal(chef(k, "trail", row(k, "op-2", "planned")).exit, 0);
  assert.equal(commits(k), start + 2);
  assert.equal(trailFile(k).filter((r) => r.endsWith("\top-2")).length, 1);
});

test("a planned row with no result shows planned; its lookup answers planned and fences it, and a result row still closes it as never sent", (t) => {
  const k = kitchen(t);
  const lookup = () => chef(k, "lookup", { root: k.code, operation: "op-9" }).out;
  const planned = chef(k, "trail", row(k, "op-9", "planned"));
  const rows = () => trailFile(k).filter(Boolean).slice(1).map((r) => r.split("\t").slice(5));
  assert.deepEqual(rows(), [["planned", "", "op-9"]]);
  assert.deepEqual(lookup(), { operation: "op-9", status: "done", state: "planned" });
  assert.ok(fs.existsSync(recordFile(k, "op-9:fence")));
  // The planned row itself replays; only new requests under the key are fenced.
  assert.deepEqual(chef(k, "trail", row(k, "op-9", "planned")), planned);
  assert.equal(chef(k, "trail", row(k, "op-9", "never sent: fenced after a restart")).exit, 0);
  assert.deepEqual(rows(), [["planned", "", "op-9"], ["never sent: fenced after a restart", "", "op-9"]]);
});

test("a lookup that answers unknown fences the key, so a planned row arriving later is refused as fenced and writes nothing", (t) => {
  const k = kitchen(t);
  assert.deepEqual(chef(k, "lookup", { root: k.code, operation: "op-3" }).out, { operation: "op-3", status: "done", state: "unknown" });
  const head = git(k.plans, "rev-parse", "HEAD");
  const late = chef(k, "trail", row(k, "op-3", "planned"));
  assert.equal(late.exit, 3);
  assert.equal(late.out.code, "fenced");
  assert.ok(late.out.reason && late.out.next);
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(fs.existsSync(recordFile(k, "op-3:planned")), false);
});

test("a lookup after the action's request arrived answers open, then answered with its reply", (t) => {
  const k = kitchen(t);
  const lookup = () => chef(k, "lookup", { root: k.code, operation: "op-7" }).out;
  // An action route, such as level 2's open_cook, writes its operation record before acting and its reply after.
  const action = { id: "op-7", operation: "op-7", route: "open_cook", actor: "executive-chef", digest: "0".repeat(64) };
  fs.mkdirSync(path.dirname(recordFile(k, "op-7")), { recursive: true });
  fs.writeFileSync(recordFile(k, "op-7"), JSON.stringify(action));
  assert.deepEqual(lookup(), { operation: "op-7", status: "done", state: "open" });
  fs.writeFileSync(recordFile(k, "op-7"), JSON.stringify({ ...action, reply: { operation: "op-7", status: "done", result: { station: "PIL-1-S1" } } }));
  const answered = lookup();
  assert.equal(answered.state, "answered");
  assert.deepEqual(answered.reply.result, { station: "PIL-1-S1" });
  assert.equal(fs.existsSync(recordFile(k, "op-7:fence")), false);
});

test("get_record answers a trail row's or an action's record by ID, and says when none arrived", (t) => {
  const k = kitchen(t);
  chef(k, "trail", row(k, "op-1", "planned"));
  const record = chef(k, "record", { root: k.code, record: "op-1:planned" }).out;
  assert.deepEqual([record.id, record.route, record.actor], ["op-1:planned", "trail", "executive-chef"]);
  assert.equal(record.prepared, git(k.plans, "rev-parse", "HEAD"));
  assert.equal(chef(k, "record", { root: k.code, record: "op-7" }).out.state, "unknown");
  assert.equal(chef(k, "record", { root: k.code, record: "op-1:other" }).exit, 3);
});

test("a well-formed card outside the kitchen's namespace, or a malformed request, is refused and writes nothing", (t) => {
  const k = kitchen(t);
  const head = git(k.plans, "rev-parse", "HEAD");
  for (const card of ["OTHER-9", "BET-1"]) {
    const refused = chef(k, "trail", row(k, "op-1", "planned", "w", card));
    assert.equal(refused.exit, 3, JSON.stringify(refused.out));
    assert.equal(refused.out.code, "outside-grant");
  }
  const { why: _why, ...missing } = row(k, "op-2", "planned");
  for (const bad of [missing, { ...row(k, "op-2", "planned"), extra: "x" }, row(k, "op-2", "planned", "w", "../../x")])
    assert.equal(chef(k, "trail", bad).exit, 3);
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(fs.existsSync(path.join(k.code, ".git/jstack/operations")), false);
});

test("R-CAPI-4 each notification goes to the pane host with its delivery ID, counts as sent only on its acknowledgement, and goes again after a restart", async (t) => {
  const k = kitchen(t);
  const sessions = path.join(k.installed, ".chipolata-sessions");
  fs.mkdirSync(sessions, { mode: 0o700 });
  const journal = (workspace: string, grant: string, records: Record<string, unknown>[]) => {
    const id = randomUUID();
    const lines = [{ type: "ready", workspace, grant, assignment: {}, version: 1, seq: 1, sessionId: id }, ...records.map((r, i) => ({ ...r, version: 1, seq: i + 2, sessionId: id }))];
    fs.writeFileSync(path.join(sessions, `${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  };
  const notice = (kind: string, card: string, text: string) => ({ type: "notification", delivery: randomUUID(), kind, card, text });
  const question = notice("question", "", "Split PIL-1 or land it whole?"), done = notice("done", "PIL-1", "landed and checked");
  journal(k.code, "executive-chef", [{ type: "prompt", text: "plan" }, { type: "tool", name: "trail_append", success: true }, question, { type: "text", text: "a reply" }, done]);
  journal(k.code, "managed", [notice("done", "PIL-3", "a cook never pushes")]);
  journal("/elsewhere", "executive-chef", [notice("done", "OTHER-1", "another kitchen's")]);

  // nodeterm's hook receiver as it ships: 403 for a forged node token, otherwise 204, and no reading or
  // deduplicating of delivery IDs, so a repeat shows again.
  const received: Record<string, any>[] = [];
  let token = "node-token";
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (b) => (body += b));
    req.on("end", () => {
      if (req.headers["x-nodeterm-node-token"] !== token) return res.writeHead(403).end();
      received.push(JSON.parse(new URLSearchParams(body).get("payload")!));
      res.writeHead(204).end();
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const tokens = path.join(k.root, "tokens");
  fs.mkdirSync(tokens);
  fs.writeFileSync(path.join(tokens, "n1"), "node-token\n");
  const env = { ...gitEnv, NODETERM_NODE_ID: "n1", NODETERM_HOOK_TOKEN: "t", NODETERM_NODE_TOKEN_DIR: tokens, NODETERM_HOOK_PORT: String((server.address() as AddressInfo).port) };

  token = "rotated";
  assert.deepEqual((await chefAsync(k, "push", { root: k.code }, env)).out, { sent: [], waiting: [question.delivery, done.delivery] });
  assert.equal(received.length, 0);
  token = "node-token";
  assert.deepEqual((await chefAsync(k, "push", { root: k.code }, env)).out, { sent: [question.delivery, done.delivery], waiting: [] });
  assert.deepEqual(received.map((p) => [p.delivery_id, p.message ?? p.last_assistant_message]),
    [[question.delivery, "Split PIL-1 or land it whole?"], [done.delivery, "PIL-1 done: landed and checked"]]);
  assert.deepEqual((await chefAsync(k, "push", { root: k.code }, env)).out, { sent: [], waiting: [] });
  // A restart after the host showed it but before jstack wrote it sent: it goes again, with the same ID.
  fs.rmSync(path.join(k.code, ".git/jstack/pushes", done.delivery));
  assert.deepEqual((await chefAsync(k, "push", { root: k.code }, env)).out, { sent: [done.delivery], waiting: [] });
  assert.equal(received.at(-1)!.delivery_id, done.delivery);
  // Outside a pane host nothing is sent and nothing is marked sent.
  journal(k.code, "executive-chef", [notice("blocked", "PIL-1", "needs your sign-off")]);
  assert.equal(chef(k, "push", { root: k.code }).out.waiting.length, 1);
});
