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
import { legacyRoutes } from "./level1-legacy-routes.ts";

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
// Chipolata as it is installed, in a prefix of its own: its Codex is the one in ../libexec, so the scenario's Codex is a
// scripted model server (below). The model is the only stand-in; Chipolata, jstack and their records are real.
const chip = path.join(S, "chip");
const chipolata = path.join(chip, "bin/chipolata");
fs.mkdirSync(path.join(chip, "bin"), { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(chip, "libexec"), { mode: 0o700 });
fs.chmodSync(chip, 0o700);
fs.copyFileSync(path.join(repo, "chipolata/native/target/debug/chipolata"), chipolata);
fs.chmodSync(chipolata, 0o700);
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
// The installed name Chipolata and the chef run: a copy of the fixture build, the same bytes, so the launcher is the
// account's own executable and jstack init finds it installed (a hard link is not a trusted installed file). Its
// TestMain answers only the broker's routes and the chef's init, hooks and plans verbs, refuses any other, and never
// reads the Keychain.
fs.copyFileSync(launcher, path.join(bin, "jstack"));
fs.chmodSync(path.join(bin, "jstack"), 0o700);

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
type Answer = { exit: number | null; signal: NodeJS.Signals | null; json: any; raw: string };
function route(name: string, request: Record<string, unknown>, extra: Record<string, string> = {}): Answer {
  const operation = name === "trail_append" ? request.request : name === "lookup" ? request.operation : randomUUID();
  const envelope = { operation, destination: kitchenId, verb: name, request, time: Math.floor(Date.now() / 1000) };
  const signature = sign(null, Buffer.concat([DOMAIN, Buffer.from(canonical(envelope))]), privateKey(seed)).toString("hex");
  const out = spawnSync(path.join(bin, "jstack"), ["__project-chef", name, code], { input: JSON.stringify({ envelope, signature }), env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C", ...extra }, cwd: "/", encoding: "utf8", timeout: 60_000 });
  let json: any = {};
  try { json = JSON.parse(out.stdout); } catch {}
  return { exit: out.status, signal: out.signal, json, raw: `exit ${out.status} signal ${out.signal}\n${out.stdout}${out.stderr}` };
}
const commits = () => Number(git(plans, "rev-list", "--count", "HEAD"));
const row = (request: string, operation: string, result = "") =>
  ({ request, operation, phase: result ? "result" : "planned", card: "PIL-1", decision: "open one cook for PIL-1", why: "the smoke", evidence: "PIL-1's brief", result });

const status = route("kitchen_status", {});
// The level is the running jstack's own; level 1 holds on every later level too.
note("kitchen_status: level 1 or later, switch off and unrecorded, no cooks", status.exit === 0 && status.json.result?.level >= 1 && status.json.result?.switch?.state === "off" && status.json.result?.switch?.recorded === false && Object.values(status.json.result?.cooks ?? { x: 1 }).every((n) => n === 0), status.raw);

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

// A trail write's reply is lost because the broker is killed by SIGKILL at its own crash point: before the plans
// commit (chiperus-recorded), or after it and its writer tip, before the receipt (plans-tip). The same request ID
// finishes it, one commit, and answers the same bytes again.
for (const point of ["chiperus-recorded", "plans-tip"]) {
  const before = commits();
  const id = `smoke-lost-${point}`;
  const lost = route("trail_append", row(id, `op-${point}`), { JSTACK_CRASH_AT: point });
  const again = route("trail_append", row(id, `op-${point}`));
  const twice = route("trail_append", row(id, `op-${point}`));
  note(`reply lost at ${point}: the broker died by SIGKILL; the repeat answers done, one commit, and repeats byte for byte`, lost.signal === "SIGKILL" && again.json.status === "done" && commits() === before + 1 && twice.raw === again.raw, `lost: ${lost.raw}\nrepeat: ${again.raw}\ncommits ${before} -> ${commits()}`);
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

// --- What a stop leaves for Chiperus's restart, besides smoke-op1, planned with its request never sent (above):
// held-1, held-2 and held-3 are planned, and jstack accepted each and is still carrying it, so each stays open until
// its final event.
for (const op of ["held-1", "held-2", "held-3"])
  note(`planned row for ${op}, an operation jstack accepted`, route("trail_append", row(`r-${op}`, op)).json.status === "done");
const operations = path.join(code, ".git/jstack/operations");
const recordFile = (op: string) => path.join(operations, `${createHash("sha256").update(`${kitchenId}/chiperus/${op}`).digest("hex")}.json`);
// Level 1 has no route that answers accepted, so the fixture records each one, as jstack would.
for (const op of ["held-1", "held-2", "held-3"])
  fs.writeFileSync(recordFile(op), JSON.stringify({ id: `${kitchenId}/chiperus/${op}`, caller: "chiperus", destination: kitchenId, route: "trail_append",
    request: {}, digest: "0".repeat(64), receipt: { status: "accepted" } }));

// --- Chiperus on real processes, each one this script's own child. With no terminal it opens its session, sorts out
// what a stop left and reads the log, then exits 2 at the terminal check: a checkpoint, with no timer and no pkill.
// Every crash is Chiperus reaching a point CHIPOLATA_CRASH_AT names and sending itself SIGKILL there.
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
const lastSeq = () => route("read_events", { epoch: epoch(), after: 0, limit: 100 }).json.result?.next as number;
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
// What reached the broker, as the fixture broker records each chef call: this script's own calls and Chiperus's.
type Call = { route: string; operation: string; request: any; exit: number };
const calls = (): Call[] => fs.readFileSync(path.join(inst, "chef-calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const closesOf = (list: Call[], op: string) => list.filter((c) => c.route === "trail_append" && c.request?.operation === op && c.request?.phase === "result");

// --- The model: a scripted Codex app server, as Chipolata's own provider tests script it. On the chef's prompt it
// asks for a planned row for ans-2, then for operation ans-2 itself. Chiperus is killed by its own crash point after
// jstack answers ans-2 and before anything else, so before its result row. If the model ever hears back about ans-2,
// or hears anything it has no script for, Chiperus did not die at its point: the model says so on a pipe this script
// holds and ends its turn, so the script fails at once instead of waiting.
const report = path.join(chip, "libexec/report");
if (spawnSync("/usr/bin/mkfifo", ["-m", "600", report]).status !== 0) throw new Error(`mkfifo ${report}`);
const missed = Promise.withResolvers<string>();
fs.createReadStream(report, { encoding: "utf8" }).on("data", (d) => missed.resolve(String(d).trim()));
const toolCall = (id: string, args: object) => `${JSON.stringify({ id, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", callId: id, namespace: null, tool: "trail_append", arguments: args } })}\n`;
fs.writeFileSync(path.join(chip, "libexec/call-c1"), toolCall("c1", row("r-ans2", "ans-2")));
fs.writeFileSync(path.join(chip, "libexec/call-c2"), toolCall("c2", { ...row("ans-2", "about-PIL-1", "noted in the kitchen's trail"), card: "" }));
fs.writeFileSync(path.join(chip, "libexec/codex-code-mode-host"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
// A saved sign-in, so the pane connects to its model on start, as it does for a chef who signed in once.
fs.mkdirSync(path.join(home, ".chipolata-codex"), { mode: 0o700 });
fs.writeFileSync(path.join(home, ".chipolata-codex/auth.json"), "{}", { mode: 0o600 });
fs.writeFileSync(path.join(chip, "libexec/codex"), String.raw`#!/bin/sh
if [ "$1" = --version ]; then printf 'codex-cli 0.172.0\n'; exit; fi
bin=$(/usr/bin/dirname "$0")
reply() { printf '{"id":%s,"result":%s}\n' "$id" "$1"; }
notify() { printf '{"method":"%s","params":%s}\n' "$1" "$2"; }
tokens() { printf '{"totalTokens":%s,"inputTokens":%s,"outputTokens":%s,"cachedInputTokens":0,"cacheWriteInputTokens":0,"reasoningOutputTokens":0}' "$1" "$2" "$3"; }
raw() { notify rawResponse/completed "{\"threadId\":\"thread-1\",\"turnId\":\"turn-1\",\"responseId\":\"$1\",\"usage\":$2,\"usageMetadata\":null}"; }
turn() { printf '{"id":"turn-1","status":"%s","items":[],"itemsView":"notLoaded","rootTurnId":null,"error":null,"startedAt":null,"completedAt":null,"durationMs":null}' "$1"; }
while IFS= read -r line; do
    printf '%s\n' "$line" >> "$bin/wire.log"
    id=$(printf '%s' "$line" | /usr/bin/sed -n 's/^{"id":\([^,}]*\).*/\1/p')
    case "$line" in
        *'"method":"initialize"'*) reply '{"userAgent":"fixture","codexHome":"fixture","platformFamily":"unix","platformOs":"macos"}' ;;
        *'"method":"initialized"'*) : ;;
        *'"method":"account/read"'*) reply '{"requiresOpenaiAuth":true,"userId":null,"workspaceRouting":null,"account":{"type":"chatgpt","email":null,"planType":"plus","workspaceName":null}}' ;;
        *'"method":"account/rateLimits/read"'*) reply '{"ordinaryUsageAllowed":true,"rateLimits":{"limitId":"codex","rateLimitReachedType":null},"rateLimitsByLimitId":null,"accountId":null,"rateLimitResetCredits":null,"rateLimitUpsell":null}' ;;
        *'"method":"model/list"'*) reply '{"data":[{"id":"gpt-6.2-sol","model":"gpt-6.2-sol","hidden":false,"displayName":"GPT","description":"","supportedReasoningEfforts":[],"defaultReasoningEffort":"medium","isDefault":true}],"nextCursor":null}' ;;
        *'"method":"config/read"'*) reply '{"config":{"mcp_servers":{}},"origins":{},"layers":null}' ;;
        *'"method":"thread/start"'*) reply "{\"thread\":{\"id\":\"thread-1\",\"ephemeral\":true,\"environments\":[]},\"cwd\":\"$PWD\",\"approvalPolicy\":\"never\",\"sandbox\":{\"type\":\"readOnly\",\"networkAccess\":false},\"modelProvider\":\"openai\",\"model\":\"gpt-6.2-sol\",\"runtimeWorkspaceRoots\":[],\"instructionSources\":[],\"serviceTier\":null,\"reasoningEffort\":null}" ;;
        *'"method":"turn/start"'*) reply "{\"turn\":$(turn inProgress)}"; raw response-1 "$(tokens 12 10 2)"; cat "$bin/call-c1" ;;
        *'"id":"c1"'*'"result":'*) cat "$bin/call-c2" ;;
        *'"id":"c2"'*'"result":'*) printf 'missed: jstack answered ans-2 and Chiperus lived to send its reply to the model\n' > "$bin/report"
            notify turn/completed "{\"threadId\":\"thread-1\",\"turn\":$(turn completed)}" ;;
        *) printf 'unexpected: %s\n' "$line" | /usr/bin/cut -c1-200 > "$bin/report"; exit 1 ;;
    esac
done
`, { mode: 0o700 });

// The pane: a terminal from expect, this script's own child. It prints the Chipolata process it started, types each
// line the script writes to it, and on Chipolata's exit prints how it ended. The pane draws its words between escape
// sequences, so the script reads them with the escapes taken out.
const expectScript = String.raw`log_user 1; set timeout -1
spawn -noecho ${chipolata} --executive-chef
stty rows 40 columns 120 < $spawn_out(slave,name)
puts stderr "CHILD [exp_pid]"
set chip $spawn_id
expect {
  -i $user_spawn_id -re {([^\n]*)\n} { send -i $chip -- "$expect_out(1,string)\r"; exp_continue }
  -i $chip eof { puts stderr "WAIT [wait -i $chip]"; exit 0 }
}`;
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b[()][0-9A-Za-z]/g, "").replace(/\r/g, "");
const pane = spawn("/usr/bin/expect", ["-c", expectScript], { cwd: code, env: { ...chiperusEnv, ...({ CHIPOLATA_CRASH_AT: "chef-answered:ans-2" } as Record<string, string>) }, stdio: ["pipe", "pipe", "pipe"] });
let paneOut = "", paneErr = "";
const ready = Promise.withResolvers<boolean>();
pane.stdout.on("data", (d: Buffer) => { paneOut += d; if (/Kitchen off/.test(strip(paneOut))) ready.resolve(true); });
pane.stderr.on("data", (d: Buffer) => (paneErr += d));
const paneExit = Promise.withResolvers<number | null>();
pane.on("exit", (c: number | null) => { ready.resolve(false); paneExit.resolve(c); });
const shown = () => strip(paneOut).replace(/[▀▄]+/g, " ").slice(-1200);
const up = await ready.promise;
note("Chiperus starts its pane in the bound kitchen, showing the kitchen off", up, `${paneErr}\n${shown()}`);
const second = chiperus();
note("a second instance is refused before any model (kitchen-busy)", second.status === 2 && /Refused \[kitchen-busy\]/.test(second.stderr), show(second));
// The start sorted out what an earlier stop left: the never-sent operation is closed once, and the accepted ones stay open.
note("the never-sent operation was closed once, as never sent", resultRows("smoke-op1").length === 1 && /never sent/.test(resultRows("smoke-op1")[0]?.result ?? ""), JSON.stringify(resultRows("smoke-op1")));
note("the accepted operations stay open", JSON.stringify(rowsAt("", true).map((x) => x.operation)) === '["held-1","held-2","held-3"]', JSON.stringify(rowsAt("", true)));

let mark = calls().length;
if (up) pane.stdin.write("Record the pilot's next step in the trail\n");
const outcome = await Promise.race([paneExit.promise.then((code) => ({ code, missed: "" })), missed.promise.then((why) => ({ code: null, missed: why }))]);
// A missed point is no crash: the script stops the pane it owns, by its PID, and fails the step without counting it.
if (outcome.missed) {
  const child = Number(/CHILD (\d+)/.exec(paneErr)?.[1]);
  if (child > 0) process.kill(child, "SIGTERM");
  await paneExit.promise;
}
const fromPane = calls().slice(mark);
note("Chiperus is killed by SIGKILL at its own crash point, after jstack answered its operation", !outcome.missed && outcome.code === 0 && /CHILDKILLED SIGKILL/.test(paneErr),
  `${outcome.missed ? `the model reported ${outcome.missed}: Chiperus never reached chef-answered:ans-2\n` : ""}${paneErr}\n${shown()}`);
note("before it died it sent the planned row and then the operation, each once, and jstack answered both",
  JSON.stringify(fromPane.filter((c) => c.route === "trail_append").map((c) => [c.operation, c.exit])) === '[["r-ans2",0],["ans-2",0]]', JSON.stringify(fromPane));
note("the operation has no result row yet", resultRows("ans-2").length === 0, JSON.stringify(resultRows("ans-2")));

mark = calls().length;
let r2 = chiperus();
let since = calls().slice(mark);
note("restarted, it finds the answered operation through read_trail and lookup", checkpoint(r2) && since.some((c) => c.route === "read_trail" && c.request?.unfinished === true) && since.some((c) => c.route === "lookup" && c.request?.operation === "ans-2"), `${show(r2)}\n${JSON.stringify(since.map((c) => [c.route, c.operation]))}`);
note("it records the operation's result once, with its outcome", resultRows("ans-2").length === 1 && /^answered/.test(resultRows("ans-2")[0]?.result ?? "") && closesOf(since, "ans-2").length === 1, JSON.stringify(resultRows("ans-2")));
note("it never sends the operation again", calls().filter((c) => c.route === "trail_append" && c.operation === "ans-2").length === 1, JSON.stringify(calls().filter((c) => c.operation === "ans-2")));
const settled = commits();
mark = calls().length;
r2 = chiperus();
since = calls().slice(mark);
note("a second restart sends no write", checkpoint(r2) && commits() === settled && since.every((c) => c.route !== "trail_append"), `${show(r2)}\n${JSON.stringify(since.map((c) => [c.route, c.operation]))}`);
note("the place is the end of the log", JSON.stringify(place()) === JSON.stringify({ epoch: epoch(), last: lastSeq() }), `${JSON.stringify(place())} vs ${epoch()} ${lastSeq()}`);

// --- Killed after handling a matching event and before saving its place, then started again: the event is read
// again from the saved place, and Chiperus itself sends the same close, which jstack answers as a repeat.
const appendEvents = (list: object[]) => spawnSync(launcher, ["__fixture-events", code], { input: JSON.stringify(list), env: gitEnv, encoding: "utf8" });
const finalEvent = (op: string, time: string) => ({ time, operation: `${kitchenId}/chiperus/${op}`, kind: "card", subject: "PIL-1", outcome: "carried out", record: "", step: 3, closes: "", final: true });
let savedBefore = place();
note("held-1's final event is appended", appendEvents([finalEvent("held-1", "2026-12-08T00:00:00Z")]).status === 0);
const eventSeq = lastSeq();
mark = calls().length;
let killed = chiperus({ CHIPOLATA_CRASH_AT: "chef-event-handled" });
const firstClose = closesOf(calls().slice(mark), "held-1");
note("Chiperus is killed by SIGKILL after handling held-1's event", killed.signal === "SIGKILL", show(killed));
note("it wrote held-1's result row once before it died", firstClose.length === 1 && firstClose[0]!.exit === 0 && commits() === settled + 1 && resultRows("held-1").length === 1 && resultRows("held-1")[0]?.result === "card: carried out", JSON.stringify(firstClose));
note("its saved place is still before the event", JSON.stringify(place()) === JSON.stringify(savedBefore), `${JSON.stringify(place())} vs ${JSON.stringify(savedBefore)}`);
const heldRecord = () => fs.readdirSync(operations).map((f) => fs.readFileSync(path.join(operations, f), "utf8")).find((t) => JSON.parse(t).id === `${kitchenId}/chiperus/${firstClose[0]?.operation}`);
const recordBefore = heldRecord();
mark = calls().length;
r2 = chiperus();
const againClose = closesOf(calls().slice(mark), "held-1");
note("restarted, it reads the event again and saves its place past it", checkpoint(r2) && JSON.stringify(place()) === JSON.stringify({ epoch: epoch(), last: eventSeq }), `${show(r2)}\n${JSON.stringify(place())}`);
note("Chiperus itself sent the same close again, with the same request ID and words",
  againClose.length === 1 && againClose[0]!.operation === firstClose[0]?.operation && JSON.stringify(againClose[0]!.request) === JSON.stringify(firstClose[0]?.request), JSON.stringify(againClose));
note("jstack answered it as a repeat: no second commit, the same record and one result row",
  againClose[0]?.exit === 0 && commits() === settled + 1 && !!recordBefore && heldRecord() === recordBefore && resultRows("held-1").length === 1, `commits ${commits()}`);

// --- Killed again after handling an event and before saving its place. The log's epoch is reset while Chiperus is
// down, with held-3's final event in the new epoch. Started again, it reads the new epoch from its start.
savedBefore = place();
note("held-2's final event is appended", appendEvents([finalEvent("held-2", "2026-12-08T00:01:00Z")]).status === 0);
killed = chiperus({ CHIPOLATA_CRASH_AT: "chef-event-handled" });
note("Chiperus is killed by SIGKILL after handling held-2's event", killed.signal === "SIGKILL" && resultRows("held-2").length === 1 && JSON.stringify(place()) === JSON.stringify(savedBefore), `${show(killed)}\n${JSON.stringify(place())}`);
const oldEpoch = epoch();
note("the log's epoch is reset while Chiperus is down", spawnSync(launcher, ["__fixture-events", code, "reset"], { input: "", env: gitEnv, encoding: "utf8" }).status === 0 && epoch() !== oldEpoch);
note("two events land in the new epoch, the second held-3's final event", appendEvents([
  { time: "2026-12-08T00:02:00Z", operation: `${kitchenId}/chef/after-reset`, kind: "card", subject: "PIL-1", outcome: "changed", record: "", step: 1, closes: "", final: true },
  finalEvent("held-3", "2026-12-08T00:03:00Z"),
]).status === 0);
mark = calls().length;
r2 = chiperus();
since = calls().slice(mark);
const reads = since.filter((c) => c.route === "read_events").map((c) => [c.request?.epoch, c.request?.after, c.exit]);
note("restarted, its read from the saved place is refused for the reset, and it reads the new epoch from its start",
  checkpoint(r2) && JSON.stringify(reads.slice(0, 2)) === JSON.stringify([[oldEpoch, savedBefore?.last, 3], [epoch(), 0, 0]]), `${show(r2)}\n${JSON.stringify(reads)}`);
note("it closes held-3 from the new epoch, once, and nothing else", closesOf(since, "held-3").length === 1 && since.filter((c) => c.route === "trail_append").length === 1 && resultRows("held-3").length === 1 && resultRows("held-2").length === 1, JSON.stringify(since.map((c) => [c.route, c.operation])));
note("its place is the new epoch's end", JSON.stringify(place()) === JSON.stringify({ epoch: epoch(), last: 2 }) && rowsAt("", true).length === 0, JSON.stringify(place()));

// --- Every legacy route of the route table, run against the bound kitchen from the clone.
legacyRoutes({ repo, S, code, plans, home, inst, remote, launcher, issuer, kitchenId, gitEnv, git, note });

const end = route("kitchen_status", {});
note("kitchen_status still reports off with no cooks", end.json.result?.switch?.state === "off" && Object.values(end.json.result?.cooks ?? { x: 1 }).every((n) => n === 0), end.raw);
note("no cook started and the code checkout is untouched", !fs.existsSync(path.join(code, ".stations")) && git(code, "rev-parse", "HEAD") === git(repo, "rev-parse", "HEAD"), git(code, "status", "--porcelain"));

finish();

function finish(): never {
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${S}`);
  process.exit(failed.length ? 1 : 0);
}
