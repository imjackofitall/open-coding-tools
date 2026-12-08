// Level 1's scenario on real processes (specifications/jstack/api-contract.md, R-JSTK-37), as far as level 1 reaches:
// the Go broker built as its test executable (fixture-jstack, whose fixture chef signs with a seed it is handed, never
// the Keychain) installed under a throwaway HOME, a disposable clone of this repo bound to a plans checkout, and the
// debug Chipolata with its test keychain. It prints PASS or FAIL per step and exits 1 on any failure.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, a debug `cargo build --offline` in chipolata/native, and
// `bash jstack/harness/go/install.sh` for the old writers it runs from .scratch/jstack-bin.
// Run: bun jstack/harness/level1-scenario.ts
import { spawn, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
// The clone's remote is a bare repository of its own, so no route can push to this repo, and its state is compared.
const remote = path.join(S, "remote.git");
git(S, "clone", "-q", "--bare", code, remote);
git(code, "remote", "set-url", "origin", remote);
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
// Chiperus finds the installed jstack from the account's user record; its debug build takes the fixture account here.
const chiperusEnv = { HOME: home, PATH: "/usr/bin:/bin", CHIPOLATA_TEST_KEYCHAIN: keychain, CHIPOLATA_TEST_ACCOUNT_HOME: home, TERM: "xterm-256color", TERM_PROGRAM: "ghostty" };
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

// A trail write's reply is lost: the broker dies before the plans commit (chiperus-recorded) or after it and its writer
// tip, before the receipt (plans-tip). The same request ID finishes it, one commit, and answers the same bytes again.
for (const point of ["chiperus-recorded", "plans-tip"]) {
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

// --- What a stop leaves for Chiperus's restart, made as Chipolata makes its requests:
//  smoke-op1  planned, its request never sent (above);
//  ans-1      planned, and jstack answered the operation (a row under request ans-1), then Chiperus was killed before
//             its result row;
//  held-1     planned, and jstack accepted it and is still carrying it, so it stays open for its final event.
note("planned row for an operation jstack then answers", route("trail_append", row("r-ans", "ans-1")).json.status === "done");
const answered = route("trail_append", { ...row("ans-1", "about-PIL-1", "noted in the kitchen's trail"), card: "" });
note("jstack answers the operation, and Chiperus is killed before its result row", answered.json.status === "done", answered.raw);
note("planned row for an operation jstack accepted", route("trail_append", row("r-held", "held-1")).json.status === "done");
const operations = path.join(code, ".git/jstack/operations");
const recordFile = (op: string) => path.join(operations, `${createHash("sha256").update(`${kitchenId}/chiperus/${op}`).digest("hex")}.json`);
// Level 1 has no route that answers accepted, so the fixture records one, as jstack would.
fs.writeFileSync(recordFile("held-1"), JSON.stringify({ id: `${kitchenId}/chiperus/held-1`, caller: "chiperus", destination: kitchenId, route: "trail_append",
  request: {}, digest: "0".repeat(64), receipt: { status: "accepted" } }));
const ansRecord = fs.readFileSync(recordFile("ans-1"), "utf8");

// --- Chiperus on real processes, each one this script's own child. With no terminal it opens its session, sorts out
// what a stop left and reads the log, then exits 2 at the terminal check: a checkpoint, with no timer and no pkill.
const chiperus = (extra: Record<string, string> = {}) => spawnSync(chipolata, ["--executive-chef"], { cwd: code, env: { ...chiperusEnv, ...extra }, encoding: "utf8", timeout: 120_000 });
const checkpoint = (r: ReturnType<typeof spawnSync>) => r.status === 2 && /interactive colour terminal/.test(String(r.stderr));
const sessionsDir = path.join(home, ".chipolata-sessions");
type Place = { epoch: string; last: number };
const place = (): Place | undefined => {
  if (!fs.existsSync(sessionsDir)) return undefined;
  const records = fs.readdirSync(sessionsDir).filter((f) => f.endsWith(".jsonl")).sort((a, b) => fs.statSync(path.join(sessionsDir, a)).mtimeMs - fs.statSync(path.join(sessionsDir, b)).mtimeMs)
    .flatMap((f) => fs.readFileSync(path.join(sessionsDir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Place & { type: string }));
  const last = records.filter((r) => r.type === "place").at(-1);
  return last && { epoch: last.epoch, last: last.last };
};
const epoch = () => fs.readFileSync(path.join(code, ".git/jstack/events/epoch"), "utf8").replaceAll('"', "").trim();
const lastSeq = () => route("read_events", { epoch: epoch(), after: 0, limit: 500 }).json.result?.next as number;
const rowsAt = (card: string, unfinished = false) => {
  const rows: any[] = [];
  for (let after = ""; ; ) {
    const page = route("read_trail", { card, after, limit: 100, unfinished }).json.result;
    rows.push(...(page?.rows ?? []));
    if (!page?.next) return rows;
    after = page.next;
  }
};
const resultRows = (op: string) => rowsAt("").filter((x) => x.operation === op && x.phase === "result");

// The pane, once: a terminal from expect, this script's own child, which prints the Chipolata process it started.
// Ready is the drawn screen naming the kitchen off; the script then refuses a second instance and stops the first by
// its PID. The pane draws its words between escape sequences, so the script reads them with the escapes taken out.
const expectScript = `set timeout 120; spawn -noecho ${chipolata} --executive-chef; stty rows 40 columns 120 < $spawn_out(slave,name)
puts stderr "CHILD [exp_pid]"
expect { eof { exit 0 } timeout { exit 8 } }`;
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b[()][0-9A-Za-z]/g, "").replace(/\r/g, "");
const pane = spawn("/usr/bin/expect", ["-c", expectScript], { cwd: code, env: chiperusEnv, stdio: ["ignore", "pipe", "pipe"] });
let paneOut = "", paneErr = "";
const ready = Promise.withResolvers<boolean>();
pane.stdout.on("data", (d: Buffer) => { paneOut += d; if (/Kitchen off/.test(strip(paneOut))) ready.resolve(true); });
pane.stderr.on("data", (d: Buffer) => (paneErr += d));
const paneExit = Promise.withResolvers<number | null>();
pane.on("exit", (c: number | null) => { ready.resolve(false); paneExit.resolve(c); });
const up = await ready.promise;
const child = Number(/CHILD (\d+)/.exec(paneErr)?.[1]);
note("Chiperus starts its pane in the bound kitchen, showing the kitchen off", up, `${paneErr}\n${strip(paneOut).replace(/[▀▄]+/g, " ").slice(0, 400)}`);
const second = chiperus();
note("a second instance is refused before any model (kitchen-busy)", second.status === 2 && /Refused \[kitchen-busy\]/.test(second.stderr), show(second));
if (up && child > 0) process.kill(child, "SIGTERM");
note("the pane stops when its own process is stopped", (await paneExit.promise) === 0, paneErr);

// What the start sorted out: each open row looked up and closed once, the answered one with its outcome, and nothing
// carried out again.
note("the never-sent operation was closed once, as never sent", resultRows("smoke-op1").length === 1 && /never sent/.test(resultRows("smoke-op1")[0]?.result ?? ""), JSON.stringify(resultRows("smoke-op1")));
note("the answered operation was closed once, with its outcome", resultRows("ans-1").length === 1 && /^answered/.test(resultRows("ans-1")[0]?.result ?? ""), JSON.stringify(resultRows("ans-1")));
const look = route("lookup", { operation: "ans-1" });
note("lookup of the answered operation returns its outcome", look.json.result?.state === "answered" && look.json.result?.outcome?.status === "done", look.raw);
note("the answered operation was never sent again", rowsAt("").filter((x) => x.operation === "about-PIL-1").length === 1 && fs.readFileSync(recordFile("ans-1"), "utf8") === ansRecord, "");
note("only the accepted row stays open", JSON.stringify(rowsAt("", true).map((x) => x.operation)) === '["held-1"]', JSON.stringify(rowsAt("", true)));
const settled = commits();
let r2 = chiperus();
note("a restart sends nothing again", checkpoint(r2) && commits() === settled && resultRows("ans-1").length === 1 && resultRows("smoke-op1").length === 1, `${show(r2)}\ncommits ${settled} -> ${commits()}`);
note("the place is the end of the log", JSON.stringify(place()) === JSON.stringify({ epoch: epoch(), last: lastSeq() }), `${JSON.stringify(place())} vs ${epoch()} ${lastSeq()}`);

// --- Killed after handling a matching event and before saving its place. The held operation's final event lands;
// Chiperus writes its result row from it and is killed there, by its own crash point, before it saves its place.
const appendEvents = (list: object[]) => spawnSync(launcher, ["__fixture-events", code], { input: JSON.stringify(list), env: gitEnv, encoding: "utf8" });
const savedBefore = place();
note("the held operation's final event is appended", appendEvents([{ time: "2026-12-08T00:00:00Z", operation: `${kitchenId}/chiperus/held-1`, kind: "card", subject: "PIL-1",
  outcome: "carried out", record: "", step: 3, closes: "", final: true }]).status === 0);
const eventSeq = lastSeq();
const killed = chiperus({ CHIPOLATA_CRASH_AT: "chef-event-handled" });
note("Chiperus is killed after handling the event", killed.signal === "SIGKILL", show(killed));
note("its result row was written once", commits() === settled + 1 && resultRows("held-1").length === 1 && resultRows("held-1")[0]?.result === "card: carried out", JSON.stringify(resultRows("held-1")));
note("its saved place is still before the event", JSON.stringify(place()) === JSON.stringify(savedBefore), `${JSON.stringify(place())} vs ${JSON.stringify(savedBefore)}`);
const opRecords = () => fs.readdirSync(operations).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(operations, f), "utf8")));
const closeRecord = opRecords().find((x) => x.request?.operation === "held-1" && x.request?.phase === "result");
r2 = chiperus();
note("restarted, it reads the event again from its saved place and saves its place past it", checkpoint(r2) && JSON.stringify(place()) === JSON.stringify({ epoch: epoch(), last: eventSeq }), `${show(r2)}\n${JSON.stringify(place())}`);
const closeAgain = opRecords().filter((x) => x.request?.operation === "held-1" && x.request?.phase === "result");
note("the event handled twice sent the same request ID, and jstack answered it as a repeat",
  !!closeRecord && closeAgain.length === 1 && closeAgain[0].id === closeRecord.id && JSON.stringify(closeAgain[0].receipt) === JSON.stringify(closeRecord.receipt) && commits() === settled + 1 && resultRows("held-1").length === 1,
  closeRecord?.id ?? "no close record");
const repeatClose = route("trail_append", closeRecord?.request ?? {});
note("the close, signed afresh, answers its first receipt", JSON.stringify(repeatClose.json) === JSON.stringify(closeRecord?.receipt), repeatClose.raw);

// --- The log's epoch is reset while Chiperus is down, with one event in the new epoch; it reads it from the start.
note("reset the log's epoch while Chiperus is down", spawnSync(launcher, ["__fixture-events", code, "reset"], { input: "", env: gitEnv, encoding: "utf8" }).status === 0);
note("one event lands in the new epoch", appendEvents([{ time: "2026-12-08T00:01:00Z", operation: `${kitchenId}/chef/after-reset`, kind: "card", subject: "PIL-1", outcome: "changed", record: "", step: 1, closes: "", final: true }]).status === 0);
r2 = chiperus();
note("restarted after the reset, it consumes the new epoch from its start", checkpoint(r2) && JSON.stringify(place()) === JSON.stringify({ epoch: epoch(), last: 1 }) && commits() === settled + 1, `${show(r2)}\n${JSON.stringify(place())}`);

// --- Every legacy route of the route table, run against the bound kitchen from the clone. Each must fail before any
// effect: the refs, index and files of both checkouts, the account's records, the event log, the remote and the
// processes must be exactly as before. The routes the table names as refused must say so in the binding's words.
const native = path.join(repo, ".scratch/jstack-bin");
const digestTree = (dir: string, skip: (rel: string) => boolean = () => false): string => {
  const h = createHash("sha256");
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name), rel = path.relative(dir, p);
      if (skip(rel)) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) h.update(`${rel}\0`).update(fs.readFileSync(p));
      else h.update(`${rel}\0link\0`);
    }
  };
  walk(dir);
  return h.digest("hex");
};
const ourProcesses = () => spawnSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout.split("\n").filter((l) => l.includes(S) && !l.includes("/bin/ps")).sort().join("\n");
const snapshot = () => ({
  codeRefs: git(code, "for-each-ref", "--format=%(refname) %(objectname)"),
  // Git's objects may gain a loose object from a read, and any status refreshes the index's stat data: the staged
  // entries are compared instead of the index file. Refs, logs, config and jstack's records may not change at all.
  codeGit: digestTree(path.join(code, ".git"), (rel) => rel.startsWith("objects") || rel === "FETCH_HEAD" || rel === "index"),
  codeIndex: git(code, "ls-files", "--stage"),
  codeTree: git(code, "status", "--porcelain=v1", "--untracked-files=all", "--ignored").split("\n").filter((l) => !/ \.scratch\/hooks\//.test(l)).join("\n"),
  plansRefs: git(plans, "for-each-ref", "--format=%(refname) %(objectname)"),
  plansGit: digestTree(path.join(plans, ".git"), (rel) => rel.startsWith("objects") || rel === "index"),
  plansIndex: git(plans, "ls-files", "--stage"),
  plansTree: git(plans, "status", "--porcelain=v1", "--untracked-files=all", "--ignored"),
  account: digestTree(inst),
  remote: git(remote, "for-each-ref", "--format=%(refname) %(objectname)"),
  processes: ourProcesses(),
});
type Snapshot = ReturnType<typeof snapshot>;
const changes = (a: Snapshot, b: Snapshot) => (Object.keys(a) as (keyof Snapshot)[]).filter((k) => a[k] !== b[k]);
const env = { ...gitEnv, HOME: home, JSTACK_NATIVE_DIR: native };
// The TypeScript routes run from this checkout, whose display dependencies are installed, against the kitchen.
const bunTs = (file: string, ...args: string[]) => [process.execPath, "--no-install", "--no-env-file", path.join(repo, file), ...args];
const specRequest = path.join(S, "spec-request.json");
fs.writeFileSync(specRequest, JSON.stringify({ code, plans, project: "pilot", ref: "refs/heads/main", spec: "spec.md", requirement: "REQ-1", check: "true" }));
const bound = /bound kitchen|is refused in a bound|from jstack level|binding/i;
const table: { route: string; argv: string[]; input?: string; says?: RegExp }[] = [
  { route: "card propose (CLI)", argv: bunTs("jstack/cli/jstack.ts", "card", "propose", "work", "--title", "A legacy card", "--agent", "smoke", "--json"), says: bound },
  { route: "card move (CLI)", argv: bunTs("jstack/cli/jstack.ts", "card", "move", "PIL-1", "doing", "--chef", "smoke", "--json"), says: bound },
  { route: "orders new (Go)", argv: [path.join(native, "jstack"), "orders", "new", "--kitchen", code], input: "title: X\narea: work\nowner: Ben\n", says: bound },
  { route: "orders new (TypeScript)", argv: bunTs("jstack/orders/orders.ts", "new", "--kitchen", code), input: "title: X\narea: work\nowner: Ben\n", says: bound },
  { route: "trail append (Go)", argv: [path.join(native, "jstack"), "trail", "append", path.join(code, ".plans/trail/x.tsv"), "--phase", "p", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "r"], says: bound },
  { route: "trail append (TypeScript)", argv: bunTs("jstack/trail/trail.ts", "append", path.join(code, ".plans/trail/x.tsv"), "--phase", "p", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "r"), says: bound },
  { route: "detective-chip.ts publish", argv: bunTs("jstack/executive-chef/detective-chip.ts", "publish", code), input: JSON.stringify({ area: "work", findings: [] }), says: bound },
  // approve asks for a terminal before anything else, so without one it never reaches the Keychain.
  { route: "spec-card-owner.ts approve (no terminal)", argv: bunTs("jstack/executive-chef/spec-card-owner.ts", "approve", specRequest, "0".repeat(64), "nobody") },
  { route: "integrate (CLI)", argv: bunTs("jstack/cli/jstack.ts", "integrate", "S1", "--json"), says: bound },
  { route: "integrate (go-core)", argv: [path.join(native, "go-core"), "integrate", "S1"], says: bound },
  { route: "station land", argv: bunTs("jstack/cli/jstack.ts", "station", "land", "S1", "--json"), says: bound },
  { route: "station new", argv: bunTs("jstack/cli/jstack.ts", "station", "new", "S1", "--holder", "smoke", "--json"), says: bound },
  { route: "station reclaim", argv: bunTs("jstack/cli/jstack.ts", "station", "reclaim", "S1", "--json"), says: bound },
  { route: "station done", argv: bunTs("jstack/cli/jstack.ts", "station", "done", "S1", "--json"), says: bound },
  { route: "station lease", argv: bunTs("jstack/cli/jstack.ts", "station", "lease", "S1", "--holder", "smoke", "--json"), says: bound },
  { route: "jstack launch", argv: [path.join(native, "jstack"), "launch", "cook"], says: bound },
  { route: "open-cook.ts", argv: bunTs("jstack/executive-chef/open-cook.ts", "S1", "--card", "PIL-1", "--brief", "kitchen.config", "--check", "kitchen.config", "--area", "Work", "--title", "A cook"), says: bound },
  { route: "commit apply", argv: bunTs("jstack/cli/jstack.ts", "commit", "apply", "--json"), says: bound },
  // The checkout's own launcher, not the installed one: refused before any grant is signed or the Keychain is read.
  { route: "init --image (checkout launcher)", argv: [path.join(native, "jstack"), "init", "--image", `sha256:${"a".repeat(64)}`, "--cook-agent", "approved-cook", "--model", "openai-codex/gpt-6.2-sol", "--owner", "nobody"] },
  { route: "init --remove (checkout launcher)", argv: [path.join(native, "jstack"), "init", "--remove"] },
  { route: "__project-allocation (absent until level 5)", argv: [path.join(native, "jstack"), "__project-allocation", code] },
  { route: "__project-launch-cook (absent until level 5)", argv: [path.join(native, "jstack"), "__project-launch-cook", code] },
];
for (const { route: name, argv, input, says } of table) {
  const before = snapshot();
  const out = spawnSync(argv[0]!, argv.slice(1), { cwd: code, env, encoding: "utf8", timeout: 120_000, input: input ?? "" });
  const text = `${out.stdout}${out.stderr}`;
  const changed = changes(before, snapshot());
  note(`legacy ${name}: fails before any effect${says ? ", naming the binding" : ""}`, out.status !== 0 && changed.length === 0 && (!says || says.test(text)),
    `exit ${out.status}${changed.length ? `, changed ${changed.join(", ")}` : ""}\n${text.slice(0, 500)}`);
}
// The Git gate is not a route: run with nothing staged, it may write only its own logs.
const hookBefore = snapshot();
const hook = spawnSync("/bin/bash", [path.join(code, "jstack/git-hooks/pre-commit")], { cwd: code, env, encoding: "utf8", timeout: 120_000 });
const hookChanged = changes(hookBefore, snapshot());
note("the Git gate with nothing staged changes nothing but its own logs", hookChanged.length === 0, `exit ${hook.status}${hookChanged.length ? `, changed ${hookChanged.join(", ")}` : ""}\n${hook.stdout}${hook.stderr}`.slice(0, 600));

const end = route("kitchen_status", {});
note("kitchen_status still reports off with no cooks", end.json.result?.switch?.state === "off" && Object.values(end.json.result?.cooks ?? { x: 1 }).every((n) => n === 0), end.raw);
note("no cook started and the code checkout is untouched", !fs.existsSync(path.join(code, ".stations")) && git(code, "rev-parse", "HEAD") === git(repo, "rev-parse", "HEAD"), git(code, "status", "--porcelain"));

finish();

function finish(): never {
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${S}`);
  process.exit(failed.length ? 1 : 0);
}
