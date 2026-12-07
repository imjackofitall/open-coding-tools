// Chiperus's level-1 routes through a real installed broker: this file builds the broker as a test executable, the
// installed Bun adapter from project-read.ts, and a disposable login installation with a signed kitchen and an actor
// grant, then drives `__project-chef` as Chipolata does, one signed request on stdin. Chiperus's key is made here, as
// Chipolata makes it, and only its public half reaches jstack. Needs Go 1.27.4 and Bun 1.4.5 on PATH.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import fs from "node:fs";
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
const SAMPLE = fs.readFileSync(new URL("fixtures/kitchen/.plans/studio/cards/PS-13.md", import.meta.url), "utf8");
const card = (id: string, area: string) => SAMPLE.replace(/^id: .*$/m, `id: ${id}`).replace(/^area: .*$/m, `area: ${area}`);

/** Chiperus's key as Chipolata keeps it: an Ed25519 seed, and the public key it names to the chef. */
type Actor = { seed: string; key: string };
type Kitchen = { root: string; installed: string; launcher: string; code: string; plans: string; issuer: string; actor: Actor; id: string };

function newActor(): Actor {
  const seed = randomBytes(32).toString("hex");
  const der = createPublicKey(privateKey(seed)).export({ format: "der", type: "spki" });
  return { seed, key: der.subarray(-32).toString("hex") };
}
const privateKey = (seed: string) =>
  createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });

function kitchen(t: TestContext, adopt = true): Kitchen {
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
  for (const [project, id, prefix] of [["pilot", "PIL-1", "PIL"], ["beta", "BET-1", "BET"]]) {
    const area = path.join(plans, ".plans", project!, "work");
    fs.mkdirSync(path.join(area, "cards"), { recursive: true });
    fs.writeFileSync(path.join(area, "README.md"), `---\ntitle: Work\nprefix: ${prefix}\nstatus: active\n---\n`);
    fs.writeFileSync(path.join(area, "cards", `${id}.md`), card(id!, "work"));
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
  const k: Kitchen = { root, installed, launcher, code, plans, issuer, actor: newActor(), id: "" };
  grant(k, k.actor);
  if (adopt) {
    const adopted = chefCommand(k, "__fixture-plans-adopt", k.code, git(plans, "rev-parse", "HEAD"));
    assert.equal(adopted.status, 0, adopted.stdout + adopted.stderr);
  }
  k.id = chef(k, "kitchen_status", {}).out.result.kitchen;
  return k;
}

/** Runs one of the chef's own commands in the fixture, signed as the fixture chef. */
function chefCommand(k: Kitchen, verb: string, ...args: string[]) {
  return spawnSync(k.launcher, [verb, ...args], { input: k.issuer, env: gitEnv, encoding: "utf8", timeout: 30_000 });
}

/** The chef grants Chiperus the public key it named, at the next generation. */
function grant(k: Kitchen, actor: Actor): number {
  const r = chefCommand(k, "__fixture-actor-grant", k.code, actor.key);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout).generation;
}

type Signing = { actor?: Actor; time?: number; route?: string; root?: string };
function envelope(k: Kitchen, route: string, request: object, s: Signing = {}) {
  const actor = s.actor ?? k.actor;
  const signed = JSON.stringify({ route: s.route ?? route, root: s.root ?? k.code, key: actor.key, time: s.time ?? Math.floor(Date.now() / 1000), request });
  const signature = sign(null, Buffer.concat([Buffer.from("jstack-chiperus-request-v1\0"), Buffer.from(signed)]), privateKey(actor.seed)).toString("base64");
  return { signed, signature };
}

type Answer = { exit: number | null; out: Record<string, any>; raw: string };
function send(k: Kitchen, route: string, body: object): Answer {
  const r = spawnSync(k.launcher, ["__project-chef", route], { input: JSON.stringify(body), env: gitEnv, encoding: "utf8", timeout: 30_000 });
  return { exit: r.status, out: JSON.parse(r.stdout || "{}"), raw: r.stdout };
}
const chef = (k: Kitchen, route: string, request: object, s?: Signing) => send(k, route, envelope(k, route, request, s));

/** A trail row: its own request ID, the operation it is about, and its phase. */
const row = (request: string, operation: string, result = "", o: { why?: string; card?: string } = {}) => ({
  request, operation, phase: result ? "result" : "planned", card: o.card ?? "PIL-1", decision: "open one cook for PIL-1",
  why: o.why ?? "one slice is enough", evidence: "PIL-1's brief", result,
});
const commits = (k: Kitchen) => Number(git(k.plans, "rev-list", "--count", "HEAD"));
const trailFile = (k: Kitchen, name = "PIL-1") => git(k.plans, "show", `HEAD:.plans/pilot/trail/${name}.tsv`).split("\n");
const records = (k: Kitchen) => path.join(k.code, ".git/jstack/operations");
const recordFor = (k: Kitchen, id: string) => path.join(records(k), `${createHash("sha256").update(`${k.id}/chiperus/${id}`).digest("hex")}.json`);
const readRecord = (k: Kitchen, id: string) => JSON.parse(fs.readFileSync(recordFor(k, id), "utf8"));
const lookup = (k: Kitchen, operation: string) => chef(k, "lookup", { operation });
const trail = (k: Kitchen, request: Partial<{ card: string; after: string; limit: number; unfinished: boolean }> = {}) =>
  chef(k, "read_trail", { card: "", after: "", limit: 100, unfinished: false, ...request });
type TrailRow = { request: string; operation: string; phase: string; card: string; result: string; commit: string };
const rowsOf = (a: Answer) => a.out.result.rows as TrailRow[];
const journal = (k: Kitchen) => {
  const dir = path.join(k.installed, "grants/plans-commits");
  return path.join(dir, fs.readdirSync(dir)[0]!);
};

test("the kitchen route reports the bound kitchen to its signed Chiperus, and refuses a checkout with no installation", (t) => {
  const k = kitchen(t);
  const { exit, out } = chef(k, "kitchen", {});
  assert.equal(exit, 0, JSON.stringify(out));
  assert.equal(out.status, "done");
  assert.equal(out.result.kitchen, "pilot");
  assert.equal(out.result.trail, path.join(k.plans, ".plans/pilot/trail"));
  assert.deepEqual(out.result.problems, []);
  assert.equal("cooks" in out.result || "on" in out.result, false);

  const stranger = path.join(k.root, "stranger");
  fs.mkdirSync(stranger);
  git(stranger, "init", "-qb", "main", "--template=");
  for (const [root, code] of [[stranger, "no-installation"], [path.join(k.code, "sub"), "not-a-kitchen"], ["relative", "not-a-kitchen"]]) {
    const refused = chef(k, "kitchen", {}, { root });
    assert.equal(refused.exit, 3);
    assert.equal(refused.out.code, code);
    assert.ok(refused.out.reason && refused.out.next);
  }
});

test("kitchen_status at level 1 reports the switch off and unrecorded, no cooks, the settings and the log's place", (t) => {
  const k = kitchen(t);
  // A held, fresh station lease is not a cook: level 1 admits nothing.
  const admin = path.join(k.code, ".git/worktrees/PIL-1-S1");
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(admin, "gitdir"), path.join(k.code, ".stations/PIL-1-S1/.git") + "\n");
  fs.writeFileSync(path.join(admin, "jstack-lease.json"), JSON.stringify({ holder: "omp-cook" }));
  const events = spawnSync(k.launcher, ["__fixture-events", k.code], { input: JSON.stringify([
    { time: "2026-12-07T00:00:00Z", operation: `${k.id}/chef/c1`, kind: "card", subject: "PIL-1", outcome: "changed", record: "", step: 1, closes: "", final: true },
  ]), env: gitEnv, encoding: "utf8" });
  assert.equal(events.status, 0, events.stderr);
  const { exit, out } = chef(k, "kitchen_status", {});
  assert.equal(exit, 0, JSON.stringify(out));
  const binding = createHash("sha256").update(fs.readFileSync(path.join(k.code, ".git/jstack/spec-card-checkout.json"))).digest("hex");
  const epoch = fs.readFileSync(path.join(k.code, ".git/jstack/events/epoch"), "utf8").replaceAll('"', "");
  assert.match(k.id, /^pilot\.[0-9a-f]{16}$/);
  assert.deepEqual(out.result, {
    kitchen: k.id, name: "pilot", binding, level: 1, switch: { state: "off", recorded: false, since: "" },
    cooks: { working: 0, quiet: 0, parked: 0, stopped: 0 }, cook_limit: 2, park_minutes: 10, cook_model: null, epoch, seq: 1,
  });
});

test("R-JSTK-21 an unsigned request, another key's, a retired key's, a stale one or one for another route is refused and writes nothing", (t) => {
  const k = kitchen(t);
  const before = commits(k);
  const old = k.actor;
  k.actor = newActor();
  assert.equal(grant(k, k.actor), 2);
  const stranger = newActor();
  const planned = row("r-1", "op-1");
  const cases: [string, Answer][] = [
    ["unsigned", send(k, "trail_append", planned)],
    ["unsigned", send(k, "trail_append", { signed: JSON.stringify({ route: "trail_append", root: k.code, key: k.actor.key, time: Math.floor(Date.now() / 1000), request: planned }), signature: "" })],
    ["bad-signature", send(k, "trail_append", { ...envelope(k, "trail_append", planned, { actor: stranger }), signed: envelope(k, "trail_append", planned).signed })],
    ["stale-grant", chef(k, "trail_append", planned, { actor: old })],
    ["stale-request", chef(k, "trail_append", planned, { time: Math.floor(Date.now() / 1000) - 120 })],
    ["unsigned", send(k, "trail_append", envelope(k, "trail_append", planned, { route: "kitchen" }))],
  ];
  for (const [code, answer] of cases) {
    assert.equal(answer.exit, 3, JSON.stringify(answer.out));
    assert.equal(answer.out.code, code);
  }
  assert.equal(commits(k), before);
  assert.equal(fs.existsSync(records(k)), false);
  assert.equal(chef(k, "trail_append", planned).exit, 0);
  assert.equal(commits(k), before + 1);
  const record = readRecord(k, "r-1");
  assert.deepEqual([record.id, record.caller, record.route, JSON.parse(JSON.stringify(record.authority)).generation], [`${k.id}/chiperus/r-1`, "chiperus", "trail_append", 2]);
  assert.match(git(k.plans, "log", "-1", "--format=%B"), /^Plans-Actor: chiperus\/\S+ generation 2$/m);
});

test("a kitchen with no actor grant, or a revoked one, refuses every request", (t) => {
  const k = kitchen(t);
  const revoked = chefCommand(k, "__fixture-actor-revoke", k.code);
  assert.equal(revoked.status, 0, revoked.stdout + revoked.stderr);
  assert.deepEqual([JSON.parse(revoked.stdout).generation, JSON.parse(revoked.stdout).publicKey], [2, ""]);
  assert.equal(chef(k, "kitchen", {}).out.code, "revoked");
  fs.rmSync(path.join(k.installed, "grants/actors"), { recursive: true });
  assert.equal(chef(k, "kitchen", {}).out.code, "no-actor-grant");
});

test("R-CAPI-5 a repeated request returns its first reply byte for byte and writes no second row; the row's key is its subject and phase", (t) => {
  const k = kitchen(t);
  const start = commits(k), codeHead = git(k.code, "rev-parse", "HEAD");
  const first = chef(k, "trail_append", row("r-1", "op-1"));
  assert.equal(first.exit, 0, first.raw);
  const commit = git(k.plans, "rev-parse", "HEAD");
  assert.deepEqual(first.out, { operation: "r-1", id: `${k.id}/chiperus/r-1`, status: "done", result: { row: { operation: "op-1", phase: "planned" }, commit } });
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).raw, first.raw);
  assert.equal(commits(k), start + 1);
  assert.equal(chef(k, "trail_append", row("r-2", "op-1", "opened PIL-1-S1")).out.result.row.phase, "result");
  assert.equal(commits(k), start + 2);
  assert.equal(git(k.plans, "show", "--format=", "--name-only", "HEAD"), ".plans/pilot/trail/PIL-1.tsv");
  assert.match(git(k.plans, "log", "-1", "--format=%B"), new RegExp(`^Plans-Operation: ${k.id}/chiperus/r-2$`, "m"));
  assert.equal(trailFile(k)[0], "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\toperation\trequest");
  assert.deepEqual(trailFile(k).slice(1).filter(Boolean).map((r) => r.split("\t").slice(5)), [["", "", "op-1", "r-1"], ["opened PIL-1-S1", "", "op-1", "r-2"]]);
  assert.equal(git(k.code, "rev-parse", "HEAD"), codeHead);
  assert.equal(git(k.plans, "status", "--porcelain"), "");

  // Another request for a row key already written, or a request ID again with other words, is a conflict.
  const head = git(k.plans, "rev-parse", "HEAD");
  const again = chef(k, "trail_append", row("r-3", "op-1"));
  assert.deepEqual([again.exit, again.out.code], [3, "conflict"]);
  const other = chef(k, "trail_append", row("r-1", "op-1", "", { why: "a different reason" }));
  assert.deepEqual([other.exit, other.out.code], [3, "conflict"]);
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).raw, first.raw);
});

test("read_trail reads the whole kitchen or one card at the tip, newest first by page, and unfinished decisions oldest first", (t) => {
  const k = kitchen(t);
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).exit, 0);
  assert.equal(chef(k, "trail_append", row("r-2", "op-2", "", { card: "" })).exit, 0);
  assert.equal(chef(k, "trail_append", row("r-3", "op-1", "opened PIL-1-S1")).exit, 0);
  assert.equal(chef(k, "trail_append", row("r-4", "op-4")).exit, 0);
  const tip = git(k.plans, "rev-parse", "HEAD");
  // The checked-out files are a view: an unsaved edit there changes nothing any route reads.
  fs.appendFileSync(path.join(k.plans, ".plans/pilot/trail/PIL-1.tsv"), "garbage\n");

  const first = trail(k, { limit: 3 });
  assert.equal(first.exit, 0, first.raw);
  assert.equal(first.out.result.tip, tip);
  assert.deepEqual(rowsOf(first).map((r) => r.request), ["r-4", "r-3", "r-2"]);
  assert.equal(first.out.result.next, `${tip}:3`);
  const kitchenRow = first.out.result.rows[2];
  assert.deepEqual(kitchenRow, { request: "r-2", operation: "op-2", phase: "planned", card: "", decision: "open one cook for PIL-1",
    why: "one slice is enough", evidence: "PIL-1's brief", result: "", commit: git(k.plans, "rev-parse", "HEAD~2") });
  assert.equal(git(k.plans, "show", "--format=", "--name-only", "HEAD~2"), ".plans/pilot/trail/kitchen.tsv");
  // The next page reads the same tip, even after another row lands.
  // The writer leaves a path with unsaved changes alone, so the chef's edit goes before the next row lands.
  git(k.plans, "checkout", "--", ".plans/pilot/trail/PIL-1.tsv");
  assert.equal(chef(k, "trail_append", row("r-5", "op-4", "parked")).exit, 0);
  const second = trail(k, { limit: 3, after: first.out.result.next });
  assert.deepEqual([rowsOf(second).map((r) => r.request), second.out.result.next, second.out.result.tip], [["r-1"], "", tip]);

  assert.deepEqual(rowsOf(trail(k, { card: "PIL-1" })).map((r) => r.request), ["r-5", "r-4", "r-3", "r-1"]);
  assert.deepEqual(rowsOf(trail(k, { unfinished: true })).map((r) => r.operation), ["op-2"]);
  assert.equal(trail(k, { limit: 0 }).out.code, "bad-request");
  assert.equal(trail(k, { after: "not-a-cursor" }).out.code, "bad-request");
});

test("lookup answers each state in the envelope, and fences only a planned or unknown key", (t) => {
  const k = kitchen(t);
  const id = (op: string) => `${k.id}/chiperus/${op}`;
  // A planned row for op-1 with no request for op-1 yet: planned, fenced.
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).exit, 0);
  const planned = lookup(k, "op-1");
  assert.equal(planned.exit, 0, planned.raw);
  assert.deepEqual(planned.out, { operation: "op-1", id: id("op-1"), status: "done", result: { state: "planned", id: id("op-1"), receipt: null, outcome: null, fenced: true } });
  // Nothing at all: unknown, fenced. A second lookup finds the fence.
  assert.deepEqual(lookup(k, "op-9").out.result, { state: "unknown", id: id("op-9"), receipt: null, outcome: null, fenced: true });
  assert.deepEqual(lookup(k, "op-9").out.result, { state: "fenced", id: id("op-9"), receipt: "fenced", outcome: null, fenced: true });
  // A request that finished: answered with its receipt and outcome, and not fenced.
  const done = chef(k, "trail_append", row("r-2", "op-2"));
  const answered = lookup(k, "r-2").out.result;
  assert.deepEqual(answered, { state: "answered", id: id("r-2"), receipt: done.out, outcome: done.out, fenced: false });
  assert.deepEqual(chef(k, "trail_append", row("r-2", "op-2")).out, done.out);
  // A request still being carried: open.
  const live = JSON.parse(fs.readFileSync(recordFor(k, "r-2"), "utf8"));
  fs.writeFileSync(recordFor(k, "r-2"), JSON.stringify({ ...live, receipt: undefined, outcome: undefined, claim: { pid: process.pid, renewed: new Date().toISOString() } }));
  assert.equal(lookup(k, "r-2").out.result.state, "open");
  assert.deepEqual(chef(k, "trail_append", row("r-2", "op-2")).out, { operation: "r-2", id: id("r-2"), status: "open" });
});

test("R-JSTK-12 a request a lookup fenced is refused as fenced, and the result row closing it as never sent is accepted", (t) => {
  const k = kitchen(t);
  assert.equal(chef(k, "trail_append", row("r-1", "note-7")).exit, 0);
  assert.equal(lookup(k, "note-7").out.result.state, "planned");
  const head = git(k.plans, "rev-parse", "HEAD");
  // The request the planned row was about arrives late, under its operation ID: fenced.
  const late = chef(k, "trail_append", { ...row("note-7", "about-PIL-1"), card: "PIL-1" });
  assert.deepEqual([late.exit, late.out.code, late.out.operation], [3, "fenced", "note-7"]);
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(chef(k, "trail_append", row("r-2", "note-7", "never sent: fenced after a restart")).exit, 0);
  assert.deepEqual(trail(k, { unfinished: true }).out.result.rows, []);
});

test("R-JSTK-45 a lookup and the request it asks about, arriving together for a key with no record, never both win", async (t) => {
  const k = kitchen(t);
  const run = (route: string, request: object) => {
    const { promise, resolve } = Promise.withResolvers<Answer["out"]>();
    const child = spawn(k.launcher, ["__project-chef", route], { env: gitEnv });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => resolve(JSON.parse(out)));
    child.stdin.end(JSON.stringify(envelope(k, route, request)));
    return promise;
  };
  for (let i = 0; i < 6; i += 1) {
    const op = `race-${i}`;
    const [request, looked] = await Promise.all([run("trail_append", row(op, `about-${i}`, "", { card: "" })), run("lookup", { operation: op })]);
    const ran = request.status === "done";
    assert.equal(ran, !looked.result.fenced, JSON.stringify({ request, looked }));
    assert.equal(request.code === "fenced", looked.result.fenced, JSON.stringify({ request, looked }));
  }
});

test("a row committed before a stop finishes from its record even after the grant changed; one not committed is refused as revoked", (t) => {
  const k = kitchen(t);
  const start = commits(k);
  const first = chef(k, "trail_append", row("r-1", "op-1"));
  const { receipt: _r, outcome: _o, claim: _c, ...committed } = readRecord(k, "r-1");
  fs.writeFileSync(recordFor(k, "r-1"), JSON.stringify(committed));
  // A second request is recorded, then the host stops before the branch moves.
  const begun = { ...committed, id: `${k.id}/chiperus/r-2`, request: row("r-2", "op-2"), effects: undefined, expects: undefined };
  begun.digest = createHash("sha256").update(JSON.stringify(row("r-2", "op-2"))).digest("hex");
  fs.writeFileSync(recordFor(k, "r-2"), JSON.stringify(begun));
  // The chef rotates Chiperus's key. The same principal, under its new key, repeats both.
  k.actor = newActor();
  grant(k, k.actor);
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).raw, first.raw);
  const refused = chef(k, "trail_append", row("r-2", "op-2"));
  assert.deepEqual([refused.exit, refused.out.code], [3, "revoked"]);
  assert.equal(commits(k), start + 1);
  assert.deepEqual(lookup(k, "r-2").out.result.receipt, refused.out);
});

test("a row stopped after its record but before the branch moved is carried on once by its repeat", (t) => {
  const k = kitchen(t);
  const start = commits(k);
  chef(k, "trail_append", row("r-0", "op-0"));
  const { receipt: _r, outcome: _o, claim: _c, effects: _e, expects: _x, ...record } = readRecord(k, "r-0");
  const begun = { ...record, id: `${k.id}/chiperus/r-2`, request: row("r-2", "op-2"), digest: createHash("sha256").update(JSON.stringify(row("r-2", "op-2"))).digest("hex") };
  fs.writeFileSync(recordFor(k, "r-2"), JSON.stringify(begun));
  const again = chef(k, "trail_append", row("r-2", "op-2"));
  assert.equal(again.exit, 0, again.raw);
  assert.equal(chef(k, "trail_append", row("r-2", "op-2")).raw, again.raw);
  assert.equal(commits(k), start + 2);
  assert.equal(trailFile(k).filter((r) => r.endsWith("\tr-2")).length, 1);
});

test("a Git inspection error is reported, never read as not committed, and nothing is fenced or written", (t) => {
  const k = kitchen(t);
  chef(k, "trail_append", row("r-1", "op-1"));
  const { receipt: _r, outcome: _o, claim: _c, ...record } = readRecord(k, "r-1");
  // The record names a prepared commit Git has no object for: merge-base cannot answer.
  record.effects[0].after = "0".repeat(40);
  fs.writeFileSync(recordFor(k, "r-1"), JSON.stringify(record));
  const head = git(k.plans, "rev-parse", "HEAD"), saved = fs.readFileSync(recordFor(k, "r-1"), "utf8");
  for (const answer of [lookup(k, "r-1"), chef(k, "trail_append", row("r-1", "op-1"))]) {
    assert.equal(answer.exit, 2, answer.raw);
    assert.equal(answer.out.status, "failed");
  }
  assert.equal(fs.readFileSync(recordFor(k, "r-1"), "utf8"), saved);
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
});

test("the writer's tip is recovered from an applied receipt alone, after a stop between the receipt and the tip", (t) => {
  const k = kitchen(t);
  const tipFile = path.join(journal(k), "writer-tip.json");
  const before = fs.readFileSync(tipFile, "utf8"), stamp = fs.statSync(tipFile).mtime;
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).exit, 0);
  // As if the host stopped after renaming the pending intent to its receipt, before recording the tip.
  fs.writeFileSync(tipFile, before);
  fs.utimesSync(tipFile, stamp, stamp);
  const next = chef(k, "trail_append", row("r-2", "op-2"));
  assert.equal(next.exit, 0, next.raw);
  assert.equal(JSON.parse(fs.readFileSync(tipFile, "utf8")).commit, git(k.plans, "rev-parse", "HEAD"));
});

test("R-PLANS-11 a commit the writer did not make is refused by name until the chef adopts it whole, by the namespace's real layout", (t) => {
  const k = kitchen(t, false);
  const tip = git(k.plans, "rev-parse", "HEAD");
  const unadopted = chef(k, "trail_append", row("r-1", "op-1"));
  assert.equal(unadopted.out.code, "foreign-commit");
  assert.match(unadopted.out.reason, new RegExp(tip));
  assert.equal(chefCommand(k, "__fixture-plans-adopt", k.code, tip).status, 0);
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).exit, 0);

  // A direct commit with a card in an area that has no README: refused by name, and not adoptable until fixed.
  const loose = path.join(k.plans, ".plans/pilot/loose/cards");
  fs.mkdirSync(loose, { recursive: true });
  fs.writeFileSync(path.join(loose, "PIL-2.md"), card("PIL-2", "loose"));
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "A direct commit");
  const broken = git(k.plans, "rev-parse", "HEAD"), before = commits(k);
  const refused = chef(k, "trail_append", row("r-2", "op-2"));
  assert.deepEqual([refused.exit, refused.out.code], [3, "foreign-commit"]);
  assert.match(refused.out.reason, new RegExp(broken));
  assert.equal(commits(k), before);
  assert.equal(JSON.parse(chefCommand(k, "__fixture-plans-adopt", k.code, tip).stdout).code, "not-the-tip");
  const unsound = chefCommand(k, "__fixture-plans-adopt", k.code, broken);
  assert.deepEqual([unsound.status, JSON.parse(unsound.stdout).code], [3, "records-broken"]);
  fs.writeFileSync(path.join(loose, "..", "README.md"), "---\ntitle: Loose\nprefix: PIL\nstatus: active\n---\n");
  // A trail path that holds "/cards/" is not a card, and does not change the layout.
  fs.mkdirSync(path.join(k.plans, ".plans/pilot/trail/cards"), { recursive: true });
  fs.writeFileSync(path.join(k.plans, ".plans/pilot/trail/cards/notes.md"), "not a card\n");
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "Fix the area");
  const fixed = git(k.plans, "rev-parse", "HEAD");
  assert.equal(chefCommand(k, "__fixture-plans-adopt", k.code, fixed).status, 0);
  assert.equal(chef(k, "trail_append", row("r-2", "op-2")).exit, 0);
  assert.equal(git(k.plans, "rev-parse", "HEAD~1"), fixed);

  // Cards both directly in the namespace and in areas: refused.
  fs.mkdirSync(path.join(k.plans, ".plans/pilot/cards"), { recursive: true });
  fs.writeFileSync(path.join(k.plans, ".plans/pilot/cards/PIL-3.md"), card("PIL-3", "pilot"));
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "Mixed layouts");
  const mixed = chefCommand(k, "__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD"));
  assert.equal(JSON.parse(mixed.stdout).code, "records-broken");
  assert.match(JSON.parse(mixed.stdout).reason, /both directly and in areas/);
});

test("read_events reads after a place in one epoch, and names the new epoch after a reset", (t) => {
  const k = kitchen(t);
  const read = (epoch: string, after: number, limit = 10) => chef(k, "read_events", { epoch, after, limit });
  const empty = read("", 0).out.result;
  assert.deepEqual([empty.events, empty.next], [[], 0]);
  assert.match(empty.epoch, /^[0-9a-f]{32}$/);
  const event = (op: string) => ({ time: "2026-12-07T00:00:00Z", operation: `${k.id}/chef/${op}`, kind: "card", subject: "PIL-1", outcome: "changed", record: "", step: 1, closes: "", final: true });
  const append = (...events: object[]) => assert.equal(spawnSync(k.launcher, ["__fixture-events", k.code], { input: JSON.stringify(events), env: gitEnv }).status, 0);
  append(event("a"), event("b"), event("c"));
  const all = read("", 0).out.result;
  assert.equal(all.events.length, 3);
  assert.equal(all.next, 3);
  const page = read(all.epoch, 1, 1).out.result;
  assert.deepEqual([(page.events as { seq: number; operation: string }[]).map((e) => [e.seq, e.operation]), page.next], [[[2, `${k.id}/chef/b`]], 2]);
  assert.deepEqual(Object.keys(page.events[0]).sort(), ["closes", "epoch", "final", "kind", "operation", "outcome", "record", "seq", "step", "subject", "time"]);
  assert.deepEqual(read(all.epoch, 3).out.result, { epoch: all.epoch, events: [], next: 3 });
  assert.equal(spawnSync(k.launcher, ["__fixture-events", k.code, "reset"], { env: gitEnv }).status, 0);
  const changed = read(all.epoch, 3);
  assert.equal(changed.exit, 3);
  assert.equal(changed.out.code, "epoch-changed");
  assert.notEqual(changed.out.epoch, all.epoch);
  assert.equal(read(changed.out.epoch, 0).out.result.events.length, 0);
  assert.equal(read("", 5).out.code, "bad-request");
});

test("a card outside the kitchen's namespace is refused with only its own record written; a malformed request writes nothing", (t) => {
  const k = kitchen(t);
  const head = git(k.plans, "rev-parse", "HEAD");
  const { why: _why, ...missing } = row("r-2", "op-2");
  for (const bad of [missing, { ...row("r-2", "op-2"), extra: "x" }, row("r-2", "op-2", "", { card: "../../x" }), { ...row("r-2", "op-2"), result: "planned" },
    { ...row("r-2", "op-2", "done"), phase: "planned" }, { ...row("r-2", "op-2"), phase: "plan" }])
    assert.equal(chef(k, "trail_append", bad).exit, 3);
  assert.equal(chef(k, "kitchen", { extra: "x" }).exit, 3);
  assert.equal(fs.existsSync(records(k)), false);
  for (const [i, name] of ["OTHER-9", "BET-1"].entries()) {
    const refused = chef(k, "trail_append", row(`r-${i}`, "op-1", "", { card: name }));
    assert.deepEqual([refused.exit, refused.out.code], [3, "outside-grant"], refused.raw);
    assert.deepEqual(readRecord(k, `r-${i}`).receipt, refused.out);
  }
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
});

/** The real Chipolata, built for tests, started as the executive chef in the kitchen. It has no terminal here, so it
 *  opens its session, sorts out what a stop left from jstack's records, then stops before any pane or model. */
function chipolata(k: Kitchen, home: string, keychain: string) {
  return spawnSync(path.join(repoRoot, "chipolata/native/target/debug/chipolata"), ["--executive-chef"], {
    cwd: k.code, env: { HOME: home, PATH: "/usr/bin:/bin", CHIPOLATA_TEST_KEYCHAIN: keychain, NODE_ENV: "test" }, encoding: "utf8", timeout: 60_000,
  });
}

test("R-CHEF-6 a restarted Chiperus closes what jstack carried out and what it fenced, does neither again, and reads on from its saved place or a new epoch", (t) => {
  const cargo = spawnSync("cargo", ["build", "--offline", "--quiet"], { cwd: path.join(repoRoot, "chipolata/native"), encoding: "utf8", timeout: 600_000 });
  assert.equal(cargo.status, 0, cargo.stderr);
  const k = kitchen(t);
  // The chef's home: the installed jstack is this fixture's broker, and the Keychain is a test store.
  const home = path.join(k.root, "home"), keychain = path.join(k.root, "keychain");
  const bin = path.join(home, "Library/Application Support/jstack/bin");
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  for (let dir = bin; dir !== k.root; dir = path.dirname(dir)) fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(bin, "jstack"), `#!/bin/sh\nexec ${JSON.stringify(k.launcher)} "$@"\n`, { mode: 0o700 });
  fs.mkdirSync(keychain, { mode: 0o700 });

  // First start: Chiperus makes its key and names it. The chef grants it.
  const first = chipolata(k, home, keychain);
  assert.equal(first.status, 2, first.stderr);
  const named = /--public-key ([0-9a-f]{64})/.exec(first.stderr)?.[1];
  assert.ok(named, first.stderr);
  assert.equal(grant(k, { seed: "", key: named }), 2);
  // Sign as Chiperus with the key it keeps, to set up the moment it stopped.
  const item = fs.readdirSync(keychain).map((f) => fs.readFileSync(path.join(keychain, f), "utf8")).find((t) => t.includes(named))!;
  k.actor = { key: named, seed: item.split("\n")[1]! };

  // It planned a note about PIL-1 and jstack carried it out, then it stopped before writing the result row. A second
  // decision was planned and its request was lost in flight.
  assert.equal(chef(k, "trail_append", row("r-1", "note-1")).exit, 0);
  const carried = chef(k, "trail_append", { ...row("note-1", "about-PIL-1", "noted in the kitchen's trail"), card: "" });
  assert.equal(carried.exit, 0, carried.raw);
  assert.equal(chef(k, "trail_append", row("r-2", "lost-1")).exit, 0);
  const event = (op: string) => ({ time: "2026-12-07T00:00:00Z", operation: `${k.id}/chef/${op}`, kind: "card", subject: "PIL-1", outcome: "changed", record: "", step: 1, closes: "", final: true });
  const append = (...events: object[]) => assert.equal(spawnSync(k.launcher, ["__fixture-events", k.code], { input: JSON.stringify(events), env: gitEnv }).status, 0);
  append(event("a"));
  const before = commits(k);

  const restart = () => {
    const r = chipolata(k, home, keychain);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /interactive colour terminal/, "it stopped somewhere other than the pane");
    return r;
  };
  type Place = { epoch: string; last: number };
  const place = (): Place => {
    const dir = path.join(home, ".chipolata-sessions");
    const records = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort((a, b) => fs.statSync(path.join(dir, a)).mtimeMs - fs.statSync(path.join(dir, b)).mtimeMs)
      .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Place & { type: string }));
    const last = records.filter((r) => r.type === "place").at(-1)!;
    return { epoch: last.epoch, last: last.last };
  };
  const epoch = () => fs.readFileSync(path.join(k.code, ".git/jstack/events/epoch"), "utf8").replaceAll('"', "");

  restart();
  // Both decisions are closed: the carried one answered, the lost one never sent. Nothing was carried out again.
  assert.deepEqual(rowsOf(trail(k, { unfinished: true })), []);
  const results = rowsOf(trail(k)).filter((r) => r.phase === "result" && r.operation !== "about-PIL-1");
  assert.deepEqual(results.map((r) => [r.operation, r.result.split(":")[0]]).sort(), [["lost-1", "never sent"], ["note-1", "answered"]]);
  assert.equal(rowsOf(trail(k)).filter((r) => r.operation === "about-PIL-1").length, 1);
  assert.equal(commits(k), before + 2);
  // The lost request, arriving late, is refused as fenced.
  assert.equal(chef(k, "trail_append", { ...row("lost-1", "about-PIL-2"), card: "" }).out.code, "fenced");
  assert.deepEqual(place(), { epoch: epoch(), last: 1 });

  // It handles a second event, then stops before saving its place, and the log is reset to a new epoch with one event.
  append(event("b"));
  assert.equal(spawnSync(k.launcher, ["__fixture-events", k.code, "reset"], { env: gitEnv }).status, 0);
  append(event("c"));
  const settled = commits(k);
  restart();
  assert.deepEqual(place(), { epoch: epoch(), last: 1 });
  // Handling it all again sends the same requests, which jstack answers as repeats: no new commit.
  assert.equal(commits(k), settled);
  fs.rmSync(path.join(home, ".chipolata-sessions"), { recursive: true });
  restart();
  assert.equal(commits(k), settled);
  assert.deepEqual(place(), { epoch: epoch(), last: 1 });
});
