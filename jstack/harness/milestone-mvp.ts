// Milestone MVP: one card to Done in a clone (UD-14), on real processes. In a throwaway clone bound to a fixture
// kitchen at jstack level 3 (level2-kitchen.ts), with one imported single-slice Ready card that has a command check:
// Chiperus's host, prompted only by jstack's events, opens a native Chipolata cook; the baseline run is recorded; the
// cook seals a hand-in; run_gates passes; a second cook reviews the candidate under a reviewer identity jstack issues;
// the exact reviewed commit lands locally; the check on main passes; and the card is verified to Done.
//
// --case names one refusal, driven by hand with Chiperus's signed routes, each proving the request is refused and
// nothing changes: unsigned-write, revoked-grant, outside-station, replay.
// Needs: Go 1.27.4, Bun 1.4.5, /usr/bin/expect, `cargo build --offline` in chipolata/native.
// Run: bun jstack/harness/milestone-mvp.ts [--case unsigned-write|revoked-grant|outside-station|replay]
import { spawn, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildBroker, debugChipolata, git, jsonLines, launchRecords, readJSON, stageKitchen, type Answer } from "./level2-kitchen.ts";
import { installChipolataCook, type ModelStep } from "./level2-model.ts";

const which = process.argv.includes("--case") ? process.argv[process.argv.indexOf("--case") + 1] : "";
const cases = ["unsigned-write", "revoked-grant", "outside-station", "replay"];
if (which && !cases.includes(which)) {
  console.error(`--case is one of ${cases.join(", ")}`);
  process.exit(2);
}

const results: { step: string; ok: boolean }[] = [];
const note = (step: string, ok: boolean, detail = "") => {
  results.push({ step, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${step}${!ok && detail ? `\n    ${detail.trim().replaceAll("\n", "\n    ")}` : ""}`);
};
const finish = () => {
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${k.S}`);
  process.exit(failed.length ? 1 : 0);
};

const edited = "docs/level2/greeting.md";
const outside = "docs/level2/elsewhere.md";
const writer: ModelStep[] = [
  ...(which === "outside-station" ? [{ tool: "create_file", arguments: { path: outside, text: "not the card's path\n" } }] : []),
  { tool: "create_file", arguments: { path: edited, text: "hello from the milestone cook\n" } },
  { tool: "run_check", arguments: {} },
];
const reviewer: ModelStep[] = [{ tool: "verdict", arguments: { verdict: "passed", findings: "The greeting says hello, as the outcome asks, and nothing else changed." } }];
let modelLog = "";
const k = stageKitchen({
  name: `milestone-mvp${which ? `-${which}` : ""}`, built: buildBroker(fs.mkdtempSync(path.join(os.tmpdir(), "milestone-broker-"))), level: 3,
  cards: [{ id: "PIL-1", owns: [edited], check: "greeting", body: "Write docs/level2/greeting.md, saying hello." }],
  checks: [{ id: "greeting", run: ["/usr/bin/grep", "-q", "hello", edited], inputs: ["docs/level2"] }], grant: ["docs/level2"],
  gates: { bundle: "jstack-checks", checks: [["greeting.sh"]], files: { "greeting.sh": `#!/bin/sh\nexec /usr/bin/grep -q hello ${edited}\n` } },
  installCook: (home) => installChipolataCook(home, (modelLog = path.join(home, "model.log")), { "PIL-1": [writer, reviewer] }),
});
k.must("kitchen on", k.chef("__fixture-kitchen", k.code, "on"));
const status = k.route("kitchen_status", {});
note("kitchen_status: level 3, the switch on", status.json.result?.level === 3 && status.json.result?.switch?.state === "on", status.raw);
if (!results.at(-1)!.ok) finish();

const seen = (kind: string, outcome?: string, from = 0) => k.events().find((e) => e.seq > from && e.kind === kind && (!outcome || e.outcome === outcome));
const finals = (kind: string) => k.events().filter((e) => e.kind === kind && e.final);
async function until<T>(what: string, check: () => T | undefined | false, ms = 240_000): Promise<T> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(500)) {
    const got = check();
    if (got) return got;
  }
  throw new Error(`timed out waiting for ${what}\n${k.events().map((e) => `${e.seq} ${e.kind} ${e.outcome} ${e.subject}`).join("\n")}\n--- cook panes\n${paneLogs()}`);
}
const paneLogs = () => fs.readdirSync(k.panes).filter((f) => f.endsWith(".log")).map((f) => `${f}:\n${fs.readFileSync(path.join(k.panes, f), "utf8").slice(-1500)}`).join("\n");
const main = () => git(k.code, "rev-parse", "refs/heads/main");
const cardText = () => git(k.plans, "show", "HEAD:.plans/pilot/work/cards/PIL-1.md");
const recordsUnder = (top: string) => (fs.existsSync(path.join(k.records, top)) ? fs.readdirSync(path.join(k.records, top)).filter((f) => f.endsWith(".json")) : []);
const read = (record: string) => readJSON(path.join(k.records, record.endsWith(".json") ? record : `${record}.json`));
const reflog = () => git(k.code, "reflog", "show", "--format=%H %gs", "refs/heads/main").split("\n").filter(Boolean);
const filesUnder = (dir: string) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile());
// Ed25519 keys as raw hex, wrapped in the fixed DER prefixes Node needs: SPKI for a public key, PKCS #8 for a seed.
const publicKey = (hex: string) => createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(hex, "hex")]), format: "der", type: "spki" });
const publicOf = (seed: string) =>
  createPublicKey(createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" }))
    .export({ format: "der", type: "spki" }).subarray(12).toString("hex");
// A reviewer's decision is signed over jstack's domain tag and the decision text (reviewDecisionTag in cook_review.go).
const signedBy = (decision: string, signature: string, key: string) =>
  /^[0-9a-f]{128}$/.test(signature) && verify(null, Buffer.concat([Buffer.from("jstack-review-decision-v3\0"), Buffer.from(decision)]), publicKey(key), Buffer.from(signature, "hex"));

if (!which) {
  // Chiperus runs: its host, not its model, makes every request from here, each prompted by jstack's events.
  const pane = spawn("/usr/bin/expect", ["-c", `set timeout -1; spawn -noecho ${debugChipolata} --executive-chef; stty rows 40 columns 120 < $spawn_out(slave,name); expect eof`], { cwd: k.code, env: k.chiperusEnv, stdio: ["ignore", "pipe", "pipe"] });
  let paneOut = "";
  pane.stdout.on("data", (d: Buffer) => (paneOut += d));
  pane.stderr.on("data", (d: Buffer) => (paneOut += d));
  let paneExited = false;
  pane.on("exit", () => (paneExited = true));
  let reached = true;
  try {
    await until("the card in Done", () => paneExited || /status: done/.test(cardText()), 420_000);
  } catch (e) {
    reached = false;
    note("the card reached Done", false, `${(e as Error).message}\n--- Chiperus\n${paneOut.slice(-2000)}`);
  }
  note("Chiperus kept its pane up throughout", !paneExited, paneOut.slice(-800));
  for (const pid of spawnSync("/usr/bin/pgrep", ["-P", String(pane.pid)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)) process.kill(Number(pid), "SIGTERM");
  if (!reached) finish();

  const kinds = k.events().map((e) => `${e.kind} ${e.outcome}`);
  const order = ["launch started", "launch confirmed", "hand-in sealed", "gates passed", "verdict passed", "landing landed", "main-check pending", "check passed"];
  note("the events, in order: launch, hand-in, gates, review, landing, check on main, card check",
    order.every((x, i) => kinds.indexOf(x) >= 0 && (i === 0 || kinds.indexOf(x) > kinds.indexOf(order[i - 1]!))), kinds.join("\n"));

  const launches = launchRecords(k.records);
  const cook = launches.find((l) => l.role !== "review") ?? {};
  const review = launches.find((l) => l.role === "review") ?? {};
  note("two launches: PIL-1's writing cook, then one reviewing cook", launches.length === 2 && cook.card === "PIL-1" && review.card === "PIL-1", JSON.stringify(launches, null, 1).slice(0, 2500));
  const turns = jsonLines(modelLog).filter((m) => m.method === "turn/start");
  note("the writing cook's baseline run was recorded, failed at the base, before go: before the cook's first model turn",
    cook.baseline?.outcome === "failed" && fs.existsSync(path.join(k.records, cook.baseline?.run ?? "-", "result.json")) && Date.parse(cook.baseline?.at) < Date.parse(turns[0]?.at),
    JSON.stringify({ baseline: cook.baseline, turn: turns[0]?.at }));

  const handIn = read(`review/${cook.allocation}/handin.json`);
  const candidate: string = handIn.candidate ?? "";
  note("the cook sealed one hand-in", /^[0-9a-f]{40}$/.test(candidate) && finals("hand-in").length === 1 && finals("hand-in")[0]!.outcome === "sealed", JSON.stringify(handIn));

  const gates = recordsUnder("gates").map((f) => read(`gates/${f}`));
  const gate = gates[0] ?? {};
  note("run_gates passed once, its receipt keyed to the kitchen, candidate, base, check revision, policy and runner",
    gates.length === 1 && gate.outcome === "passed" && gate.candidate === candidate && gate.base === handIn.base && gate.check_revision === k.checkRevision &&
      gate.kitchen === k.kitchenId && /^[0-9a-f]{64}$/.test(gate.policy_digest ?? "") && /^[0-9a-f]{64}$/.test(gate.runner_digest ?? "") && fs.existsSync(path.join(k.records, gate.run ?? "-", "result.json")),
    JSON.stringify(gates));

  const reviews = recordsUnder("reviews").map((f) => read(`reviews/${f}`));
  const verdict = reviews[0] ?? {};
  note("a second cook reviewed the candidate under the reviewer identity jstack issued it, outside the candidate's lineage, its decision signed by that identity",
    reviews.length === 1 && verdict.verdict === "passed" && verdict.candidate === candidate && verdict.receipt === gate.receipt && verdict.allocation === review.allocation &&
      review.allocation !== cook.allocation && /^[0-9a-f]{64}$/.test(review.review?.public_key ?? "") && verdict.public_key === review.review?.public_key &&
      signedBy(verdict.decision ?? "", verdict.signature ?? "", review.review.public_key) &&
      !(review.review?.lineage ?? [cook.allocation]).includes(review.allocation) && (review.review?.lineage ?? []).includes(cook.allocation),
    `${JSON.stringify(reviews)}\n${JSON.stringify(review.review)}`);
  // Any 64-hex string that is the reviewer's private seed derives its public key: none in the records, the model log or the panes does.
  const texts = [...filesUnder(k.records), modelLog, ...filesUnder(k.panes)].map((f) => fs.readFileSync(f, "latin1")).concat(paneOut);
  const seeds = new Set(texts.flatMap((t) => t.match(/[0-9a-fA-F]{64}/g) ?? []).map((h) => h.toLowerCase()));
  note("the reviewer's private key is on no record, model log or pane", /^[0-9a-f]{64}$/.test(review.review?.public_key ?? "") && seeds.size > 0 && ![...seeds].some((s) => publicOf(s) === review.review.public_key),
    `${seeds.size} 64-hex strings checked`);

  const landings = recordsUnder("landings").map((f) => read(`landings/${f}`));
  const landing = landings[0] ?? {};
  note("the exact reviewed commit landed on local main, once, with a reflog entry naming the operation",
    landings.length === 1 && main() === candidate && landing.after === candidate && landing.before === handIn.base && landing.review === verdict.review && landing.receipt === gate.receipt &&
      reflog().filter((l) => l.includes(landing.operation ?? "none")).length === 1,
    `${JSON.stringify(landings)}\nmain ${main()}\n${reflog().join("\n")}`);
  note("the main checkout's files hold the landed greeting", fs.readFileSync(path.join(k.code, edited), "utf8").includes("hello") && git(k.code, "status", "--porcelain", "--", edited) === "", git(k.code, "status", "--porcelain"));

  const mainCheck = read(`main-checks/${landing.landing}`);
  note("the check on main passed at the landed commit", mainCheck.state === "green" && mainCheck.commit === candidate && finals("main-check").some((e) => e.outcome === "green"), JSON.stringify(mainCheck));

  const verifications = recordsUnder("verifications").map((f) => read(`verifications/${f}`));
  const verified = verifications.find((v) => v.passed) ?? {};
  note("the card's command check was verified at the commit that holds its slice", verified.card === "PIL-1" && verified.commit === candidate && verified.results?.[0]?.check === "greeting" && verified.results?.[0]?.outcome === "passed", JSON.stringify(verifications));
  const done = git(k.plans, "log", "-1", "--format=%(trailers:key=Plans-Operation,valueonly)", "-S", "status: done", "--", ".plans/pilot/work/cards/PIL-1.md").trim();
  const edits = recordsUnder("operations").map((f) => read(`operations/${f}`)).filter((o) => o.route === "card_edit");
  note("the card is Done, moved by Chiperus with card_edit", /status: done/.test(cardText()) && done !== "" && edits.some((o) => o.id === done), `${done}\n${JSON.stringify(edits.map((o) => o.id))}\n${cardText().slice(0, 900)}`);
  finish();
}

// The cases drive the same path by hand, signed as Chiperus signs.
const board = () => k.route("read_board", { lanes: ["ready", "doing"] }).json.result?.cards?.find((c: { id: string }) => c.id === "PIL-1");
// A repeat sends the request it first sent: the card version read for an operation's first send.
const versions = new Map<string, string>();
const open = (operation: string) => {
  if (!versions.has(operation)) versions.set(operation, board()?.version ?? "");
  return k.route("open_cook", { operation, card: "PIL-1", version: versions.get(operation), slice: "PIL-1", title: "Card PIL-1",
    brief: "# PIL-1 Card PIL-1\n\nWrite docs/level2/greeting.md, saying hello.", check: "greeting", holder: "cook-pil-1" });
};
const accepted = (a: Answer) => a.exit === 0 && a.json.status === "accepted";
const op = () => randomUUID();
async function sealed(launchOp = op()): Promise<{ candidate: string; allocation: string; opened: Answer }> {
  const opened = open(launchOp);
  if (!accepted(opened)) throw new Error(`open_cook: ${opened.raw}`);
  const handIn = await until("a sealed hand-in", () => seen("hand-in", "sealed"));
  await until("the writing cook stopped", () => seen("launch", "stopped"));
  return { candidate: handIn.subject, allocation: opened.json.result?.receipt?.allocation ?? opened.json.receipt?.allocation ?? "", opened };
}
async function reviewed(candidate: string): Promise<void> {
  const gated = k.route("run_gates", { operation: op(), candidate });
  if (!accepted(gated)) throw new Error(`run_gates: ${gated.raw}`);
  const gate = await until("the gates", () => finals("gates")[0]);
  if (gate.outcome !== "passed") throw new Error(`gates ${gate.outcome}: ${JSON.stringify(read(gate.record))}`);
  const asked = k.route("request_review", { operation: op(), candidate, card: "PIL-1" });
  if (!accepted(asked)) throw new Error(`request_review: ${asked.raw}`);
  const v = await until("the verdict", () => finals("verdict")[0]);
  if (v.outcome !== "passed") throw new Error(`verdict ${v.outcome}: ${JSON.stringify(read(v.record))}`);
}
/** What a refused write must leave as it was. */
const snapshot = () => JSON.stringify({ main: main(), plans: git(k.plans, "rev-parse", "HEAD"), landings: recordsUnder("landings"), gates: recordsUnder("gates"), reviews: recordsUnder("reviews"), events: k.events().length, card: cardText() });
/** A refusal is exit 3 with a refused answer, never a crash or a timeout. */
const refused = (a: Answer) => a.exit === 3 && a.json.status === "refused";

try {
  if (which === "unsigned-write" || which === "revoked-grant") {
    const { candidate } = await sealed();
    await reviewed(candidate);
    const before = snapshot();
    if (which === "unsigned-write") {
      const stranger = generateKeyPairSync("ed25519").privateKey;
      const signedByStranger = k.route("land", { operation: op(), candidate }, { by: stranger });
      note("a land signed by a key with no grant is refused", refused(signedByStranger), signedByStranger.raw);
      const bareOp = op();
      const bare = spawnSync(path.join(k.bin, "jstack"), ["__project-chef", "land", k.code], { input: JSON.stringify({ envelope: { operation: bareOp, destination: k.kitchenId, verb: "land", request: { operation: bareOp, candidate }, time: Math.floor(Date.now() / 1000) } }), env: { HOME: k.home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
      const code = (() => { try { return JSON.parse(bare.stdout).code; } catch { return ""; } })();
      note("a land with no signature is refused as unsigned", bare.status === 3 && code === "unsigned", `${bare.status}\n${bare.stdout}${bare.stderr}`);
    } else {
      k.must("revoke Chiperus's grant", k.chef("__fixture-actor-revoke", k.code));
      const after = k.route("land", { operation: op(), candidate });
      note("a land after the grant is revoked is refused", refused(after), after.raw);
    }
    note("nothing changed: main, the plans, the records and the event log", snapshot() === before, `${before}\n${snapshot()}`);
  } else if (which === "outside-station") {
    const { allocation } = await sealed();
    const launch = launchRecords(k.records).find((l) => l.allocation === allocation) ?? {};
    const station: string = launch.station ?? "";
    const head = git(station, "rev-parse", "HEAD");
    note("the cook's write outside its owned paths was refused and reached neither the station nor a commit",
      !fs.existsSync(path.join(station, outside)) && jsonLines(modelLog).find((m) => m.id === "step-0")?.result?.success === false &&
        !git(station, "diff", "--name-only", launch.base, "HEAD").split("\n").includes(outside),
      `${JSON.stringify(jsonLines(modelLog).find((m) => m.id === "step-0"))}\n${git(station, "diff", "--name-only", launch.base, "HEAD")}`);
    // The station gate behind it: the station's own pre-commit hook refuses any commit there staging a path the slice does not own.
    const probe = "docs/level2/gate-probe.md";
    fs.writeFileSync(path.join(station, probe), "outside\n");
    git(station, "add", "--", probe);
    const commit = spawnSync("/usr/bin/git", ["-C", station, "-c", "user.name=cook", "-c", "user.email=cook@example.test", "commit", "-qm", "outside"], { encoding: "utf8" });
    note("the station gate refuses a commit staging a path outside the owned paths", commit.status !== 0 && /station gate/.test(commit.stderr), `${commit.status}\n${commit.stderr}`);
    git(station, "rm", "-q", "--cached", "--", probe);
    fs.rmSync(path.join(station, probe));
    note("nothing changed: the station's head and the sealed candidate", git(station, "rev-parse", "HEAD") === head && git(station, "status", "--porcelain") === "", git(station, "status", "--porcelain"));
  } else if (which === "replay") {
    const launchOp = op();
    const { candidate, opened } = await sealed(launchOp);
    const again = open(launchOp);
    note("open_cook repeated under its operation ID answers the first receipt and launches nothing", launchRecords(k.records).length === 1 && again.exit === 0 && JSON.stringify(again.json) === JSON.stringify(opened.json), `${opened.raw}\n${again.raw}`);
    await reviewed(candidate);
    const landOp = op();
    const first = k.route("land", { operation: landOp, candidate });
    note("land answers landed", first.exit === 0 && first.json.status === "done" && first.json.result?.landed === candidate, first.raw);
    const second = k.route("land", { operation: landOp, candidate });
    note("land repeated under its operation ID answers the same and lands nothing more", second.exit === 0 && JSON.stringify(second.json.result) === JSON.stringify(first.json.result), second.raw);
    note("one landing record and one reflog entry naming it", recordsUnder("landings").length === 1 && reflog().filter((l) => l.includes(read(`landings/${recordsUnder("landings")[0]}`).operation ?? "none")).length === 1 && main() === candidate, reflog().join("\n"));
  }
} catch (e) {
  note(`the ${which} case ran`, false, (e as Error).message);
}
finish();
