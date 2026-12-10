// Chiperus's level-1 routes through a real installed broker: this file builds the broker as a test executable, the
// installed Bun adapter from project-read.ts, and a disposable login installation with a kitchen the chef bound with a
// signed binding, .git/jstack/binding.json, and an actor grant, then drives `__project-chef ROUTE ROOT` as Chipolata
// does, one signed envelope on stdin. Chiperus's key is made here, as Chipolata makes it, and only its public half
// reaches jstack. Needs Go 1.27.4 and Bun 1.4.5 on PATH.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";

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

const privateKey = (seed: string) =>
  createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
function actorOf(seed: string): Actor {
  const der = createPublicKey(privateKey(seed)).export({ format: "der", type: "spki" });
  return { seed, key: der.subarray(-32).toString("hex") };
}
const newActor = () => actorOf(randomBytes(32).toString("hex"));

/** RFC 8785 canonical JSON, written here apart from the broker's and Chipolata's: keys sorted, JSON.stringify's strings. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
const DOMAIN = Buffer.from("jstack-chiperus-request-v1\0");

/** The kitchen's binding, as the chef signed it. */
const binding = (k: Kitchen) => JSON.parse(fs.readFileSync(path.join(k.code, ".git/jstack/binding.json"), "utf8"));

function kitchen(t: TestContext, o: { adopt?: boolean; live?: boolean } = {}): Kitchen {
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

  const code = repo("code");
  fs.writeFileSync(path.join(code, "spec.md"), "# Pilot\n\n## Work\nRequirement: REQ-PIL-01\n\nThe kitchen records its decisions.\n");
  git(code, "add", "spec.md");
  git(code, "commit", "-qm", "spec");
  fs.writeFileSync(path.join(code, "kitchen.config"), CONFIG);
  const registered = spawnSync(launcher, ["__fixture-register", code], { input: issuer, env: gitEnv, encoding: "utf8", timeout: 10_000 });
  assert.equal(registered.status, 0, registered.stderr);
  const k: Kitchen = { root, installed, launcher, code, plans, issuer, actor: newActor(), id: "" };
  // The chef protects both checkouts and signs the binding, then, for a live kitchen, its cutover's fence and live.
  const bound = chefCommand(k, "__fixture-bind", code, plans, "pilot", ...(o.live === false ? ["pending"] : []));
  assert.equal(bound.status, 0, bound.stdout + bound.stderr);
  k.id = binding(k).binding.kitchen;
  grant(k, k.actor);
  if (o.adopt !== false && o.live !== false) {
    const adopted = chefCommand(k, "__fixture-plans-adopt", k.code, git(plans, "rev-parse", "HEAD"));
    assert.equal(adopted.status, 0, adopted.stdout + adopted.stderr);
  }
  return k;
}

/** Runs one of the chef's own commands in the fixture, signed as the fixture chef. */
function chefCommand(k: Kitchen, verb: string, ...rest: (string | Record<string, string>)[]) {
  const env = rest.find((a): a is Record<string, string> => typeof a !== "string") ?? {};
  const args = rest.filter((a): a is string => typeof a === "string");
  return spawnSync(k.launcher, [verb, ...args], { input: k.issuer, env: { ...gitEnv, ...env }, encoding: "utf8", timeout: 30_000 });
}

/** The chef grants Chiperus the public key it named, at the next generation. */
function grant(k: Kitchen, actor: Actor): number {
  const r = chefCommand(k, "__fixture-actor-grant", k.code, actor.key);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout).generation;
}

/** The wire envelope Chiperus sends: {operation, destination, verb, request, time}, signed over its canonical bytes. */
type Signing = { actor?: Actor; time?: number; verb?: string; destination?: string; operation?: string; root?: string };
function envelope(k: Kitchen, route: string, request: Record<string, unknown>, s: Signing = {}) {
  const operation = s.operation ?? (route === "trail_append" ? request.request : route === "lookup" ? request.operation : randomUUID());
  const e = { operation, destination: s.destination ?? k.id, verb: s.verb ?? route, request, time: s.time ?? Math.floor(Date.now() / 1000) };
  const signature = sign(null, Buffer.concat([DOMAIN, Buffer.from(canonical(e))]), privateKey((s.actor ?? k.actor).seed)).toString("hex");
  return { envelope: e, signature };
}

type Answer = { exit: number | null; signal: NodeJS.Signals | null; out: Record<string, any>; raw: string };
function send(k: Kitchen, route: string, body: object, root = k.code, env: Record<string, string> = {}): Answer {
  const r = spawnSync(k.launcher, ["__project-chef", route, root], { input: JSON.stringify(body), env: { ...gitEnv, ...env }, encoding: "utf8", timeout: 30_000 });
  return { exit: r.status, signal: r.signal, out: JSON.parse(r.stdout || "{}"), raw: r.stdout };
}
const chef = (k: Kitchen, route: string, request: Record<string, unknown>, s: Signing = {}) => send(k, route, envelope(k, route, request, s), s.root);
/** A request whose broker stops itself with SIGKILL at a named point of the write. */
const crash = (k: Kitchen, point: string, route: string, request: Record<string, unknown>) =>
  send(k, route, envelope(k, route, request), k.code, { JSTACK_CRASH_AT: point });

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
/** Chiperus's own operation records in the kitchen; the chef's binding and adoption keep theirs beside them. */
const chiperusRecords = (k: Kitchen) => fs.existsSync(records(k))
  ? fs.readdirSync(records(k)).filter((f) => JSON.parse(fs.readFileSync(path.join(records(k), f), "utf8")).caller === "chiperus").length : 0;
const lookup = (k: Kitchen, operation: string) => chef(k, "lookup", { operation });
const trail = (k: Kitchen, request: Partial<{ card: string; after: string; limit: number; unfinished: boolean }> = {}) =>
  chef(k, "read_trail", { card: "", after: "", limit: 100, unfinished: false, ...request });
type TrailRow = { request: string; operation: string; phase: string; card: string; result: string; commit: string };
const rowsOf = (a: Answer) => a.out.result.rows as TrailRow[];
const journal = (k: Kitchen) => {
  const dir = path.join(k.installed, "grants/plans-commits");
  return path.join(dir, fs.readdirSync(dir)[0]!);
};
const event = (k: Kitchen, op: string, o: Partial<{ caller: string; step: number; outcome: string }> = {}) => ({
  time: "2026-12-07T00:00:00Z", operation: `${k.id}/${o.caller ?? "chef"}/${op}`, kind: "card", subject: "PIL-1", outcome: o.outcome ?? "changed",
  record: "", step: o.step ?? 1, closes: "", final: true,
});
const append = (k: Kitchen, ...events: object[]) =>
  assert.equal(spawnSync(k.launcher, ["__fixture-events", k.code], { input: JSON.stringify(events), env: gitEnv }).status, 0);

test("R-JSTK-21 the actor's envelope is signed over its RFC 8785 bytes, as the fixed vector the broker and Chipolata assert", () => {
  const actor = actorOf(Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString("hex"));
  assert.equal(actor.key, "79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664");
  const e = { verb: "trail_append", time: 1_800_000_000, operation: "r-1", destination: "pilot.0123456789abcdef",
    request: { request: "r-1", operation: "op-1", phase: "planned", card: "PIL-1", decision: "open a slice", why: "ready \u001f", evidence: "card PIL-1 é \u2028", result: "" } };
  assert.equal(Buffer.from(canonical(e)).toString("hex"), "7b2264657374696e6174696f6e223a2270696c6f742e30313233343536373839616263646566222c226f7065726174696f6e223a22722d31222c2272657175657374223a7b2263617264223a2250494c2d31222c226465636973696f6e223a226f70656e206120736c696365222c2265766964656e6365223a22636172642050494c2d3120c3a920e280a8222c226f7065726174696f6e223a226f702d31222c227068617365223a22706c616e6e6564222c2272657175657374223a22722d31222c22726573756c74223a22222c22776879223a227265616479205c7530303166227d2c2274696d65223a313830303030303030302c2276657262223a22747261696c5f617070656e64227d");
  assert.equal(sign(null, Buffer.concat([DOMAIN, Buffer.from(canonical(e))]), privateKey(actor.seed)).toString("hex"),
    "ef9502768d7df310099bf35fe930730b0c9abca7ac57346930ce0c943e52449be1829b510aa113f4147df425a8e5aaeae62ad001cf92533a1f8e27dc0eb58900");
});

test("the kitchen route reports the bound kitchen to its signed Chiperus, and refuses a checkout with no installation", (t) => {
  const k = kitchen(t);
  const { exit, out } = chef(k, "kitchen", {});
  assert.equal(exit, 0, JSON.stringify(out));
  assert.equal(out.status, "done");
  assert.deepEqual([out.result.kitchen, out.result.binding, out.result.plans], ["pilot", "live", k.plans]);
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

test("only the signed binding makes a kitchen: none refuses every route, and a pending one is reported and writes nothing", (t) => {
  const k = kitchen(t);
  const saved = fs.readFileSync(path.join(k.code, ".git/jstack/binding.json"));
  fs.rmSync(path.join(k.code, ".git/jstack/binding.json"));
  for (const [route, request] of [["kitchen", {}], ["read_events", { epoch: "", after: 0, limit: 10 }], ["trail_append", row("r-1", "op-1")]] as const) {
    assert.deepEqual([chef(k, route, request).exit, chef(k, route, request).out.code], [3, "not-a-kitchen"], route);
  }
  // A binding edited by hand does not follow from the chef's signed envelopes.
  fs.writeFileSync(path.join(k.code, ".git/jstack/binding.json"), saved.toString().replace('"live"', '"pending"'));
  assert.equal(chef(k, "read_events", { epoch: "", after: 0, limit: 10 }).out.code, "bad-binding");

  const p = kitchen(t, { live: false });
  const report = chef(p, "kitchen", {});
  assert.equal(report.exit, 0, report.raw);
  assert.deepEqual([report.out.result.binding, report.out.result.problems.map((r: { code: string }) => r.code)], ["pending", ["not-live"]]);
  const before = commits(p);
  const refused = chef(p, "trail_append", row("r-1", "op-1"));
  assert.deepEqual([refused.exit, refused.out.code], [3, "not-live"]);
  assert.equal(chef(p, "kitchen_status", {}).out.code, "not-live");
  assert.equal(commits(p), before);
});

test("kitchen_status at level 3 reports the switch off and unrecorded, no cooks, the settings, no grant without a managed scope, the binding's ID and the log's place", (t) => {
  const k = kitchen(t);
  // A held, fresh station lease is not a cook: only a launch is.
  const admin = path.join(k.code, ".git/worktrees/PIL-1-S1");
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(admin, "gitdir"), path.join(k.code, ".stations/PIL-1-S1/.git") + "\n");
  fs.writeFileSync(path.join(admin, "jstack-lease.json"), JSON.stringify({ holder: "omp-cook" }));
  append(k, event(k, "c1"));
  const { exit, out } = chef(k, "kitchen_status", {});
  assert.equal(exit, 0, JSON.stringify(out));
  const epoch = fs.readFileSync(path.join(k.code, ".git/jstack/events/epoch"), "utf8").replaceAll('"', "");
  assert.match(k.id, /^pilot\.[0-9a-f]{16}$/);
  assert.match(binding(k).digest, /^[0-9a-f]{64}$/);
  assert.equal(out.result.seq >= 1, true);
  assert.deepEqual({ ...out.result, seq: 0 }, {
    kitchen: k.id, name: "pilot", binding: binding(k).digest, level: 3, switch: { state: "off", recorded: false, since: "" },
    cooks: { working: 0, quiet: 0, parked: 0, stopped: 0 }, cook_limit: 2, park_minutes: 10, cook_model: null, epoch, seq: 0,
    grant: { paths: [], actions: [], check_revision: "" },
  });
});

test("R-JSTK-21 an unsigned request, another key's, a retired key's, a stale one, one for another route or kitchen is refused and writes nothing", (t) => {
  const k = kitchen(t);
  const before = commits(k);
  const old = k.actor;
  k.actor = newActor();
  assert.equal(grant(k, k.actor), 2);
  const stranger = newActor();
  const planned = row("r-1", "op-1");
  const good = envelope(k, "trail_append", planned);
  const cases: [string, Answer][] = [
    ["unsigned", send(k, "trail_append", planned)],
    ["unsigned", send(k, "trail_append", { ...good, signature: "" })],
    ["unsigned", send(k, "trail_append", { ...good, key: k.actor.key })],
    ["stale-grant", send(k, "trail_append", { ...good, signature: envelope(k, "trail_append", planned, { actor: stranger }).signature })],
    ["stale-grant", send(k, "trail_append", { envelope: { ...good.envelope, request: { ...planned, why: "other words" } }, signature: good.signature })],
    ["stale-grant", chef(k, "trail_append", planned, { actor: old })],
    ["stale-request", chef(k, "trail_append", planned, { time: Math.floor(Date.now() / 1000) - 120 })],
    ["unsigned", chef(k, "trail_append", planned, { verb: "kitchen" })],
    ["wrong-destination", chef(k, "trail_append", planned, { destination: "beta.0123456789abcdef" })],
    ["bad-request", chef(k, "trail_append", planned, { operation: "r-9" })],
  ];
  for (const [code, answer] of cases) {
    assert.equal(answer.exit, 3, JSON.stringify(answer.out));
    assert.equal(answer.out.code, code);
  }
  assert.equal(commits(k), before);
  assert.equal(chiperusRecords(k), 0);
  assert.equal(chef(k, "trail_append", planned).exit, 0);
  assert.equal(commits(k), before + 1);
  const record = readRecord(k, "r-1");
  assert.deepEqual([record.id, record.caller, record.route], [`${k.id}/chiperus/r-1`, "chiperus", "trail_append"]);
  // The record pins the grant and the binding the request was admitted under.
  assert.deepEqual([record.authority.generation, record.authority.binding, record.authority.binding_generation], [2, binding(k).digest, binding(k).generation]);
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

test("R-JSTK-11 a repeated trail request returns its first reply and a changed request is refused as a conflict", (t) => {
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

// It runs a dozen broker processes: about 7 s alone, past the runner's default 5 s, and past 30 s when two gates share the cores.
test("read_trail reads the whole kitchen or one card at the tip, newest first by page, and refuses a cursor it did not give", { timeout: 90_000 }, (t) => {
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
  assert.equal(first.out.result.next, `${tip}:3:kitchen/all`);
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

  // A cursor is only one read_trail gave for this read: a commit on the plans branch, an offset inside its rows, and
  // the same card and filter. Anything else is refused, never read.
  const elsewhere = git(k.plans, "commit-tree", `${tip}^{tree}`, "-m", "not on the branch");
  for (const after of ["not-a-cursor", `${tip}:3`, `${elsewhere}:1:kitchen/all`, `${"0".repeat(40)}:1:kitchen/all`, `${tip}:0:kitchen/all`,
    `${tip}:99:kitchen/all`, `${tip}:9223372036854775807:kitchen/all`, `${tip}:-1:kitchen/all`, `${tip}:1:PIL-1/all`]) {
    const refused = trail(k, { after, limit: 100 });
    assert.deepEqual([refused.exit, refused.out.code], [3, "bad-request"], after);
  }
  assert.equal(trail(k, { card: "PIL-1", after: first.out.result.next }).out.code, "bad-request");
  assert.equal(trail(k, { unfinished: true, after: first.out.result.next }).out.code, "bad-request");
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
  // A lookup's envelope names the operation it looks up.
  assert.equal(chef(k, "lookup", { operation: "op-9" }, { operation: "op-8" }).out.code, "bad-request");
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
  const run = (route: string, request: Record<string, unknown>) => {
    const { promise, resolve } = Promise.withResolvers<Answer["out"]>();
    const child = spawn(k.launcher, ["__project-chef", route, k.code], { env: gitEnv });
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
  // r-1's broker moves the branch, records the writer's tip, and is killed before the receipt.
  const committed = crash(k, "plans-tip", "trail_append", row("r-1", "op-1"));
  assert.equal(committed.signal, "SIGKILL", committed.raw);
  const head = git(k.plans, "rev-parse", "HEAD");
  // r-2's broker records the request, then is killed before the branch moves.
  const begun = crash(k, "chiperus-recorded", "trail_append", row("r-2", "op-2"));
  assert.equal(begun.signal, "SIGKILL", begun.raw);
  // The chef rotates Chiperus's key. The same principal, under its new key, repeats both.
  k.actor = newActor();
  grant(k, k.actor);
  const finished = chef(k, "trail_append", row("r-1", "op-1"));
  assert.deepEqual([finished.exit, finished.out.result?.commit], [0, head], finished.raw);
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).raw, finished.raw);
  const refused = chef(k, "trail_append", row("r-2", "op-2"));
  assert.deepEqual([refused.exit, refused.out.code], [3, "revoked"]);
  assert.equal(commits(k), start + 1);
  assert.deepEqual(lookup(k, "r-2").out.result.receipt, refused.out);
});

test("a row admitted under one binding is refused as revoked when the binding changed before its effect", (t) => {
  const k = kitchen(t);
  const start = commits(k);
  // The broker stops right after recording the request, before any effect.
  const stopped = crash(k, "chiperus-recorded", "trail_append", row("r-1", "op-1"));
  assert.equal(stopped.signal, "SIGKILL", stopped.raw);
  assert.ok(fs.existsSync(recordFor(k, "r-1")));
  const generation = binding(k).generation;
  // The chef rescopes the binding: it stays live, under a new generation.
  const rescoped = chefCommand(k, "__fixture-binding-scope", k.code);
  assert.equal(rescoped.status, 0, rescoped.stdout + rescoped.stderr);
  assert.deepEqual([binding(k).state, binding(k).generation], ["live", generation + 1]);
  // The repeat passes the entry checks under the new binding, and the effect's own check under the lock refuses it.
  const again = chef(k, "trail_append", row("r-1", "op-1"));
  assert.deepEqual([again.exit, again.out.code], [3, "revoked"], again.raw);
  assert.equal(commits(k), start);
  assert.equal(chef(k, "trail_append", row("r-2", "op-2")).exit, 0);
});

test("a row stopped after its record but before the branch moved is carried on once by its repeat", (t) => {
  const k = kitchen(t);
  const start = commits(k);
  const stopped = crash(k, "chiperus-recorded", "trail_append", row("r-1", "op-1"));
  assert.equal(stopped.signal, "SIGKILL", stopped.raw);
  assert.ok(fs.existsSync(recordFor(k, "r-1")));
  assert.equal(commits(k), start);
  const again = chef(k, "trail_append", row("r-1", "op-1"));
  assert.equal(again.exit, 0, again.raw);
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).raw, again.raw);
  assert.equal(commits(k), start + 1);
  assert.equal(trailFile(k).filter((r) => r.endsWith("\tr-1")).length, 1);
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

test("a plans commit stopped after its writer tip and before its receipt finishes on repeat; a lost tip is never trusted", (t) => {
  const k = kitchen(t);
  const tipFile = path.join(journal(k), "writer-tip.json");
  const receipts = () => fs.readdirSync(journal(k)).filter((f) => f.startsWith("ref-receipt-")).length;
  const before = receipts();
  // The broker moves the branch, syncs the ref and its reflog, records the writer's tip, and stops before the receipt.
  const stopped = crash(k, "plans-tip", "trail_append", row("r-1", "op-1"));
  assert.equal(stopped.signal, "SIGKILL", stopped.raw);
  const head = git(k.plans, "rev-parse", "HEAD");
  assert.equal(JSON.parse(fs.readFileSync(tipFile, "utf8")).commit, head);
  assert.ok(fs.existsSync(path.join(journal(k), "pending-ref-landing.json")));
  assert.equal(receipts(), before);
  // The repeat finishes the commit from the journal: one receipt, the same commit, and the next row is the writer's.
  const again = chef(k, "trail_append", row("r-1", "op-1"));
  assert.deepEqual([again.exit, again.out.result?.commit], [0, head], again.raw);
  assert.equal(fs.existsSync(path.join(journal(k), "pending-ref-landing.json")), false);
  assert.equal(receipts(), before + 1);
  assert.equal(chef(k, "trail_append", row("r-2", "op-2")).exit, 0);
  // With its tip file gone, the writer trusts no tip: the branch is foreign until the chef adopts it.
  fs.rmSync(tipFile);
  const refused = chef(k, "trail_append", row("r-3", "op-3"));
  assert.deepEqual([refused.exit, refused.out.code], [3, "foreign-commit"]);
  assert.equal(chefCommand(k, "__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD")).status, 0);
  assert.equal(chef(k, "trail_append", row("r-4", "op-3")).exit, 0);
});

test("PLANS-1 the chef's board edit runs the card rules through the installed bundle, one plans commit beside a trail row", (t) => {
  const k = kitchen(t);
  const before = commits(k);
  const version = git(k.plans, "rev-parse", "HEAD:.plans/pilot/work/cards/PIL-1.md");
  const call = (priority: string) => JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version, by: "Ben", actions: [{ do: "priority", priority }] }] });
  const edited = chefCommand(k, "__fixture-plans-write", k.code, call("P1"));
  assert.equal(edited.status, 0, edited.stdout + edited.stderr);
  assert.equal(JSON.parse(edited.stdout).status, "done");
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).exit, 0);
  assert.equal(commits(k), before + 2);
  assert.match(git(k.plans, "show", "HEAD~1:.plans/pilot/work/cards/PIL-1.md"), /^priority: P1$/m);
  // The version the edit read is no longer current.
  const stale = chefCommand(k, "__fixture-plans-write", k.code, call("P2"));
  assert.deepEqual([stale.status, JSON.parse(stale.stdout).code], [3, "conflict"]);
  assert.equal(commits(k), before + 2);
});

test("PLANS-2 trail_append, first after the chef's writer died past its compare-and-swap, finishes that call and writes its row", (t) => {
  const k = kitchen(t);
  const before = commits(k);
  const version = git(k.plans, "rev-parse", "HEAD:.plans/pilot/work/cards/PIL-1.md");
  const call = JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version, by: "Ben", actions: [{ do: "priority", priority: "P1" }] }] });
  // The chef's writer moves the branch and syncs it, then dies before it records its tip.
  const killed = chefCommand(k, "__fixture-plans-write", k.code, call, { JSTACK_CRASH_AT: "chef-effect-3" });
  assert.equal(killed.signal, "SIGKILL", killed.stdout + killed.stderr);
  assert.equal(commits(k), before + 1);
  const appended = chef(k, "trail_append", row("r-1", "op-1"));
  assert.equal(appended.exit, 0, appended.raw);
  assert.equal(commits(k), before + 2);
  // The chef's call was finished from its record: its receipt is written, and its commit is under the trail row.
  const chefOps = fs.readdirSync(records(k)).map((f) => JSON.parse(fs.readFileSync(path.join(records(k), f), "utf8")))
    .filter((r) => r.caller === "chef" && r.route === "plans write");
  assert.deepEqual(chefOps.map((r) => r.receipt?.status), ["done"]);
  assert.match(git(k.plans, "show", "HEAD~1:.plans/pilot/work/cards/PIL-1.md"), /^priority: P1$/m);
});

test("R-PLANS-11 a commit the writer did not make is refused by name until the chef adopts it whole, by the namespace's real layout", (t) => {
  const k = kitchen(t, { adopt: false });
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

test("adoption and trail_append read one layout: cards directly in the namespace are found, and every trail record is checked whole", (t) => {
  const k = kitchen(t, { adopt: false });
  // The namespace as one area: README.md and cards/ directly in it.
  git(k.plans, "mv", ".plans/pilot/work/README.md", ".plans/pilot/README.md");
  git(k.plans, "mv", ".plans/pilot/work/cards", ".plans/pilot/cards");
  fs.writeFileSync(path.join(k.plans, ".plans/pilot/cards/PIL-1.md"), card("PIL-1", "pilot"));
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "One area");
  const adopted = chefCommand(k, "__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD"));
  assert.equal(adopted.status, 0, adopted.stdout + adopted.stderr);
  const first = chef(k, "trail_append", row("r-1", "op-1"));
  assert.equal(first.exit, 0, first.raw);
  assert.equal(chef(k, "trail_append", row("r-2", "op-2", "", { card: "PIL-9" })).out.code, "outside-grant");

  // A trail row with a column missing, a time with no zone, an unknown escape or a broken row of the broker's own:
  // each makes the records unadoptable, by file and line.
  const header = "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\toperation\trequest";
  const good = "2026-12-07T00:00:00+00:00\tplanned\tnote it\tbecause\tthe brief\t\t\top-7\tr-7";
  for (const [bad, why] of [
    ["2026-12-07T00:00:00+00:00\tplanned\tnote it\tbecause\tthe brief\t\top-7\tr-7", /columns/],
    ["2026-12-07 00:00:00\tplanned\tnote it\tbecause\tthe brief\t\t\top-7\tr-7", /timestamp/],
    ["2026-12-07T00:00:00+00:00\tplanned\tnote \\q it\tbecause\tthe brief\t\t\top-7\tr-7", /escape/],
    ["2026-12-07T00:00:00+00:00\tdone\tnote it\tbecause\tthe brief\t\t\top-7\tr-7", /whole planned or result row/],
  ] as const) {
    fs.writeFileSync(path.join(k.plans, ".plans/pilot/trail/kitchen.tsv"), `${header}\n${good}\n${bad}\n`);
    git(k.plans, "add", ".plans");
    git(k.plans, "commit", "-qm", "A hand-written trail row");
    const refused = chefCommand(k, "__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD"));
    assert.deepEqual([refused.status, JSON.parse(refused.stdout).code], [3, "records-broken"], refused.stdout);
    assert.match(JSON.parse(refused.stdout).reason, /kitchen\.tsv line 3/);
    assert.match(JSON.parse(refused.stdout).reason, why);
  }
  fs.writeFileSync(path.join(k.plans, ".plans/pilot/trail/kitchen.tsv"), `${header}\n${good}\n`);
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "Fix the trail");
  assert.equal(chefCommand(k, "__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD")).status, 0);
  assert.deepEqual(rowsOf(trail(k, { card: "" })).map((r) => r.request).sort(), ["r-1", "r-7"]);
});

test("trail_append on a card whose trail predates the request column keeps the trail readable", (t) => {
  const k = kitchen(t, { adopt: false });
  const old = "ts\tphase\tdecision\twhy\tevidence\tresult\tslice";
  fs.mkdirSync(path.join(k.plans, ".plans/pilot/trail"), { recursive: true });
  fs.writeFileSync(path.join(k.plans, ".plans/pilot/trail/PIL-1.tsv"), `${old}\n2026-12-07T00:00:00+00:00\tsplit\tadopt the work\tbegun by hand\tcard list\tdone\tPIL-1-S1\n`);
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "A trail from before the request column");
  assert.equal(chefCommand(k, "__fixture-plans-adopt", k.code, git(k.plans, "rev-parse", "HEAD")).status, 0);
  assert.equal(chef(k, "trail_append", row("r-1", "op-1")).exit, 0);
  const read = trail(k, { card: "PIL-1" });
  assert.equal(read.exit, 0, read.raw);
  assert.deepEqual(rowsOf(read).map((r) => r.phase).sort(), ["planned", "split"]);
});

test("read_events reads after a place in one epoch, and names the new epoch after a reset", (t) => {
  const k = kitchen(t);
  const read = (epoch: string, after: number, limit = 10) => chef(k, "read_events", { epoch, after, limit });
  const empty = read("", 0).out.result;
  const start = empty.next as number;
  assert.match(empty.epoch, /^[0-9a-f]{32}$/);
  append(k, event(k, "a"), event(k, "b"), event(k, "c"));
  const all = read(empty.epoch, start).out.result;
  assert.equal(all.events.length, 3);
  assert.equal(all.next, start + 3);
  const page = read(all.epoch, start + 1, 1).out.result;
  assert.deepEqual([(page.events as { seq: number; operation: string }[]).map((e) => [e.seq, e.operation]), page.next], [[[start + 2, `${k.id}/chef/b`]], start + 2]);
  assert.deepEqual(Object.keys(page.events[0]).sort(), ["closes", "epoch", "final", "kind", "operation", "outcome", "record", "seq", "step", "subject", "time"]);
  assert.deepEqual(read(all.epoch, start + 3).out.result, { epoch: all.epoch, events: [], next: start + 3 });
  assert.equal(spawnSync(k.launcher, ["__fixture-events", k.code, "reset"], { env: gitEnv }).status, 0);
  const changed = read(all.epoch, start + 3);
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
  assert.equal(chiperusRecords(k), 0);
  for (const [i, name] of ["OTHER-9", "BET-1"].entries()) {
    const refused = chef(k, "trail_append", row(`r-${i}`, "op-1", "", { card: name }));
    assert.deepEqual([refused.exit, refused.out.code], [3, "outside-grant"], refused.raw);
    assert.deepEqual(readRecord(k, `r-${i}`).receipt, refused.out);
  }
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
});

/** The real Chipolata, built for tests, started as the executive chef in the kitchen. It has no terminal here, so it
 *  opens its session, sorts out what a stop left from jstack's records, then stops before any pane or model. Its debug
 *  build takes the fixture account from CHIPOLATA_TEST_ACCOUNT_HOME, in place of the system's account record. */
function chipolata(k: Kitchen, home: string, keychain: string, env: Record<string, string> = {}) {
  return spawnSync(path.join(repoRoot, "chipolata/native/target/debug/chipolata"), ["--executive-chef"], {
    cwd: k.code, env: { HOME: home, CHIPOLATA_TEST_ACCOUNT_HOME: home, PATH: "/usr/bin:/bin", CHIPOLATA_TEST_KEYCHAIN: keychain, NODE_ENV: "test", ...env }, encoding: "utf8", timeout: 60_000,
  });
}

// It restarts Chiperus several times against the real broker: about 14 s alone, past the runner's default 5 s.
test("R-CHEF-6 a restarted Chiperus closes what jstack carried out and what it fenced, does neither again, and reads on from its saved place or a new epoch", { timeout: 180_000 }, (t) => {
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
  // Sign as Chiperus with the key it keeps, to write the rows it finds open when it starts.
  const item = fs.readdirSync(keychain).map((f) => fs.readFileSync(path.join(keychain, f), "utf8")).find((t) => t.includes(named))!;
  k.actor = { key: named, seed: item.split("\n")[1]! };

  // Open rows written here under Chiperus's key, for it to find when it starts: a note about PIL-1 that jstack carried
  // out, with no result row; a decision whose request was never sent to jstack; one jstack accepted and still carries.
  assert.equal(chef(k, "trail_append", row("r-1", "note-1")).exit, 0);
  const carried = chef(k, "trail_append", { ...row("note-1", "about-PIL-1", "noted in the kitchen's trail"), card: "" });
  assert.equal(carried.exit, 0, carried.raw);
  assert.equal(chef(k, "trail_append", row("r-2", "unsent-1")).exit, 0);
  assert.equal(chef(k, "trail_append", row("r-3", "held-1")).exit, 0);
  fs.writeFileSync(recordFor(k, "held-1"), JSON.stringify({ id: `${k.id}/chiperus/held-1`, caller: "chiperus", destination: k.id, route: "trail_append",
    request: {}, digest: "0".repeat(64), receipt: { status: "accepted" } }));
  append(k, event(k, "a"));
  const before = commits(k);

  const restart = (env: Record<string, string> = {}) => {
    const r = chipolata(k, home, keychain, env);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /interactive colour terminal/, "it exited somewhere other than the pane");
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
  const results = (operation: string) => rowsOf(trail(k)).filter((r) => r.phase === "result" && r.operation === operation);
  const seq = () => chef(k, "read_events", { epoch: epoch(), after: 0, limit: 500 }).out.result.next as number;

  restart();
  // The carried and the unsent decisions are closed: the carried one answered, the unsent one never sent. The held
  // one stays open for its final event. Nothing was carried out again.
  assert.deepEqual(rowsOf(trail(k, { unfinished: true })).map((r) => r.operation), ["held-1"]);
  assert.deepEqual([results("note-1")[0]?.result.split(":")[0], results("unsent-1")[0]?.result.split(":")[0]], ["answered", "never sent"]);
  assert.equal(rowsOf(trail(k)).filter((r) => r.operation === "about-PIL-1").length, 1);
  assert.equal(commits(k), before + 2);
  // The unsent request, sent now, is refused as fenced.
  assert.equal(chef(k, "trail_append", { ...row("unsent-1", "about-PIL-2"), card: "" }).out.code, "fenced");
  assert.deepEqual(place(), { epoch: epoch(), last: seq() });

  // The held operation's final event lands. Chiperus closes its row from the event, and stops after that write
  // succeeded and before it saved its place past the event.
  const saved = place();
  append(k, event(k, "held-1", { caller: "chiperus", step: 3, outcome: "carried out" }));
  const settled = commits(k);
  const stopped = chipolata(k, home, keychain, { CHIPOLATA_CRASH_AT: "chef-event-handled" });
  assert.equal(stopped.signal, "SIGKILL", stopped.stderr);
  assert.equal(commits(k), settled + 1);
  assert.deepEqual(place(), saved);
  const [closing] = fs.readdirSync(records(k)).map((f) => JSON.parse(fs.readFileSync(path.join(records(k), f), "utf8")))
    .filter((r) => r.request?.operation === "held-1" && r.request?.phase === "result");
  assert.equal(closing.request.result, "card: carried out");
  assert.doesNotMatch(closing.request.evidence, new RegExp(`${epoch()}|seq`));
  const receipt = closing.receipt;

  // Restarted, it reads the event again: the row is closed, so it writes nothing, and saves its place past the event.
  restart();
  assert.equal(commits(k), settled + 1);
  assert.deepEqual(place(), { epoch: epoch(), last: seq() });
  assert.equal(results("held-1").length, 1);
  // The same request again, signed afresh, answers its first receipt unchanged and writes no second row.
  const again = chef(k, "trail_append", closing.request);
  assert.deepEqual(again.out, receipt);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(records(k), fs.readdirSync(records(k)).find((f) =>
    JSON.parse(fs.readFileSync(path.join(records(k), f), "utf8")).id === closing.id)!), "utf8")).receipt, receipt);
  assert.equal(commits(k), settled + 1);
  assert.equal(results("held-1").length, 1);

  // It handles another event, then the log is reset to a new epoch with one event, and it reads on from there.
  append(k, event(k, "b"));
  assert.equal(spawnSync(k.launcher, ["__fixture-events", k.code, "reset"], { env: gitEnv }).status, 0);
  append(k, event(k, "c"));
  restart();
  assert.deepEqual(place(), { epoch: epoch(), last: 1 });
  assert.equal(commits(k), settled + 1);
  fs.rmSync(path.join(home, ".chipolata-sessions"), { recursive: true });
  restart();
  assert.equal(commits(k), settled + 1);
  assert.deepEqual(place(), { epoch: epoch(), last: 1 });
});
