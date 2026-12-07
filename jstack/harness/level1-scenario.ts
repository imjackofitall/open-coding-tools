// Level 1's scenario on real processes (specifications/jstack/api-contract.md, R-JSTK-37), as far as level 1 reaches:
// the Go broker built as its test executable (fixture-jstack, whose fixture chef signs with a seed it is handed, never
// the Keychain) installed under a throwaway HOME, a disposable clone of this repo bound to a plans checkout, and the
// debug Chipolata with its test keychain. It prints PASS or FAIL per step and exits 1 on any failure.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, `cargo build --offline` in chipolata/native, and
// `bash jstack/harness/go/install.sh` for the old writers it runs from .scratch/jstack-bin.
// Run: bun jstack/harness/level1-scenario.ts
import { spawn, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";

const repo = path.resolve(import.meta.dirname, "../..");
const gitEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const results: { step: string; ok: boolean; detail: string }[] = [];
const note = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${detail ? `\n    ${detail.trim().replaceAll("\n", "\n    ")}` : ""}`);
};
const git = (dir: string, ...args: string[]) => {
  const r = spawnSync("/usr/bin/git", ["-C", dir, ...args], { env: gitEnv, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

// --- Stage: one temp dir holding the home, its installed broker, the test keychain and the kitchen.
const S = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "level1-scenario-")));
const home = path.join(S, "home");
const inst = path.join(home, "Library/Application Support/jstack");
const bin = path.join(inst, "bin");
const launcher = path.join(bin, "fixture-jstack");
const keychain = path.join(S, "keychain");
const chipolata = path.join(repo, "chipolata/native/target/debug/chipolata");
fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
fs.chmodSync(inst, 0o700);
fs.mkdirSync(path.join(inst, "grants"), { mode: 0o700 });
fs.mkdirSync(keychain, { mode: 0o700 });
const go = spawnSync("go", ["test", "-c", "-o", launcher, "./jstack/cli/go"], {
  cwd: repo, encoding: "utf8", env: { ...process.env, GO111MODULE: "off", GOTOOLCHAIN: "local", GOENV: "off", GOPROXY: "off", GOSUMDB: "off", CGO_ENABLED: "0" },
});
if (go.status !== 0) throw new Error(go.stderr);
const bundle = spawnSync(process.execPath, ["build", "jstack/cli/project-read.ts", "--target=bun", "--outfile", path.join(bin, "jstack-project-read.js")], { cwd: repo, encoding: "utf8" });
if (bundle.status !== 0) throw new Error(bundle.stderr);
fs.copyFileSync(process.execPath, path.join(bin, "bun"));
fs.chmodSync(path.join(bin, "bun"), 0o700);
fs.chmodSync(launcher, 0o700);
// The installed name Chipolata runs. It passes only the broker's own routes to the fixture build, whose TestMain
// locates the login installation from its own path; any other argument would run the Go test suite.
fs.writeFileSync(path.join(bin, "jstack"), `#!/bin/sh
case "$1" in __project-chef|__project-read|__project-publish|__project-destination) exec "\${0%/*}/fixture-jstack" "$@" ;; esac
echo "level1-scenario: refused $1" >&2
exit 2
`, { mode: 0o700 });

// --- Kitchen: a clone of this repo as the code checkout, and a plans checkout, both under the fixture chef's key.
const issuer = newSeed();
const code = path.join(S, "code"), plans = path.join(S, "plans");
const CONFIG = '[paths.shared]\ntrail = ".plans/trail"\n\n[team]\ncook_limit = 2\npark_minutes = 10\n';
git(S, "clone", "-q", "--no-local", repo, code);
git(code, "checkout", "-qB", "main");
for (const dir of [code]) {
  git(dir, "config", "user.name", "Chef fixture");
  git(dir, "config", "user.email", "chef@example.test");
  git(dir, "config", "commit.gpgSign", "false");
}
writeOwnerPublic(code, publicOf(issuer)!);
fs.writeFileSync(path.join(code, "kitchen.config"), CONFIG);
fs.mkdirSync(plans);
git(plans, "init", "-qb", "main", "--template=");
git(plans, "config", "user.name", "Chef fixture");
git(plans, "config", "user.email", "chef@example.test");
git(plans, "config", "commit.gpgSign", "false");
writeOwnerPublic(plans, publicOf(issuer)!);
const sample = fs.readFileSync(path.join(repo, "jstack/cli/fixtures/kitchen/.plans/studio/cards/PS-13.md"), "utf8");
const area = path.join(plans, ".plans/pilot/work");
fs.mkdirSync(path.join(area, "cards"), { recursive: true });
fs.writeFileSync(path.join(area, "README.md"), "---\ntitle: Work\nprefix: PIL\nstatus: active\n---\n");
fs.writeFileSync(path.join(area, "cards/PIL-1.md"), sample.replace(/^id: .*$/m, "id: PIL-1").replace(/^area: .*$/m, "area: work"));
git(plans, "add", ".plans");
git(plans, "commit", "-qm", "the pilot namespace");

const chefCmd = (verb: string, ...args: string[]) => spawnSync(launcher, [verb, ...args], { input: issuer, env: gitEnv, encoding: "utf8", timeout: 60_000 });
const must = (step: string, r: ReturnType<typeof spawnSync>) => {
  note(step, r.status === 0, r.status === 0 ? "" : `exit ${r.status}\n${r.stdout}${r.stderr}`);
  if (r.status !== 0) finish();
  return r;
};
must("fixture-register the code checkout", chefCmd("__fixture-register", code));
must("destinations set + binding sign + cutover fence/live (fixture-bind)", chefCmd("__fixture-bind", code, plans, "pilot"));
const kitchenId = JSON.parse(fs.readFileSync(path.join(code, ".git/jstack/binding.json"), "utf8")).binding.kitchen;

// --- Chiperus, as the chef runs it.
const chiperusEnv = { HOME: home, PATH: "/usr/bin:/bin", CHIPOLATA_TEST_KEYCHAIN: keychain, TERM: "xterm-256color", TERM_PROGRAM: "ghostty" };
const validate = () => spawnSync(chipolata, ["--executive-chef", "--validate-config"], { cwd: code, env: chiperusEnv, encoding: "utf8", timeout: 60_000 });
const show = (r: ReturnType<typeof spawnSync>) => `exit ${r.status}\n${String(r.stdout)}${String(r.stderr)}`;

let r = validate();
const named = /--public-key ([0-9a-f]{64})/.exec(String(r.stderr))?.[1];
note("start with no grant is refused before any model, naming a key (no-actor-key)", r.status === 2 && /\[no-actor-key\]/.test(String(r.stderr)) && !!named, show(r));
if (!named) finish();

const stranger = randomBytes(32).toString("hex");
const strangerPub = (() => {
  const der = createPublicKey(privateKey(stranger)).export({ format: "der", type: "spki" });
  return der.subarray(-32).toString("hex");
})();
must("grant another key (an invalid grant for this Chiperus)", chefCmd("__fixture-actor-grant", code, strangerPub));
r = validate();
note("start under a grant naming another key is refused (stale-grant), same key named again", r.status === 2 && /\[stale-grant\]/.test(String(r.stderr)) && String(r.stderr).includes(named!), show(r));

must("grant Chiperus's named key", chefCmd("__fixture-actor-grant", code, named!));
must("plans adopt the plans tip (signed jstack plans adopt)", chefCmd("__fixture-plans-adopt", code, git(plans, "rev-parse", "HEAD")));
r = validate();
note("--validate-config against the staged Go jstack", r.status === 0, show(r));

// --- Chiperus's own key, from the test keychain, to drive its routes directly as Chipolata signs them.
function privateKey(seed: string) {
  return createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
}
const seed = (() => {
  for (const f of fs.readdirSync(keychain)) {
    const data = fs.readFileSync(path.join(keychain, f), "utf8");
    const [account, secret] = [data.slice(0, data.indexOf("\n")), data.slice(data.indexOf("\n") + 1)];
    if (account.endsWith(` granted ${named}`)) return secret;
  }
  return "";
})();
note("the test keychain holds the granted key", seed.length === 64, seed ? "" : fs.readdirSync(keychain).join(", "));
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as any)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
const DOMAIN = Buffer.from("jstack-chiperus-request-v1\0");
type Answer = { exit: number | null; json: any; raw: string };
function route(name: string, request: Record<string, unknown>, extra: Record<string, string> = {}): Answer {
  const operation = name === "trail_append" ? request.request : name === "lookup" ? request.operation : randomUUID();
  const envelope = { operation, destination: kitchenId, verb: name, request, time: Math.floor(Date.now() / 1000) };
  const signature = sign(null, Buffer.concat([DOMAIN, Buffer.from(canonical(envelope))]), privateKey(seed)).toString("hex");
  const out = spawnSync(path.join(bin, "jstack"), ["__project-chef", name, code], { input: JSON.stringify({ envelope, signature }), env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C", ...extra }, cwd: "/", encoding: "utf8", timeout: 60_000 });
  let json: any = {};
  try { json = JSON.parse(out.stdout); } catch {}
  return { exit: out.status, json, raw: `exit ${out.status} signal ${out.signal}\n${out.stdout}${out.stderr}` };
}
const commits = () => Number(git(plans, "rev-list", "--count", "HEAD"));
const row = (request: string, operation: string, result = "") =>
  ({ request, operation, phase: result ? "result" : "planned", card: "PIL-1", decision: "open one cook for PIL-1", why: "the smoke", evidence: "PIL-1's brief", result });

const status = route("kitchen_status", {});
note("kitchen_status: level 1, switch off and unrecorded, no cooks", status.exit === 0 && status.json.result?.level === 1 && status.json.result?.switch?.state === "off" && status.json.result?.switch?.recorded === false && Object.values(status.json.result?.cooks ?? { x: 1 }).every((n) => n === 0), status.raw);

// A planned trail row while the chef makes a versioned board edit: each one plans commit.
const plansBefore = commits();
const card = ".plans/pilot/work/cards/PIL-1.md";
const version = git(plans, "rev-parse", `HEAD:${card}`);
const edit = spawn(launcher, ["__fixture-plans-write", code, JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version, by: "Ben", actions: [{ do: "priority", priority: "P1" }] }] })], { env: gitEnv });
edit.stdin.end(issuer);
let editOut = "";
edit.stdout.on("data", (d) => (editOut += d));
edit.stderr.on("data", (d) => (editOut += d));
const editDone = Promise.withResolvers<number | null>();
edit.on("exit", (c) => editDone.resolve(c));
const planned = row("smoke-r1", "smoke-op1");
const appended = route("trail_append", planned);
const editExit = await editDone.promise;
note("a signed planned trail row lands", appended.exit === 0 && appended.json.status === "done", appended.raw);
note("the chef's versioned board edit (plans write) lands at the same time", editExit === 0 && /"status":"done"/.test(editOut), `exit ${editExit}\n${editOut}`);
note("the trail row and the board edit are each one plans commit", commits() === plansBefore + 2, `${plansBefore} -> ${commits()}\n${git(plans, "log", "--format=%s%n%b", `-${commits() - plansBefore}`)}`);
const repeat = route("trail_append", planned);
note("the same request again answers its first reply byte for byte", repeat.raw === appended.raw, repeat.raw);
const stale = spawnSync(launcher, ["__fixture-plans-write", code, JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version, by: "Ben", actions: [{ do: "priority", priority: "P2" }] }] })], { input: issuer, env: gitEnv, encoding: "utf8" });
note("a board edit at the old version refuses conflict", /conflict/.test(stale.stdout + stale.stderr) && stale.status !== 0, show(stale));

// A trail write's reply is lost: the broker dies after its receipt, before it answers; the same request ID recovers it.
for (const point of ["chiperus-recorded"]) {
  const before = commits();
  const id = `smoke-lost-${point}`;
  const lost = route("trail_append", row(id, `op-${point}`), { JSTACK_CRASH_AT: point });
  const again = route("trail_append", row(id, `op-${point}`));
  const twice = route("trail_append", row(id, `op-${point}`));
  note(`reply lost at ${point}: the repeat answers done, one commit, and repeats byte for byte`, lost.json.status !== "done" && again.json.status === "done" && commits() === before + 1 && twice.raw === again.raw, `lost: ${lost.raw}\nrepeat: ${again.raw}\ncommits ${before} -> ${commits()}`);
}

// A delayed request arrives after a lookup fenced its key: refused as fenced; its result row is accepted.
note("planned row for the delayed operation", route("trail_append", row("smoke-r-delay", "smoke-delayed")).json.status === "done");
const fence = route("lookup", { operation: "smoke-delayed" });
note("lookup of a never-sent operation fences it", fence.exit === 0 && fence.json.result?.fenced === true, fence.raw);
const delayed = route("trail_append", { ...row("smoke-delayed", "smoke-inner"), decision: "the delayed request itself" });
note("the delayed request is refused as fenced", delayed.exit === 3 && /fenced/.test(delayed.json.code ?? ""), delayed.raw);
const closing = route("trail_append", row("smoke-r-delay-close", "smoke-delayed", "never sent: fenced"));
note("its result row is accepted", closing.json.status === "done", closing.raw);

const read = route("read_trail", { card: "", after: "", limit: 100, unfinished: true });
note("read_trail unfinished shows the planned row", read.exit === 0 && read.json.result?.rows?.some((x: any) => x.operation === "smoke-op1"), read.raw);
const events = route("read_events", { epoch: "", after: 0, limit: 100 });
note("read_events answers an epoch", events.exit === 0 && typeof events.json.result?.epoch === "string", events.raw);

// Every legacy writer in reach is refused in the bound kitchen, before it writes. Each runs from the clone.
const legacy: [string, string[]][] = [
  ["trail.ts append", [process.execPath, path.join(code, "jstack/trail/trail.ts"), "append", path.join(code, ".plans/trail/x.tsv"), "--phase", "p", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "r"]],
  ["jstack trail append (Go)", [path.join(repo, ".scratch/jstack-bin/jstack"), "trail", "append", path.join(code, ".plans/trail/x.tsv"), "--phase", "p", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "r"]],
  ["jstack orders new (Go)", [path.join(repo, ".scratch/jstack-bin/jstack"), "orders", "new"]],
  ["orders.ts new", [process.execPath, path.join(code, "jstack/orders/orders.ts"), "new"]],
  ["jstack.ts card propose", [process.execPath, path.join(code, "jstack/cli/jstack.ts"), "card", "propose", "work", "--title", "A legacy card", "--agent", "smoke", "--json"]],
];
// The old in-repo board as a kitchen kept it before the cutover, so the order writers reach their binding check.
fs.mkdirSync(path.join(code, ".plans/work/cards"), { recursive: true });
fs.writeFileSync(path.join(code, ".plans/work/README.md"), "---\ntitle: Work\nprefix: PIL\nstatus: active\n---\n");
const plansNow = commits(), codeNow = git(code, "status", "--porcelain");
for (const [name, argv] of legacy) {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: code, env: { ...gitEnv, HOME: home }, encoding: "utf8", timeout: 60_000, input: "---\ntitle: A legacy card\narea: work\nowner: Ben\n---\n" });
  const text = `${r.stdout}${r.stderr}`;
  note(`legacy ${name} is refused in the bound kitchen`, r.status !== 0 && /bound|level 1|not-live|refus/i.test(text), `exit ${r.status}\n${text.slice(0, 600)}`);
}
note("no legacy route wrote the plans or the code checkout", commits() === plansNow && git(code, "status", "--porcelain") === codeNow, git(code, "status", "--porcelain"));

// --- Restart: Chiperus opens its pane (no model connects until a prompt), sorts out the planned row, and quits.
// expect gives it a terminal; exit 0 means the pane was still up after `seconds`, 7 that Chiperus exited first.
type Pane = { code: number | null; out: string };
async function runPane(seconds: number, extra: Record<string, string> = {}): Promise<Pane> {
  const script = `set timeout ${seconds}; spawn -noecho ${chipolata} --executive-chef; stty rows 40 columns 120 < $spawn_out(slave,name); expect { eof { catch wait r; exit 7 } timeout { exit 0 } }`;
  const child = spawn("/usr/bin/expect", ["-c", script], { cwd: code, env: { ...chiperusEnv, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const { promise, resolve } = Promise.withResolvers<Pane>();
  child.on("exit", (c) => resolve({ code: c, out }));
  const pane = await promise;
  if (pane.code === 0 && !/Refused/.test(pane.out)) spawnSync("/usr/bin/pkill", ["-f", `${chipolata} --executive-chef`]);
  return pane;
}
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b[()][0-9A-Za-z]/g, "").replace(/\r/g, "");

const firstRun = runPane(14);
await sleep(5000);
const second = await runPane(5);
note("a second instance is refused before any model (kitchen-busy)", /Refused \[kitchen-busy\]/.test(strip(second.out)), `exit ${second.code}\n${strip(second.out).slice(-800)}`);
const first = await firstRun;
note("Chiperus starts its pane in the bound kitchen, showing the kitchen off", first.code === 0 && !/Refused/.test(first.out) && /Kitchen off/.test(strip(first.out)), `exit ${first.code}\n${strip(first.out).replace(/[▀▄]+/g, " ").slice(0, 400)}`);

const resultsFor = (op: string) =>
  ((route("read_trail", { card: "PIL-1", after: "", limit: 100, unfinished: false }).json.result?.rows ?? []) as any[]).filter((x) => x.operation === op && x.phase === "result");
const closed = resultsFor("smoke-op1");
note("on start Chiperus looked up the planned row and closed it once (fenced, never sent)", closed.length === 1 && /never sent/.test(closed[0]?.result ?? ""), JSON.stringify(closed));
const open = route("read_trail", { card: "", after: "", limit: 100, unfinished: true });
note("every open planned row was closed by lookup", open.exit === 0 && open.json.result?.rows?.length === 0, open.raw);
const look = route("lookup", { operation: "smoke-op1" });
note("lookup of the closed operation answers fenced", look.exit === 0 && look.json.result?.state === "fenced", look.raw);
const afterFirst = commits();

// --- Restart after an event and an epoch reset while down.
const ev = spawnSync(launcher, ["__fixture-events", code], { input: JSON.stringify([{ time: "2026-12-08T00:00:00Z", operation: `${kitchenId}/chef/smoke-ev1`, kind: "card", subject: "PIL-1", outcome: "changed", record: "", step: 1, closes: "", final: true }]), env: gitEnv, encoding: "utf8" });
note("append one event to the kitchen's log", ev.status === 0, show(ev));
const again = await runPane(8);
note("restart reads the new event and keeps its pane", again.code === 0 && !/Refused/.test(again.out), `exit ${again.code}\n${strip(again.out).slice(-800)}`);
note("the restart sends nothing again: no new plans commit, still one result row", commits() === afterFirst && resultsFor("smoke-op1").length === 1, `${afterFirst} -> ${commits()}`);
const reset = spawnSync(launcher, ["__fixture-events", code, "reset"], { input: "", env: gitEnv, encoding: "utf8" });
note("reset the log's epoch while Chiperus is down", reset.status === 0, show(reset));
const afterReset = await runPane(8);
note("restart after an epoch reset keeps its pane", afterReset.code === 0 && !/Refused/.test(afterReset.out), `exit ${afterReset.code}\n${strip(afterReset.out).slice(-800)}`);
const sessions = (() => {
  const found: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".jsonl")) found.push(p); } };
  walk(path.join(home));
  return found.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
})();
const places = sessions.flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter((l) => l.includes('"place"')));
note("the session journals saved a place", places.length > 0, places.slice(-4).join("\n") || sessions.join("\n"));
const lastPlace = JSON.parse(places.at(-1) ?? "{}");
const end = route("kitchen_status", {});
note("after the reset Chiperus read from the start of the new epoch", lastPlace.epoch === end.json.result?.epoch, `${places.at(-1)}\n${end.raw}`);
note("kitchen_status still reports off with no cooks", end.json.result?.switch?.state === "off" && Object.values(end.json.result?.cooks ?? { x: 1 }).every((n) => n === 0), end.raw);
note("no cook started and the code checkout is untouched", !fs.existsSync(path.join(code, ".stations")) && git(code, "rev-parse", "HEAD") === git(repo, "rev-parse", "HEAD"), git(code, "status", "--porcelain"));

finish();

function finish(): never {
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${S}`);
  process.exit(failed.length ? 1 : 0);
}
