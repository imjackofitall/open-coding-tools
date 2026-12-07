// Chiperus's level-1 routes through a real installed broker: this file builds the broker as a test executable, the
// installed Bun adapter from project-read.ts, and a disposable login installation with a signed kitchen, an actor
// grant and a stand-in Keychain, then drives `__project-chef` as Chipolata does, one signed request on stdin. The
// Keychain is a fake `security` first on PATH; the real one is never called. Needs Go 1.27.4 and Bun 1.4.5 on PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey, randomBytes, sign } from "node:crypto";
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

/** A stand-in for macOS's `security`: add-generic-password and find-generic-password on files beside it. */
const KEYCHAIN = `#!/bin/sh
store="$(dirname "$0")/items"; mkdir -p "$store"
verb=$1; shift; svc=; acct=; secret=
while [ $# -gt 0 ]; do case $1 in -s) svc=$2; shift 2;; -a) acct=$2; shift 2;; -w) [ $# -gt 1 ] && secret=$2 && shift; shift;; *) shift;; esac; done
key=$(printf '%s|%s' "$svc" "$acct" | /usr/bin/shasum -a 256 | /usr/bin/cut -c1-64)
case $verb in
add-generic-password) printf '%s\\n' "$secret" > "$store/$key";;
find-generic-password) /bin/cat "$store/$key" 2>/dev/null || exit 44;;
*) exit 2;;
esac
`;

const CONFIG = '[paths.shared]\ntrail = ".plans/trail"\n\n[team]\ncook_limit = 2\npark_minutes = 10\n';
const SAMPLE = fs.readFileSync(new URL("fixtures/kitchen/.plans/studio/cards/PS-13.md", import.meta.url), "utf8");
const card = (id: string, area: string) => SAMPLE.replace(/^id: .*$/m, `id: ${id}`).replace(/^area: .*$/m, `area: ${area}`);

type Actor = { generation: number; seed: string };
type Kitchen = { root: string; installed: string; launcher: string; keychain: string; code: string; plans: string; issuer: string; actor: Actor };

function kitchen(t: TestContext, adopt = true): Kitchen {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chef-kitchen-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installed = path.join(root, "installed"), bin = path.join(installed, "bin"), keychain = path.join(root, "keychain");
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  fs.chmodSync(installed, 0o700);
  fs.mkdirSync(path.join(installed, "grants"));
  fs.mkdirSync(keychain);
  fs.writeFileSync(path.join(keychain, "security"), KEYCHAIN, { mode: 0o755 });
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
  const k: Kitchen = { root, installed, launcher, keychain, code, plans, issuer, actor: { generation: 0, seed: "" } };
  k.actor = grant(k);
  if (adopt) {
    const adopted = chefCommand(k, "__fixture-plans-adopt", k.code, git(plans, "rev-parse", "HEAD"));
    assert.equal(adopted.status, 0, adopted.stdout + adopted.stderr);
  }
  return k;
}

/** Runs one of the chef's own commands in the fixture, signed as the fixture chef, with the fake Keychain first. */
function chefCommand(k: Kitchen, verb: string, ...args: string[]) {
  return spawnSync(k.launcher, [verb, ...args], { input: k.issuer, env: { ...gitEnv, PATH: `${k.keychain}:/usr/bin:/bin` }, encoding: "utf8", timeout: 30_000 });
}

/** Grants the kitchen's Chiperus a fresh key, and reads it back from the fake Keychain as Chipolata does. */
function grant(k: Kitchen): Actor {
  const r = chefCommand(k, "__fixture-actor-grant", k.code);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const found = spawnSync(path.join(k.keychain, "security"), ["find-generic-password", "-s", "jstack chiperus actor", "-a", k.code, "-w"], { encoding: "utf8" });
  const [generation, seed] = found.stdout.trim().split(" ");
  assert.equal(Number(generation), JSON.parse(r.stdout).generation);
  return { generation: Number(generation), seed: seed! };
}

type Signing = { actor?: Actor; time?: number; route?: string; root?: string };
function envelope(k: Kitchen, route: string, request: object, s: Signing = {}) {
  const actor = s.actor ?? k.actor;
  const signed = JSON.stringify({ route: s.route ?? route, root: s.root ?? k.code, generation: actor.generation,
    time: s.time ?? Math.floor(Date.now() / 1000), request });
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(actor.seed, "hex")]), format: "der", type: "pkcs8" });
  const signature = sign(null, Buffer.concat([Buffer.from("jstack-chiperus-request-v1\0"), Buffer.from(signed)]), key).toString("base64");
  return { signed, signature };
}

type Answer = { exit: number | null; out: Record<string, any> };
function send(k: Kitchen, route: string, body: object): Answer {
  const r = spawnSync(k.launcher, ["__project-chef", route], { input: JSON.stringify(body), env: gitEnv, encoding: "utf8", timeout: 30_000 });
  return { exit: r.status, out: JSON.parse(r.stdout || "{}") };
}
const chef = (k: Kitchen, route: string, request: object, s?: Signing) => send(k, route, envelope(k, route, request, s));

const row = (operation: string, result: string, why = "one slice is enough", trail = "PIL-1") =>
  ({ operation, trail, phase: "plan", decision: "open one cook for PIL-1", why, evidence: "PIL-1's brief", result });
const commits = (k: Kitchen) => Number(git(k.plans, "rev-list", "--count", "HEAD"));
const trailFile = (k: Kitchen, name = "PIL-1") => git(k.plans, "show", `HEAD:.plans/pilot/trail/${name}.tsv`).split("\n");
const rows = (k: Kitchen) => trailFile(k).filter(Boolean).slice(1).map((r) => r.split("\t").slice(5));
const records = (k: Kitchen) => path.join(k.code, ".git/jstack/operations");
const recordFor = (k: Kitchen, id: string) => {
  const installation = JSON.parse(fs.readFileSync(path.join(k.installed, "grants/actors", fs.readdirSync(path.join(k.installed, "grants/actors")).find((n) => n.endsWith(".json"))!), "utf8")).grant.installation;
  return path.join(records(k), `${createHash("sha256").update(`chiperus/${installation}\0${installation}/pilot\0${id}`).digest("hex")}.json`);
};
const lookup = (k: Kitchen, operation: string) => chef(k, "lookup", { operation }).out;

test("the installed kitchen route reports the bound kitchen to its signed Chiperus, and refuses a checkout with no installation", (t) => {
  const k = kitchen(t);
  const { exit, out } = chef(k, "kitchen", {});
  assert.equal(exit, 0, JSON.stringify(out));
  assert.equal(out.kitchen, "pilot");
  assert.equal(out.trail, path.join(k.plans, ".plans/pilot/trail"));
  assert.deepEqual([out.on, out.cooks, out.problems], [true, { working: 0, parked: 0 }, []]);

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

test("R-JSTK-21 an unsigned request, another key's, an old generation's, a stale one or one for another route is refused and writes nothing; the granted actor's is done", (t) => {
  const k = kitchen(t);
  const before = commits(k);
  const old = k.actor;
  k.actor = grant(k);
  assert.equal(k.actor.generation, old.generation + 1);
  const stranger: Actor = { generation: k.actor.generation, seed: randomBytes(32).toString("hex") };
  const cases: [string, Answer][] = [
    ["unsigned", send(k, "trail", row("op-1", "planned"))],
    ["unsigned", send(k, "trail", { signed: JSON.stringify({ route: "trail", root: k.code, generation: k.actor.generation, time: Math.floor(Date.now() / 1000), request: row("op-1", "planned") }), signature: "" })],
    ["bad-signature", chef(k, "trail", row("op-1", "planned"), { actor: stranger })],
    ["stale-grant", chef(k, "trail", row("op-1", "planned"), { actor: old })],
    ["stale-request", chef(k, "trail", row("op-1", "planned"), { time: Math.floor(Date.now() / 1000) - 120 })],
    ["unsigned", send(k, "trail", envelope(k, "trail", row("op-1", "planned"), { route: "kitchen" }))],
  ];
  for (const [code, answer] of cases) {
    assert.equal(answer.exit, 3, JSON.stringify(answer.out));
    assert.equal(answer.out.code, code);
  }
  assert.equal(commits(k), before);
  assert.equal(fs.existsSync(records(k)), false);
  assert.equal(chef(k, "trail", row("op-1", "planned")).exit, 0);
  assert.equal(commits(k), before + 1);
  const record = JSON.parse(fs.readFileSync(recordFor(k, "op-1:planned"), "utf8"));
  assert.deepEqual([record.actor.role, record.actor.kitchen, record.actor.generation], ["chiperus", "pilot", k.actor.generation]);
  assert.match(git(k.plans, "log", "-1", "--format=%B"), /^Plans-Actor: chiperus\/\S+ generation 2$/m);
});

test("a kitchen with no actor grant refuses every request", (t) => {
  const k = kitchen(t);
  fs.rmSync(path.join(k.installed, "grants/actors"), { recursive: true });
  assert.equal(chef(k, "kitchen", {}).out.code, "no-actor-grant");
});

test("R-CAPI-5 a repeated operation returns the first reply and writes no second row", (t) => {
  const k = kitchen(t);
  const start = commits(k), codeHead = git(k.code, "rev-parse", "HEAD");
  const first = chef(k, "trail", row("op-1", "planned"));
  assert.equal(first.exit, 0, JSON.stringify(first.out));
  assert.equal(first.out.result.row, "planned");
  assert.equal(commits(k), start + 1);
  assert.deepEqual(chef(k, "trail", row("op-1", "planned")), first);
  assert.equal(commits(k), start + 1);
  assert.equal(chef(k, "trail", row("op-1", "opened PIL-1-S1")).out.result.row, "result");
  assert.equal(commits(k), start + 2);
  assert.equal(git(k.plans, "show", "--format=", "--name-only", "HEAD"), ".plans/pilot/trail/PIL-1.tsv");
  assert.match(git(k.plans, "log", "-1", "--format=%B"), /^Plans-Operation: op-1:result$/m);
  assert.equal(trailFile(k)[0], "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\toperation");
  assert.deepEqual(rows(k), [["planned", "", "op-1"], ["opened PIL-1-S1", "", "op-1"]]);
  assert.equal(git(k.code, "rev-parse", "HEAD"), codeHead);
  assert.equal(git(k.plans, "status", "--porcelain"), "");
});

test("R-JSTK-11 a repeated operation with other words is refused as a conflict and changes nothing", (t) => {
  const k = kitchen(t);
  chef(k, "trail", row("op-1", "planned"));
  const head = git(k.plans, "rev-parse", "HEAD"), record = fs.readFileSync(recordFor(k, "op-1:planned"), "utf8");
  const conflict = chef(k, "trail", row("op-1", "planned", "a different reason"));
  assert.equal(conflict.exit, 3);
  assert.equal(conflict.out.code, "operation-conflict");
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(fs.readFileSync(recordFor(k, "op-1:planned"), "utf8"), record);
});

test("a row committed before a stop reads as planned, is never fenced, and its repeat finishes it from its record even after the authority changed", (t) => {
  const k = kitchen(t);
  const start = commits(k);
  const first = chef(k, "trail", row("op-1", "planned")).out;
  const file = recordFor(k, "op-1:planned");
  const { reply: _reply, ...committed } = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify(committed));
  // The kitchen loses the setting its binding needs, so a fresh write would be refused.
  fs.writeFileSync(path.join(k.code, "kitchen.config"), '[paths.shared]\ntrail = ".plans/trail"\n');
  assert.equal(chef(k, "trail", row("op-2", "planned")).out.code, "no-cook-limit");
  assert.deepEqual(lookup(k, "op-1"), { operation: "op-1", status: "done", state: "planned" });
  assert.deepEqual(chef(k, "trail", row("op-1", "planned")).out, first);
  assert.equal(commits(k), start + 1);
  // The fence the lookup left takes no new planned row, and the committed one still replays.
  assert.deepEqual(chef(k, "trail", row("op-1", "planned")).out, first);
});

test("a row stopped after its record but before the branch moved is prepared again once, under current authority", (t) => {
  const k = kitchen(t);
  const start = commits(k);
  const base = git(k.plans, "rev-parse", "HEAD");
  chef(k, "trail", row("op-2", "planned"));
  const file = recordFor(k, "op-2:planned");
  const { reply: _r, ...begun } = JSON.parse(fs.readFileSync(file, "utf8"));
  // As if the writer stopped before its ref update: the branch and the writer's recorded tip are at the base.
  git(k.plans, "reset", "-q", "--hard", base);
  const journals = path.join(k.installed, "grants/plans-commits");
  for (const dir of fs.readdirSync(journals)) fs.writeFileSync(path.join(journals, dir, "writer-tip.json"), JSON.stringify({ ref: "refs/heads/main", commit: base }));
  fs.writeFileSync(file, JSON.stringify(begun));
  assert.equal(lookup(k, "op-3").state, "unknown");
  const again = chef(k, "trail", row("op-2", "planned"));
  assert.equal(again.exit, 0, JSON.stringify(again.out));
  assert.equal(commits(k), start + 1);
  assert.equal(trailFile(k).filter((r) => r.endsWith("\top-2")).length, 1);
});

test("a lookup that answers planned or unknown fences the key: a late planned row is refused as fenced, and a result row still closes the decision", (t) => {
  const k = kitchen(t);
  assert.deepEqual(lookup(k, "op-3"), { operation: "op-3", status: "done", state: "unknown" });
  const head = git(k.plans, "rev-parse", "HEAD");
  const late = chef(k, "trail", row("op-3", "planned"));
  assert.equal(late.exit, 3);
  assert.equal(late.out.code, "fenced");
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(chef(k, "trail", row("op-3", "never sent: fenced after a restart")).exit, 0);

  const planned = chef(k, "trail", row("op-9", "planned"));
  assert.deepEqual(lookup(k, "op-9"), { operation: "op-9", status: "done", state: "planned" });
  assert.deepEqual(chef(k, "trail", row("op-9", "planned")), planned);
  assert.equal(chef(k, "trail", row("op-9", "never sent: fenced after a restart")).exit, 0);
  assert.deepEqual(rows(k), [["never sent: fenced after a restart", "", "op-3"], ["planned", "", "op-9"], ["never sent: fenced after a restart", "", "op-9"]]);
});

test("R-PLANS-11 a commit the writer did not make is refused by name until the chef adopts it, and the next row writes on top of it", (t) => {
  const k = kitchen(t, false);
  const tip = git(k.plans, "rev-parse", "HEAD");
  const unadopted = chef(k, "trail", row("op-1", "planned"));
  assert.equal(unadopted.out.code, "foreign-commit");
  assert.match(unadopted.out.reason, new RegExp(tip));
  assert.equal(chefCommand(k, "__fixture-plans-adopt", k.code, tip).status, 0);
  assert.equal(chef(k, "trail", row("op-1", "planned")).exit, 0);

  // A direct commit that breaks a record: refused by name, and not adoptable until a commit fixes it.
  const loose = path.join(k.plans, ".plans/pilot/loose/cards");
  fs.mkdirSync(loose, { recursive: true });
  fs.writeFileSync(path.join(loose, "PIL-2.md"), card("PIL-2", "loose"));
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "A direct commit");
  const broken = git(k.plans, "rev-parse", "HEAD"), before = commits(k);
  const refused = chef(k, "trail", row("op-2", "planned"));
  assert.equal(refused.exit, 3);
  assert.equal(refused.out.code, "foreign-commit");
  assert.match(refused.out.reason, new RegExp(broken));
  assert.equal(commits(k), before);
  const stale = chefCommand(k, "__fixture-plans-adopt", k.code, tip);
  assert.equal(JSON.parse(stale.stdout).code, "not-the-tip");
  const unsound = chefCommand(k, "__fixture-plans-adopt", k.code, broken);
  assert.equal(unsound.status, 3);
  assert.equal(JSON.parse(unsound.stdout).code, "records-broken");
  assert.equal(chef(k, "trail", row("op-2", "planned")).out.code, "foreign-commit");
  fs.writeFileSync(path.join(loose, "..", "README.md"), "---\ntitle: Loose\nprefix: PIL\nstatus: active\n---\n");
  git(k.plans, "add", ".plans");
  git(k.plans, "commit", "-qm", "Fix the area");
  const fixed = git(k.plans, "rev-parse", "HEAD");
  assert.equal(chefCommand(k, "__fixture-plans-adopt", k.code, fixed).status, 0);
  assert.equal(chef(k, "trail", row("op-2", "planned")).exit, 0);
  assert.equal(git(k.plans, "rev-parse", "HEAD~1"), fixed);
});

test("a well-formed card outside the kitchen's namespace, or a malformed request, is refused and writes nothing", (t) => {
  const k = kitchen(t);
  const head = git(k.plans, "rev-parse", "HEAD");
  for (const name of ["OTHER-9", "BET-1"]) {
    const refused = chef(k, "trail", row("op-1", "planned", "w", name));
    assert.equal(refused.exit, 3, JSON.stringify(refused.out));
    assert.equal(refused.out.code, "outside-grant");
  }
  const { why: _why, ...missing } = row("op-2", "planned");
  for (const bad of [missing, { ...row("op-2", "planned"), extra: "x" }, row("op-2", "planned", "w", "../../x")])
    assert.equal(chef(k, "trail", bad).exit, 3);
  assert.equal(chef(k, "kitchen", { extra: "x" }).exit, 3);
  assert.equal(git(k.plans, "rev-parse", "HEAD"), head);
  assert.equal(fs.existsSync(records(k)), false);
});
