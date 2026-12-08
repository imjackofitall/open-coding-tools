// Level 2's core path on real processes (specifications/jstack/api-contract.md, R-JSTK-38, its first sentence): in a
// throwaway clone bound to a fixture kitchen, Chiperus's host takes one imported single-slice Ready card with a
// command check and opens one native Chipolata cook through jstack's launcher. The launcher records the baseline run
// of the check before go, the cook makes one lease-checked edit, and its hand-in seals once. It stages the kitchen as
// level1-scenario.ts does: the Go broker built as its test executable (fixture-jstack, which signs as the fixture chef
// with a seed it is handed, never the Keychain) under a throwaway HOME, the debug Chipolata with its test keychain.
// Two outside boundaries are stood in for: Nodeterm's pane opener, by a shim that runs the command in a pty, and the
// model, by a scripted Codex app-server that makes the cook's two tool calls.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, `cargo build --offline` in chipolata/native.
// Run: bun jstack/harness/level2-scenario.ts
import { spawn, spawnSync } from "node:child_process";
import { randomUUID, createPrivateKey, sign } from "node:crypto";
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
const show = (r: ReturnType<typeof spawnSync>) => `exit ${r.status}\n${String(r.stdout)}${String(r.stderr)}`;
const json = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// --- Stage: one temp dir holding the home, its installed broker, Chipolata, the test keychain and the kitchen.
const S = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "level2-scenario-")));
const home = path.join(S, "home");
const inst = path.join(home, "Library/Application Support/jstack");
const bin = path.join(inst, "bin");
const launcher = path.join(bin, "fixture-jstack");
const keychain = path.join(S, "keychain");
const debugChipolata = path.join(repo, "chipolata/native/target/debug/chipolata");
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
// The installed name Chipolata and the pane run. The broker's own verbs go to the fixture build, whose TestMain
// locates the login installation from its own path; any other argument would run the Go test suite.
fs.writeFileSync(path.join(bin, "jstack"), `#!/bin/sh
case "$1" in __project-chef|__project-read|__project-publish|__project-destination|__launch-cook|__watch) exec "\${0%/*}/fixture-jstack" "$@" ;; esac
echo "level2-scenario: refused $1" >&2
exit 2
`, { mode: 0o700 });

// --- The cook's Chipolata, installed as jstack finds it, with a scripted Codex app-server as its model.
const cookHome = path.join(home, ".chipolata");
for (const dir of [cookHome, path.join(cookHome, "bin"), path.join(cookHome, "libexec"), path.join(home, ".chipolata-codex")]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.copyFileSync(debugChipolata, path.join(cookHome, "bin/chipolata"));
fs.chmodSync(path.join(cookHome, "bin/chipolata"), 0o700);
fs.copyFileSync(process.execPath, path.join(cookHome, "libexec/bun"));
fs.chmodSync(path.join(cookHome, "libexec/bun"), 0o700);
fs.writeFileSync(path.join(cookHome, "libexec/codex-code-mode-host"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
fs.writeFileSync(path.join(home, ".chipolata-codex/auth.json"), "{}\n", { mode: 0o600 });
const modelLog = path.join(S, "model.log");
const edited = "docs/level2/greeting.md";
fs.writeFileSync(path.join(cookHome, "libexec/model.json"), JSON.stringify({
  log: modelLog,
  steps: [{ tool: "create_file", arguments: { path: edited, text: "hello from the level 2 cook\n" } }, { tool: "run_check", arguments: {} }],
  text: "Created the greeting and the check passes.",
}));
// The scripted model: a Codex app-server on stdio that answers the handshake, then plays its steps as tool calls, one
// after each result, and completes the turn.
fs.writeFileSync(path.join(cookHome, "libexec/codex"), `#!${path.join(cookHome, "libexec/bun")}
const fs = require("node:fs");
if (process.argv[2] === "--version") { console.log("codex-cli 0.172.0"); process.exit(0); }
const plan = JSON.parse(fs.readFileSync(__dirname + "/model.json", "utf8"));
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const log = (m) => fs.appendFileSync(plan.log, JSON.stringify(m) + "\\n");
const turn = (status) => ({ id: "turn-1", status, items: [], itemsView: "notLoaded", rootTurnId: null, error: null, startedAt: null, completedAt: null, durationMs: null });
const tokens = (n) => ({ totalTokens: 12 * n, inputTokens: 10 * n, outputTokens: 2 * n, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 });
// Each response's usage, then the thread's running total, as Codex reports a priced turn.
let responses = 0;
const respond = (id) => {
  responses++;
  out({ method: "rawResponse/completed", params: { threadId: "thread-1", turnId: "turn-1", responseId: id, usage: tokens(1), usageMetadata: null } });
  out({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", turnId: "turn-1", tokenUsage: { total: tokens(responses), last: tokens(1), modelContextWindow: 32768 } } });
};
const step = (i) => {
  if (i < plan.steps.length) {
    respond("response-" + i);
    out({ id: "step-" + i, method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", callId: "step-" + i, namespace: null, tool: plan.steps[i].tool, arguments: plan.steps[i].arguments } });
    return;
  }
  out({ method: "item/agentMessage/delta", params: { threadId: "thread-1", turnId: "turn-1", itemId: "message-1", delta: plan.text } });
  respond("response-end");
  out({ method: "turn/completed", params: { threadId: "thread-1", turn: turn("completed") } });
};
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at; (at = buffer.indexOf("\\n")) >= 0; ) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    const m = JSON.parse(line);
    log(m);
    const reply = (result) => out({ id: m.id, result });
    switch (m.method) {
      case "initialize": reply({ userAgent: "fixture", codexHome: "fixture", platformFamily: "unix", platformOs: "macos" }); break;
      case "initialized": break;
      case "account/read": reply({ requiresOpenaiAuth: true, userId: null, workspaceRouting: null, account: { type: "chatgpt", email: null, planType: "plus", workspaceName: null } }); break;
      case "account/rateLimits/read": reply({ ordinaryUsageAllowed: true, rateLimits: { limitId: "codex", rateLimitReachedType: null }, rateLimitsByLimitId: null, accountId: null, rateLimitResetCredits: null, rateLimitUpsell: null }); break;
      case "model/list": reply({ data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", hidden: false, displayName: "GPT", description: "", supportedReasoningEfforts: [], defaultReasoningEffort: "medium", isDefault: true }], nextCursor: null }); break;
      case "config/read": reply({ config: { mcp_servers: {} }, origins: {}, layers: null }); break;
      case "thread/start": reply({ thread: { id: "thread-1", ephemeral: true, environments: [] }, cwd: process.cwd(), approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false }, modelProvider: "openai", model: "gpt-6.2-sol", runtimeWorkspaceRoots: [], instructionSources: [], serviceTier: null, reasoningEffort: null }); break;
      case "turn/start": reply({ turn: turn("inProgress") }); step(0); break;
      case "turn/interrupt": reply({}); out({ method: "turn/completed", params: { threadId: "thread-1", turn: turn("interrupted") } }); break;
      case "thread/unsubscribe": reply({}); break;
      default:
        if (typeof m.id === "string" && m.id.startsWith("step-") && !m.method) step(Number(m.id.slice(5)) + 1);
        else if (m.id !== undefined && m.method) reply({});
    }
  }
});
`, { mode: 0o700 });

// --- Nodeterm's pane opener, as jstack calls it: the command runs in a pseudo-terminal of its own, in the background.
const shimDir = path.join(home, "Library/Application Support/node-terminal/canvas-control");
fs.mkdirSync(shimDir, { recursive: true, mode: 0o700 });
const panes = path.join(S, "panes");
fs.mkdirSync(panes);
fs.writeFileSync(path.join(shimDir, "nodeterm.sh"), `#!/bin/sh
[ "$1" = open-terminal ] || { echo "level2-scenario shim: $1 is not open-terminal" >&2; exit 2; }
shift
cmd= cwd= id=
for a in "$@"; do case "$a" in --cmd=*) cmd=\${a#--cmd=} ;; --cwd=*) cwd=\${a#--cwd=} ;; --request-id=*) id=\${a#--request-id=} ;; esac; done
log="${panes}/$id.log"
printf '%s\\n' "$cmd" > "${panes}/$id.cmd"
cd "$cwd" || exit 2
TERM=xterm-256color NODETERM_NODE_ID="pane-$id" nohup /usr/bin/expect -c "set timeout -1; log_file -noappend {$log}; spawn -noecho /bin/sh -c {$cmd}; stty rows 40 columns 120 < \\$spawn_out(slave,name); expect eof; catch wait r; exit [lindex \\$r 3]" >/dev/null 2>&1 &
echo "{\\"id\\":\\"pane-$id\\"}"
`, { mode: 0o700 });

// --- Kitchen: a clone of this repo as the code checkout with its card check list, and a plans checkout holding one
// card in Ready, both under the fixture chef's key.
const issuer = newSeed();
const code = path.join(S, "code"), plans = path.join(S, "plans");
const CONFIG = '[paths.shared]\ntrail = ".plans/trail"\n\n[team]\ncook_limit = 2\npark_minutes = 10\ncook_model = "gpt-6.2-sol"\n';
git(S, "clone", "-q", "--no-local", repo, code);
git(code, "checkout", "-qB", "main");
for (const dir of [code]) {
  git(dir, "config", "user.name", "Chef fixture");
  git(dir, "config", "user.email", "chef@example.test");
  git(dir, "config", "commit.gpgSign", "false");
}
writeOwnerPublic(code, publicOf(issuer)!);
fs.writeFileSync(path.join(code, "kitchen.config"), CONFIG);
fs.writeFileSync(path.join(code, "jstack-card-checks.json"), JSON.stringify({ checks: [{ id: "greeting", run: ["/usr/bin/grep", "-q", "hello", edited], inputs: ["docs/level2"] }] }, null, 2) + "\n");
fs.mkdirSync(path.join(code, "docs/level2"), { recursive: true });
fs.writeFileSync(path.join(code, "docs/level2/spec.md"), "# Greeting\n\n```requirements\n  - { id: R-L2-1, when: \"a cook greets\", then: \"the greeting says hello\" }\n```\n");
git(code, "add", "jstack-card-checks.json", "docs/level2/spec.md");
git(code, "commit", "-qm", "the card check list and the greeting spec");
const checkRevision = git(code, "rev-parse", "HEAD");

fs.mkdirSync(plans);
git(plans, "init", "-qb", "main", "--template=");
git(plans, "config", "user.name", "Chef fixture");
git(plans, "config", "user.email", "chef@example.test");
git(plans, "config", "commit.gpgSign", "false");
writeOwnerPublic(plans, publicOf(issuer)!);
const area = path.join(plans, ".plans/pilot/work");
fs.mkdirSync(path.join(area, "cards"), { recursive: true });
fs.writeFileSync(path.join(area, "README.md"), "---\ntitle: Work\nprefix: PIL\nstatus: active\n---\n");
// A card as today's board keeps one: one slice, its owned path, and one command check naming the check list's entry.
const CARD = `---
id: PIL-1
title: Greet from the level 2 cook
area: work
status: ready
owner: Ben
agent: null
estimate: null
priority: P1
created: "2026-12-08T00:00:00Z"
updated: "2026-12-08T00:00:00Z"
archived: null
owns:
  - docs/level2/greeting.md
acceptance:
  - id: a1
    text: The greeting says hello
    how: command
    command: grep -q hello docs/level2/greeting.md
    check: greeting
    claim: null
    verified: null
suggestions: []
log:
  - at: "2026-12-08T00:00:00Z"
    by: Ben
    text: created
---

Write docs/level2/greeting.md, saying hello.
`;
fs.writeFileSync(path.join(area, "cards/PIL-1.md"), CARD);
git(plans, "add", ".plans");
git(plans, "commit", "-qm", "the pilot namespace");

const chefCmd = (verb: string, ...args: string[]) => spawnSync(launcher, [verb, ...args], { input: issuer, env: gitEnv, encoding: "utf8", timeout: 60_000 });
const must = (step: string, r: ReturnType<typeof spawnSync>) => {
  note(step, r.status === 0, r.status === 0 ? "" : show(r));
  if (r.status !== 0) finish();
  return r;
};
must("fixture-register the code checkout", chefCmd("__fixture-register", code));
must("destinations set + binding sign + cutover fence/live (fixture-bind)", chefCmd("__fixture-bind", code, plans, "pilot"));
must("the checkout grant: the greeting's folder, open, at the check list's commit (binding scope)", chefCmd("__fixture-binding-scope", code, checkRevision, "docs/level2"));
must("the outcome approval for the greeting spec (approve spec)", chefCmd("__fixture-approve", code, "docs/level2/spec.md"));
const kitchenId = json(path.join(code, ".git/jstack/binding.json")).binding.kitchen;

// --- Chiperus's grant, as level 1 gives it.
const chiperusEnv = { HOME: home, PATH: "/usr/bin:/bin", CHIPOLATA_TEST_KEYCHAIN: keychain, TERM: "xterm-256color", TERM_PROGRAM: "ghostty" };
const validate = () => spawnSync(debugChipolata, ["--executive-chef", "--validate-config"], { cwd: code, env: chiperusEnv, encoding: "utf8", timeout: 60_000 });
let r = validate();
const named = /--public-key ([0-9a-f]{64})/.exec(String(r.stderr))?.[1];
if (!named) {
  note("Chiperus names its key", false, show(r));
  finish();
}
must("grant Chiperus's named key", chefCmd("__fixture-actor-grant", code, named!));
must("plans adopt the plans tip", chefCmd("__fixture-plans-adopt", code, git(plans, "rev-parse", "HEAD")));
r = validate();
note("--validate-config against the staged Go jstack", r.status === 0, show(r));

// Chiperus's key, from the test keychain, to read its routes as it signs them.
const seed = (() => {
  for (const f of fs.readdirSync(keychain)) {
    const data = fs.readFileSync(path.join(keychain, f), "utf8");
    const [account, secret] = [data.slice(0, data.indexOf("\n")), data.slice(data.indexOf("\n") + 1)];
    if (account.endsWith(` granted ${named}`)) return secret;
  }
  return "";
})();
const privateKey = (s: string) => createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(s, "hex")]), format: "der", type: "pkcs8" });
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as any)[k])}`).join(",")}}`;
  return JSON.stringify(value);
};
function route(name: string, request: Record<string, unknown>) {
  const operation = typeof request.operation === "string" ? request.operation : randomUUID();
  const envelope = { operation, destination: kitchenId, verb: name, request, time: Math.floor(Date.now() / 1000) };
  const signature = sign(null, Buffer.concat([Buffer.from("jstack-chiperus-request-v1\0"), Buffer.from(canonical(envelope))]), privateKey(seed)).toString("hex");
  const out = spawnSync(path.join(bin, "jstack"), ["__project-chef", name, code], { input: JSON.stringify({ envelope, signature }), env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C" }, cwd: "/", encoding: "utf8", timeout: 60_000 });
  let parsed: any = {};
  try { parsed = JSON.parse(out.stdout); } catch {}
  return { exit: out.status, json: parsed, raw: `exit ${out.status}\n${out.stdout}${out.stderr}` };
}

const board = route("read_board", { lanes: ["ready", "doing"] });
const pil1 = board.json.result?.cards?.find((c: any) => c.id === "PIL-1");
note("read_board shows the imported card with its words, one slice and its check, admissible", board.exit === 0 && pil1?.lane === "ready" && /saying hello/.test(pil1?.words ?? "") &&
  pil1?.slices?.length === 1 && pil1?.checks?.[0]?.id === "greeting" && pil1?.admissible === true, board.raw);

must("the chef switches the kitchen on (jstack kitchen on)", chefCmd("__fixture-kitchen", code, "on"));
const status = route("kitchen_status", {});
note("kitchen_status: level 2, the switch on and recorded", status.json.result?.level === 2 && status.json.result?.switch?.state === "on" && status.json.result?.switch?.recorded === true, status.raw);

// --- Chiperus runs: its host, not its model, opens a cook on the admissible Ready card.
const records = path.join(code, ".git/jstack");
const eventLog = path.join(records, "events/log.jsonl");
const pane = spawn("/usr/bin/expect", ["-c", `set timeout -1; spawn -noecho ${debugChipolata} --executive-chef; stty rows 40 columns 120 < $spawn_out(slave,name); expect eof`], { cwd: code, env: chiperusEnv, stdio: ["ignore", "pipe", "pipe"] });
let paneOut = "";
pane.stdout.on("data", (d) => (paneOut += d));
pane.stderr.on("data", (d) => (paneOut += d));
const deadline = Date.now() + 240_000;
const stopped = () => lines(eventLog).find((e) => e.kind === "launch" && e.outcome === "stopped");
let paneExited = false;
pane.on("exit", () => (paneExited = true));
while (Date.now() < deadline && !paneExited && !stopped()) await sleep(1000);
note("Chiperus kept its pane up while the cook ran", !paneExited, paneOut.slice(-800));
spawnSync("/usr/bin/pkill", ["-f", `${debugChipolata} --executive-chef`]);
const events = lines(eventLog);
const kinds = events.map((e) => `${e.kind} ${e.outcome}`);
note("the launch's events, in order: started, card changed, confirmed, hand-in sealed, stopped",
  ["launch started", "card changed", "launch confirmed", "hand-in sealed", "launch stopped"].every((k, i, all) => kinds.indexOf(k) >= 0 && (i === 0 || kinds.indexOf(k) > kinds.indexOf(all[i - 1]!))),
  `${kinds.join("\n")}\n--- pane\n${paneOut.slice(-1500)}\n--- cook panes\n${fs.readdirSync(panes).map((f) => `${f}:\n${fs.readFileSync(path.join(panes, f), "utf8").slice(-1500)}`).join("\n")}`);

const launches = fs.existsSync(path.join(records, "launches")) ? fs.readdirSync(path.join(records, "launches")).map((f) => json(path.join(records, "launches", f))) : [];
note("one launch, on PIL-1's slice, by Chiperus's host", launches.length === 1 && launches[0]?.card === "PIL-1" && launches[0]?.slice === "PIL-1", JSON.stringify(launches, null, 1).slice(0, 2000));
const launch = launches[0] ?? {};
const station = launch.station ?? "";
const stateAt = (s: string) => Date.parse(launch.history?.find((h: any) => h.state === s)?.at ?? "");

// The card's plans commit is the launch's commit point, one commit naming the launch's operation.
const taken = git(plans, "log", "--format=%H%x09%B%x1e", "-1", "--grep", `Plans-Operation: ${launch.operation ?? "none"}`);
const plansCard = git(plans, "show", "HEAD:.plans/pilot/work/cards/PIL-1.md");
note("the launch took the card: one plans commit moved PIL-1 to Doing for its holder", !!taken && /status: doing/.test(plansCard) && plansCard.includes(`agent: ${launch.holder}`), `${taken}\n${plansCard.slice(0, 600)}`);

// The baseline: the real check ran once at the base before go, and failed there since the greeting is not yet written.
const baseline = launch.baseline ?? {};
note("the launcher recorded the baseline check run, failed at the base, before go", baseline.outcome === "failed" && Date.parse(baseline.at) >= stateAt("confirmed") && !!baseline.run && fs.existsSync(path.join(records, baseline.run ?? "-", "result.json")), JSON.stringify(baseline));

// The station: a standalone repository with only the base's objects and the cook's commit, and no .plans/ tree.
const stationGit = fs.existsSync(path.join(station, ".git")) && fs.statSync(path.join(station, ".git")).isDirectory();
note("the station is a standalone repository, not a linked worktree", stationGit, station);
const head = stationGit ? git(station, "rev-parse", "HEAD") : "";
const firstCommitTime = stationGit ? Number(git(station, "log", "-1", "--format=%ct", `${launch.base}..HEAD`, "--reverse") || 0) * 1000 : 0;
note("the cook's first commit comes after the baseline record", firstCommitTime >= Math.floor(Date.parse(baseline.at) / 1000) * 1000, `${firstCommitTime} vs ${baseline.at}`);
const changed = stationGit ? git(station, "diff", "--name-only", launch.base, "HEAD").split("\n").filter(Boolean) : [];
note("the candidate changes only the card's owned path, one commit on the base", stationGit && git(station, "rev-list", "--count", `${launch.base}..HEAD`) === "1" && changed.join() === edited, changed.join("\n"));

// Lease checks are broker actions: each edit was preceded by a lease on the card channel, which beat the heartbeat.
const stationRecord = fs.existsSync(path.join(records, "stations/PIL-1.json")) ? json(path.join(records, "stations/PIL-1.json")) : {};
note("the cook checked its lease over its card channel, and the host recorded the heartbeat", !!stationRecord.heartbeat && Date.parse(stationRecord.heartbeat) >= stateAt("confirmed"), JSON.stringify(stationRecord));

// The finalise decision, then one sealed hand-in at the station's HEAD.
const decision = fs.existsSync(path.join(records, `finalise/${launch.allocation}.json`)) ? json(path.join(records, `finalise/${launch.allocation}.json`)) : {};
note("the finalise decision is yes, bound to the base, the check revision and a snapshot digest", decision.answer === "yes" && decision.base === launch.base && decision.check_revision === checkRevision && /^[0-9a-f]{64}$/.test(decision.snapshot ?? ""), JSON.stringify(decision));
const handIn = fs.existsSync(path.join(records, `review/${launch.allocation}/handin.json`)) ? json(path.join(records, `review/${launch.allocation}/handin.json`)) : {};
note("one hand-in sealed, of the station's HEAD", handIn.candidate === head && !!head && events.filter((e) => e.kind === "hand-in" && e.outcome === "sealed").length === 1, JSON.stringify(handIn));
note("the station ends sealed, its lease released, and the slot given back", stationRecord.state === "sealed" && !stationRecord.holder && launch.state === "stopped", `${JSON.stringify(stationRecord)}\n${launch.state}`);
const modelCalls = lines(modelLog).filter((m: any) => m.method === "turn/start").length;
note("the model was asked for one turn, by the cook", modelCalls === 1, String(modelCalls));

finish();

function finish(): never {
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${S}`);
  process.exit(failed.length ? 1 : 0);
}
