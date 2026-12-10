// Milestone: one real card to Done here (UD-15). Two checks the chef runs from the kitchen's main checkout once a card
// is Done, each read from jstack's records and the plans branch, never from what Chiperus or a cook says:
//
// --verify        The card's command checks pass at the commit that landed it. The checks are the card's items that
//                 name an entry in jstack-card-checks.json at the binding's check revision; the commit is the latest
//                 landing's. They run in a clean copy of that commit with jstack's runner environment and Chipolata's
//                 managed check profile. jstack's own passed verification at the same commit and check revision
//                 must be on record too.
// --manual-steps  Every move of the card on the plans branch was made through jstack by Chiperus, jstack or a cook:
//                 its commit names a non-chef operation of this kitchen, the event log holds that operation's card
//                 change, and for Chiperus the card's trail holds the operation. A move by the chef's own signed
//                 write, or a move or edit with no operation, is a person's: it is named and the exit is 1. It lists
//                 every chef-signed operation of the kitchen by kind, and the actor grant Chiperus acted under.
// --card ID chooses the card; without it, the one card with a landing.
//
// --fixture proves both on real processes, in the order the chef's runbook takes: a throwaway clone with its old
// board nested in .plans, a binding signed pending, the cutover's copy, fence and live steps through the CLI, the
// checkout grant, the outcome approval, Chiperus's actor grant and the switch on. Chiperus and the cooks then take
// one card to Done in Nodeterm panes. Both checks pass in Done and refuse the landed card's Review snapshot. The
// board command refuses a person's move, and --manual-steps refuses a signed chef move or a hand commit.
// Fixture needs: Go 1.27.4, Bun 1.4.5, a Nodeterm terminal on the canvas, `cargo build --offline` in chipolata/native.
// Run: bun jstack/harness/milestone-real-card.ts --verify|--manual-steps [--card ID]
//      bun jstack/harness/milestone-real-card.ts --fixture
import { spawnSync } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import runnerTools from "../cli/go/runner-env.json" with { type: "json" };
import { readBoard } from "../cli/plans-board.ts";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import { buildBroker, canvasRun, cardText, debugChipolata, git, installPaneOpener, jsonLines, launchRecords, readJSON, repo, show, startChiperus } from "./level2-kitchen.ts";
import { installChipolataCook, type ModelStep } from "./level2-model.ts";

const fail = (code: number, why: string): never => {
  console.error(why);
  process.exit(code);
};
/** A file at a revision, or null when the revision does not hold it. */
const fileAt = (dir: string, rev: string, file: string): string | null => {
  const r = spawnSync("/usr/bin/git", ["-C", dir, "show", `${rev}:${file}`], { env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
};
const lane = (text: string | null) => (text === null ? null : /^status:\s*["']?([a-z]+)/m.exec(text)?.[1] ?? "unreadable");

type Kitchen = { root: string; common: string; records: string; kitchen: string; ns: string; plans: string; branch: string; checkRevision: string };

/** The bound kitchen whose checkout holds the working folder, from its binding record. */
function kitchenHere(): Kitchen {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel");
  const common = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const records = path.join(common, "jstack");
  const b = readJSON(path.join(records, "binding.json"));
  if (!b.binding || !b.managed) fail(2, `${root} has no live binding. Run this in a bound kitchen's main checkout.`);
  return { root, common, records, kitchen: b.binding.kitchen, ns: b.binding.namespace, plans: b.binding.plans_root, branch: b.binding.plans_branch, checkRevision: b.managed.check_revision };
}

const recordsOf = (k: Kitchen, top: string): Record<string, any>[] => {
  const dir = path.join(k.records, top);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => readJSON(path.join(dir, f))) : [];
};

/** The chosen card: --card, or the one card with a landing. */
function chosen(k: Kitchen): string {
  const named = process.argv.includes("--card") ? process.argv[process.argv.indexOf("--card") + 1] : undefined;
  if (named) return named;
  const landed = [...new Set(recordsOf(k, "landings").map((l) => String(l.card)))].sort();
  if (landed.length === 1) return landed[0]!;
  return fail(2, landed.length ? `Several cards have landed: ${landed.join(", ")}. Name one with --card ID.` : "No card has landed in this kitchen yet. Name one with --card ID once it has.");
}

/** The card as the plans branch holds it now, read with the broker's own board reader. */
function cardOf(k: Kitchen, id: string) {
  const dir = `.plans/${k.ns}`;
  const file = git(k.plans, "ls-tree", "-r", "--name-only", k.branch, "--", dir).split("\n").find((p) => p.endsWith(`/cards/${id}.md`));
  if (!file) return fail(2, `${id} is not a card on ${k.branch} of ${k.plans}.`);
  const read = readBoard({ dir, records: { [file]: { text: fileAt(k.plans, k.branch, file) ?? "", blob: "" } } });
  const card = "cards" in read ? read.cards[0] : undefined;
  if (!card || "unreadable" in card) return fail(2, `${file} does not read as a card: ${card && "unreadable" in card ? card.unreadable : JSON.stringify(read)}`);
  return { file, card };
}

function verifyCard(): void {
  const k = kitchenHere();
  const { card } = cardOf(k, chosen(k));
  const landings = recordsOf(k, "landings").filter((l) => l.card === card.id);
  const unlanded = card.slices.map((s) => (s.id === card.id ? card.id : `${card.id}.${s.id}`)).filter((key) => !landings.some((l) => l.slice === key));
  if (unlanded.length) fail(1, `FAIL ${card.id} has a slice with no landing: ${unlanded.join(", ")}`);
  if (card.lane !== "done") fail(1, `FAIL ${card.id} is in ${card.lane}; it must be in Done`);
  const commit = String(landings.reduce((a, b) => (String(b.at) > String(a.at) ? b : a)).after);
  console.log(`${card.id}, ${card.title}: in ${card.lane}, landed at ${commit}; checks from jstack-card-checks.json at ${k.checkRevision}`);

  const list = fileAt(k.root, k.checkRevision, "jstack-card-checks.json");
  if (list === null) fail(1, `FAIL jstack-card-checks.json is not a file at the check revision ${k.checkRevision}`);
  const entries = new Map<string, { run?: string[] }>((JSON.parse(list!).checks ?? []).map((e: { id: string }) => [e.id, e]));
  const runs: { item: string; check: string; run: string[] }[] = [];
  const failures: string[] = card.unnamed_checks.map((item) => `${item}: a command check that names no entry in the check list`);
  for (const c of card.checks) {
    const run = entries.get(c.id)?.run;
    if (Array.isArray(run) && run.length && run.every((a) => typeof a === "string" && a)) runs.push({ item: c.item, check: c.id, run });
    else failures.push(`${c.item}: ${c.id} is no command check in the check list at its revision`);
  }
  if (!runs.length && !failures.length) fail(1, `FAIL ${card.id} has no command check, so nothing proves it`);
  const recorded = recordsOf(k, "verifications").find((v) => v.card === card.id && v.passed === true && v.commit === commit && v.check_revision === k.checkRevision);
  if (recorded) console.log(`PASS jstack's own verification ${recorded.verification} passed at this commit and check revision`);
  else failures.push(`jstack has no passed verification of ${card.id} at ${commit} under check revision ${k.checkRevision}`);

  // A clean copy from the kitchen's own objects, every attribute that could change a byte unset, as copyAt makes one.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "real-card-verify-")));
  const work = path.join(dir, "work"), scratch = path.join(dir, "scratch"), bare = path.join(dir, "git");
  try {
    git(dir, "init", "-q", "--bare", bare);
    fs.writeFileSync(path.join(bare, "objects/info/alternates"), `${path.join(k.common, "objects")}\n`);
    fs.mkdirSync(path.join(bare, "info"), { recursive: true });
    fs.writeFileSync(path.join(bare, "info/attributes"), "* -text -eol -ident -filter -working-tree-encoding\n");
    fs.mkdirSync(work);
    fs.mkdirSync(scratch, { mode: 0o700 });
    git(dir, `--git-dir=${bare}`, `--work-tree=${work}`, "checkout", "-q", "-f", commit, "--", ".");
    const home = os.homedir();
    const env = {
      PATH: runnerTools.path.map((dir) => path.resolve(home, dir)).join(path.delimiter),
      DEVELOPER_DIR: runnerTools.developer_dir, LC_ALL: runnerTools.locale, HOME: scratch, TMPDIR: scratch,
    };
    const cook = path.join(home, ".chipolata/bin/chipolata");
    const profile = spawnSync(cook, ["--managed-profile", work, scratch], {
      cwd: work, env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: env.LC_ALL }, encoding: "utf8",
    });
    if (profile.status !== 0) throw new Error(`Chipolata at ${cook} must provide the managed check profile: ${profile.stderr ?? profile.error?.message}`);
    for (const c of runs) {
      const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile.stdout, ...c.run], { cwd: work, env, encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 64 << 20 });
      const ok = r.status === 0;
      console.log(`${ok ? "PASS" : "FAIL"} ${c.item} (${c.check}): ${c.run.join(" ")}${ok ? "" : `\n    exit ${r.status ?? r.signal}\n    ${`${r.stdout}${r.stderr}${r.error?.message ?? ""}`.slice(-3000).trim().replaceAll("\n", "\n    ")}`}`);
      if (!ok) failures.push(`${c.item}: ${c.check} failed`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const f of failures) console.log(`FAIL ${f}`);
  console.log(failures.length ? `\n${card.id}'s checks do not all pass at ${commit}.` : `\nEvery command check of ${card.id} passes at ${commit}, the commit that landed it.`);
  process.exit(failures.length ? 1 : 0);
}

function manualSteps(): void {
  const k = kitchenHere();
  const { file, card } = cardOf(k, chosen(k));
  const events = jsonLines(path.join(k.records, "events/log.jsonl"));
  const trail = (fileAt(k.plans, k.branch, `.plans/${k.ns}/trail/${card.id}.tsv`) ?? "").split("\n").slice(1).filter(Boolean).map((l) => l.split("\t"));
  const commits = git(k.plans, "log", "--reverse", "--first-parent", "--format=%H%x1f%P%x1f%(trailers:key=Plans-Operation,valueonly,separator=%x2C)%x1f%(trailers:key=Plans-Actor,valueonly,separator=%x2C)%x1e", k.branch, "--", file)
    .split("\x1e").map((c) => c.trim()).filter(Boolean).map((c) => c.split("\x1f"));
  console.log(`${card.id}, ${card.title}: in ${card.lane} on ${k.branch} of ${k.plans}`);

  const people: string[] = [];
  let moves = 0;
  for (const [sha, parents, op = "", actor = ""] of commits) {
    const from = parents ? lane(fileAt(k.plans, parents.split(" ")[0]!, file)) : null;
    const to = lane(fileAt(k.plans, sha!, file));
    const short = sha!.slice(0, 12);
    if (from === null) {
      console.log(`  arrived in ${to} at ${short} by ${op || "a commit with no operation"}: not a move`);
      continue;
    }
    if (from === to) {
      if (!op) {
        const edit = `hand edit in ${to} at ${short}: its commit names no operation`;
        people.push(edit);
        console.log(`  PERSON ${edit}`);
      }
      continue;
    }
    moves++;
    const [kitchen, caller = "", ...rest] = op.split("/");
    const evented = events.some((e) => e.operation === op && e.kind === "card" && e.subject === card.id);
    const trailed = trail.filter((row) => row[7] === rest.join("/")).map((row) => `${row[1]} ${row[2]}`);
    const mover = actor.split(" ").at(-1) || caller;
    let why = "";
    if (!op) why = "its commit names no operation: made by hand, outside jstack";
    else if (kitchen !== k.kitchen) why = `its operation ${op} is not this kitchen's`;
    else if (caller === "chef") why = `the chef's own signed write, operation ${op}`;
    else if (caller !== "chiperus" && caller !== "jstack" && !caller.startsWith("alloc-")) why = `its operation's caller ${caller} is neither Chiperus, jstack nor a cook`;
    else if (!evented) why = `the event log holds no card change for ${op}`;
    else if (caller === "chiperus" && !trailed.length) why = `the trail holds no row for Chiperus's operation ${op}`;
    if (why) people.push(`${from} to ${to} at ${short}: ${why}`);
    console.log(why ? `  PERSON ${from} to ${to} at ${short}: ${why}`
      : `  moved ${from} to ${to} at ${short} by ${mover}, operation ${op}${trailed.length ? `, trail: ${[...new Set(trailed)].join("; ")}` : ""}`);
  }
  if (!moves) console.log("  no move yet");

  const ops = recordsOf(k, "operations");
  // Ordered by the envelope's second, then by ID, as one second can hold several signatures.
  const signed = ops.filter((o) => o.caller === "chef")
    .sort((a, b) => (a.authority?.envelope?.time ?? 0) - (b.authority?.envelope?.time ?? 0) || String(a.id).localeCompare(String(b.id)));
  const kinds = new Map<string, string[]>();
  const refused: string[] = [];
  for (const o of signed) {
    const which = `${o.request?.step ?? o.id.split("/").at(-1)}`;
    if (o.outcome?.status !== "done") refused.push(`${o.route} ${which}`);
    else kinds.set(o.route, [...(kinds.get(o.route) ?? []), which]);
  }
  console.log("\nThe chef's signed operations in this kitchen, by kind:");
  for (const route of [...kinds.keys()].sort()) console.log(`  ${route}: ${kinds.get(route)!.length} (${kinds.get(route)!.join(", ")})`);
  if (refused.length) console.log(`  refused, so they changed nothing: ${refused.join(", ")}`);
  const grants = [...new Set(ops.filter((o) => o.caller === "chiperus").map((o) => `generation ${o.authority?.generation}, installation ${o.authority?.installation}, key ${String(o.authority?.key).slice(0, 16)}`))];
  console.log(`  actor grant, kept in the chef's account: Chiperus acted under ${grants.join("; ") || "no grant"}`);
  console.log("  destinations set, kept in the chef's account: binding sign refuses without it");

  if (people.length) fail(1, `\nFAIL a person moved or edited ${card.id}:\n  ${people.join("\n  ")}`);
  if (!moves) fail(1, `\nFAIL ${card.id} has not moved since it reached the plans branch, so there is nothing to show.`);
  if (card.lane !== "done") fail(1, `FAIL ${card.id} is in ${card.lane}; it must be in Done`);
  console.log(`\nChiperus or jstack made every move of ${card.id} (${moves}). The chef's only steps were the signatures above.`);
}

// --- The fixture: a throwaway kitchen staged in the runbook's order, then the milestone run and both checks.
async function fixture(): Promise<void> {
  const at = canvasRun();
  const results: { step: string; ok: boolean }[] = [];
  const note = (step: string, ok: boolean, detail = "") => {
    results.push({ step, ok });
    console.log(`${ok ? "PASS" : "FAIL"} ${step}${!ok && detail ? `\n    ${detail.trim().replaceAll("\n", "\n    ")}` : ""}`);
  };
  const S = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "milestone-real-card-")));
  const finish = () => {
    const failed = results.filter((x) => !x.ok);
    console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Stage: ${S}`);
    process.exit(failed.length ? 1 : 0);
  };
  const gitEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const built = buildBroker(path.join(S, "broker"));

  // The fixture account keeps broker and cook credentials apart from the chef's account.
  const home = path.join(S, "home"), inst = path.join(home, "Library/Application Support/jstack"), bin = path.join(inst, "bin");
  const launcher = path.join(bin, "fixture-jstack"), keychain = path.join(S, "keychain"), panes = path.join(S, "panes");
  fs.mkdirSync(path.join(inst, "grants"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(bin, { mode: 0o700 });
  fs.chmodSync(inst, 0o700);
  fs.mkdirSync(keychain, { mode: 0o700 });
  fs.mkdirSync(panes);
  for (const f of ["fixture-jstack", "jstack-project-read.js"]) fs.copyFileSync(path.join(built, f), path.join(bin, f));
  fs.copyFileSync(process.execPath, path.join(bin, "bun"));
  for (const f of ["fixture-jstack", "bun"]) fs.chmodSync(path.join(bin, f), 0o700);
  for (const dir of [".chipolata", ".chipolata/bin", ".chipolata/libexec", ".chipolata-codex"]) fs.mkdirSync(path.join(home, dir), { recursive: true, mode: 0o700 });
  fs.copyFileSync(process.execPath, path.join(home, ".chipolata/libexec/bun"));
  fs.chmodSync(path.join(home, ".chipolata/libexec/bun"), 0o700);
  const edited = "docs/level2/greeting.md";
  const writer: ModelStep[] = [{ tool: "create_file", arguments: { path: edited, text: "hello from the real card cook\n" } }, { tool: "run_check", arguments: {} }];
  const reviewer: ModelStep[] = [{ tool: "verdict", arguments: { verdict: "passed", findings: "The greeting says hello, as the outcome asks, and nothing else changed." } }];
  installChipolataCook(home, path.join(home, "model.log"), { "PIL-1": [writer, reviewer] });
  fs.writeFileSync(path.join(home, "fixture-level"), "3\n");
  installPaneOpener(at, panes, home);

  // The main checkout: a clone of this repo with the card check list, the gate policy and the spec on main, todos
  // out of .plans, and the old board as a nested repo in .plans holding one Ready card.
  const issuer = newSeed();
  const code = path.join(S, "code"), plans = path.join(S, "plans"), old = path.join(code, ".plans");
  const ident = (dir: string) => {
    git(dir, "config", "user.name", "Chef fixture");
    git(dir, "config", "user.email", "chef@example.test");
    git(dir, "config", "commit.gpgSign", "false");
  };
  git(S, "clone", "-q", "--no-local", repo, code);
  git(code, "checkout", "-qB", "main");
  ident(code);
  writeOwnerPublic(code, publicOf(issuer)!);
  fs.writeFileSync(path.join(code, "kitchen.config"), `[paths.shared]\ntrail = ".plans/trail"\ntodos = ".scratch/todos"\n\n[team]\ncook_limit = 4\npark_minutes = 1\ncook_model = "gpt-6.2-sol"\n`);
  const greeting = ["/bin/sh", "-c", `exec bun --no-install --no-env-file -e 'if (!(await Bun.file(${JSON.stringify(edited)}).text()).includes("hello")) process.exit(1)'`];
  fs.writeFileSync(path.join(code, "jstack-card-checks.json"), `${JSON.stringify({ checks: [{ id: "greeting", run: greeting, inputs: ["docs/level2"] }] }, null, 2)}\n`);
  fs.writeFileSync(path.join(code, "jstack-checks.json"), `${JSON.stringify({ bundle: "jstack-checks", checks: [["greeting.sh"]], frozen: "none" }, null, 2)}\n`);
  fs.mkdirSync(path.join(code, "jstack-checks"), { recursive: true });
  fs.writeFileSync(path.join(code, "jstack-checks/greeting.sh"), `#!/bin/sh\nexec /usr/bin/grep -q hello ${edited}\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(code, "docs/level2"), { recursive: true });
  fs.writeFileSync(path.join(code, "docs/level2/spec.md"), "# Greeting\n\n```requirements\n  - { id: R-L2-1, when: \"a cook greets\", then: \"the greeting says hello\" }\n```\n");
  git(code, "add", "jstack-card-checks.json", "jstack-checks.json", "jstack-checks", "docs/level2/spec.md");
  git(code, "commit", "-qm", "the card check list, the gate policy and the greeting spec");
  const checkRevision = git(code, "rev-parse", "HEAD");
  fs.mkdirSync(path.join(old, "work/cards"), { recursive: true });
  git(old, "init", "-qb", "main", "--template=");
  ident(old);
  fs.writeFileSync(path.join(old, "work/README.md"), "---\ntitle: Work\nprefix: PIL\nstatus: active\n---\n");
  fs.writeFileSync(path.join(old, "work/cards/PIL-1.md"), cardText({ id: "PIL-1", owns: [edited], check: "greeting", body: `Write ${edited}, saying hello.` }));
  git(old, "add", ".");
  git(old, "commit", "-qm", "the old board");
  const oldTip = git(old, "rev-parse", "HEAD");
  // The plans checkout: its own repo outside the code checkout, on main, under the same chef key.
  fs.mkdirSync(plans);
  git(plans, "init", "-qb", "main", "--template=");
  ident(plans);
  writeOwnerPublic(plans, publicOf(issuer)!);
  git(plans, "commit", "-q", "--allow-empty", "-m", "the plans branch");

  const chef = (verb: string, ...args: string[]) => spawnSync(launcher, [verb, ...args], { input: issuer, env: gitEnv, encoding: "utf8", timeout: 60_000 });
  const step = (name: string, r: { status: number | null; stdout: string; stderr: string }) => {
    note(name, r.status === 0, show(r as never));
    if (r.status !== 0) finish();
  };
  step("register the kitchen", chef("__fixture-register", code));
  step("destinations set, then binding sign, pending", chef("__fixture-bind", code, plans, "pilot", "pending"));
  const kitchenId = readJSON(path.join(code, ".git/jstack/binding.json")).binding.kitchen as string;
  note("the binding is pending, so nothing reads the plans branch yet", readJSON(path.join(code, ".git/jstack/binding.json")).state === "pending");

  // The plans verbs through the shipped CLI, each a chef envelope signed with the fixture key.
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(issuer, "hex")]), format: "der", type: "pkcs8" });
  const canonical = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
    if (v && typeof v === "object") return `{${Object.keys(v).sort().map((n) => `${JSON.stringify(n)}:${canonical((v as Record<string, unknown>)[n])}`).join(",")}}`;
    return JSON.stringify(v);
  };
  const plansVerb = (args: string[], operation: string, request: Record<string, string>) => {
    const envelope = { operation, destination: kitchenId, verb: `plans ${args[0]}`, request, time: Math.floor(Date.now() / 1000) };
    const signature = sign(null, Buffer.concat([Buffer.from("jstack-chef-request-v1\0"), Buffer.from(canonical(envelope))]), key).toString("hex");
    const file = path.join(S, `${operation}.json`);
    fs.writeFileSync(file, JSON.stringify({ envelope, signature }));
    return spawnSync(path.join(bin, "jstack"), ["plans", ...args, "--operation", operation, "--signed", file, "--json"], { cwd: code, env: gitEnv, encoding: "utf8", timeout: 60_000 });
  };
  const cutover = (stage: string, operation = `cutover-${stage}`) =>
    plansVerb(["cutover", "--step", stage, "--source-revision", oldTip], operation, { step: stage, source_revision: oldTip });
  // The installed name. For the chef's CLI it is the fixture build itself, which runs the shipped dispatcher only
  // under that name; for Chiperus and its panes, a shim passes the broker's own verbs to the fixture build.
  fs.copyFileSync(launcher, path.join(bin, "jstack"));
  // The writer commits only on a tip it knows, so the chef adopts the plans branch's first commit, made by hand.
  const plansStart = git(plans, "rev-parse", "HEAD");
  step("plans adopt the plans branch's first commit", plansVerb(["adopt", plansStart], "adopt-first", { commit: plansStart }));
  const early = cutover("fence", "cutover-fence-early");
  note("plans cutover --step fence before the copy is refused", early.status === 3 && /not-copied/.test(early.stdout + early.stderr), show(early));
  step("plans cutover --step copy", cutover("copy"));
  note("the copy put the card in the namespace, in Ready", lane(fileAt(plans, "HEAD", ".plans/pilot/work/cards/PIL-1.md")) === "ready", git(plans, "ls-tree", "-r", "--name-only", "HEAD"));
  step("plans cutover --step fence", cutover("fence"));
  step("plans cutover --step live", cutover("live"));
  fs.writeFileSync(path.join(bin, "jstack"), `#!/bin/sh
case "$1" in __project-chef|__project-read|__project-publish|__project-destination|__launch-cook) exec "\${0%/*}/fixture-jstack" "$@" ;; esac
echo "real-card kitchen: refused $1" >&2
exit 2
`, { mode: 0o700 });
  note("the binding is live, the switch off", readJSON(path.join(code, ".git/jstack/binding.json")).state === "live" && readJSON(path.join(code, ".git/jstack/switch.json")).state === "off",
    fs.readFileSync(path.join(code, ".git/jstack/binding.json"), "utf8").slice(0, 600));
  step("binding scope", chef("__fixture-binding-scope", code, checkRevision, "docs/level2"));
  step("approve spec", chef("__fixture-approve", code, "docs/level2/spec.md"));

  const chiperusEnv = { HOME: home, PATH: "/usr/bin:/bin", CHIPOLATA_TEST_KEYCHAIN: keychain, CHIPOLATA_TEST_ACCOUNT_HOME: home, TERM: "xterm-256color", TERM_PROGRAM: "ghostty" };
  const validate = () => spawnSync(debugChipolata, ["--executive-chef", "--validate-config"], { cwd: code, env: chiperusEnv, encoding: "utf8", timeout: 60_000 });
  const first = validate();
  const named = /--public-key ([0-9a-f]{64})/.exec(first.stderr)?.[1];
  note("chipolata --executive-chef --validate-config names Chiperus's new key and asks for its grant", first.status !== 0 && !!named, show(first));
  if (!named) finish();
  step("actor grant", chef("__fixture-actor-grant", code, named!));
  step("chipolata --executive-chef --validate-config passes", validate());
  step("kitchen on", chef("__fixture-kitchen", code, "on"));

  // Stop Chiperus before replaying the card's pre-Done history.
  const cardNow = () => fileAt(plans, "HEAD", ".plans/pilot/work/cards/PIL-1.md") ?? "";
  const pane = await startChiperus(at, panes, home, code, "chiperus", chiperusEnv);
  for (const deadline = Date.now() + 420_000; Date.now() < deadline && !pane.exited() && lane(cardNow()) !== "done"; await sleep(500));
  await pane.stop("SIGTERM");
  const records = path.join(code, ".git/jstack");
  const events = jsonLines(path.join(records, "events/log.jsonl"));
  note("Chiperus took PIL-1 to Done", lane(cardNow()) === "done", `${events.map((e) => `${e.seq} ${e.kind} ${e.outcome} ${e.subject}`).join("\n")}\n--- Chiperus\n${pane.out().slice(-2000)}`);
  if (!results.at(-1)!.ok) finish();
  const launches = launchRecords(records);
  const nodes = fs.readFileSync(path.join(at, "nodes"), "utf8").trim().split("\n");
  note("Chiperus, the writing cook and the reviewing cook ran in Nodeterm panes",
    launches.length === 2 && launches.some((l) => l.role === "review") && new Set(nodes).size === 3 &&
    ["chiperus", ...launches.map((l) => l.allocation)].every((id) => fs.existsSync(path.join(panes, `${id}.log`))), nodes.join("\n"));

  const script = (...args: string[]) => spawnSync(process.execPath, [import.meta.filename, ...args], { cwd: code, env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 20 * 60_000, maxBuffer: 64 << 20 });
  const verified = script("--verify");
  fs.writeFileSync(path.join(S, "verify.log"), show(verified));
  note("--verify passes: the card's Bun check passes again in a clean copy of the landed commit", verified.status === 0 && /PASS a1 \(greeting\)/.test(verified.stdout), show(verified));
  const clean = script("--manual-steps");
  fs.writeFileSync(path.join(S, "manual-steps.log"), show(clean));
  note("--manual-steps passes: Chiperus or jstack made every move", clean.status === 0 && !/PERSON/.test(clean.stdout) && /to done at .* by Chiperus/.test(clean.stdout), show(clean));
  note("--manual-steps lists the chef's signatures, the cutover's three steps among them",
    ["binding sign: 1", "plans adopt: 1", "plans cutover: 3 (copy, fence, live)", "binding scope", "approve spec", "kitchen on", "Chiperus acted under generation 1"].every((s) => clean.stdout.includes(s)), clean.stdout);

  const tip = git(plans, "rev-parse", "HEAD");
  // Replay the Review snapshot now that the landing exists and Chiperus has stopped.
  const cardFile = ".plans/pilot/work/cards/PIL-1.md";
  const done = git(plans, "log", "-1", "--format=%H", tip, "--", cardFile);
  const review = git(plans, "rev-parse", `${done}^`);
  try {
    git(plans, "update-ref", "refs/heads/main", review, tip);
    for (const mode of ["--verify", "--manual-steps"]) {
      const result = script(mode);
      note(`${mode} refuses the landed card in Review before Done`, result.status === 1 && /FAIL PIL-1 is in review; it must be in Done/.test(result.stderr) &&
        git(plans, "rev-parse", "HEAD") === review, show(result));
    }
  } finally {
    git(plans, "update-ref", "refs/heads/main", tip, review);
  }

  // A person's moves. The board command is refused in a bound kitchen, and moves nothing.
  const byHand = spawnSync(process.execPath, ["--no-install", "--no-env-file", path.join(repo, "jstack/cli/jstack.ts"), "card", "move", "--chef", "Ben", "PIL-1", "review"], { cwd: code, env: { ...gitEnv, HOME: home }, encoding: "utf8" });
  note("a person's card move is refused in the bound kitchen and moves nothing", byHand.status === 3 && git(plans, "rev-parse", "HEAD") === tip, show(byHand));
  // The chef's own signed write, as the display sends it, moving the card back to Review.
  const version = git(plans, "rev-parse", "HEAD:.plans/pilot/work/cards/PIL-1.md");
  const write = chef("__fixture-plans-write", code, JSON.stringify({ mutations: [{ kind: "card", card: "PIL-1", version, by: "Ben", actions: [{ do: "move", to: "review" }] }] }));
  note("the chef's signed write moves PIL-1 back to Review", write.status === 0 && lane(cardNow()) === "review", show(write));
  const signedMove = script("--manual-steps");
  note("--manual-steps fails on the chef's signed move, naming it", signedMove.status === 1 && /PERSON done to review at .* the chef's own signed write/.test(signedMove.stdout), show(signedMove));
  // A hand commit on the plans branch.
  fs.writeFileSync(path.join(plans, ".plans/pilot/work/cards/PIL-1.md"), cardNow().replace(/^status: review$/m, "status: ready"));
  git(plans, "commit", "-qam", "move PIL-1 by hand");
  const handMove = script("--manual-steps");
  note("--manual-steps fails on a hand commit, naming it", handMove.status === 1 && /PERSON review to ready at .* names no operation/.test(handMove.stdout), show(handMove));
  fs.writeFileSync(path.join(plans, cardFile), `${cardNow()}\nAn edit by hand.\n`);
  git(plans, "commit", "-qam", "edit PIL-1 by hand without moving it");
  const editTip = git(plans, "rev-parse", "HEAD");
  const handEdit = script("--manual-steps");
  note("--manual-steps names a hand edit that leaves the card in Ready", handEdit.status === 1 &&
    handEdit.stdout.includes(`PERSON hand edit in ready at ${editTip.slice(0, 12)}`) &&
    !handEdit.stdout.includes("The chef's only steps") && git(plans, "rev-parse", "HEAD") === editTip, show(handEdit));
  finish();
}

const mode = ["--verify", "--manual-steps", "--fixture"].find((m) => process.argv.includes(m));
if (mode === "--verify") verifyCard();
else if (mode === "--manual-steps") manualSteps();
else if (mode === "--fixture") await fixture();
else fail(2, "usage: bun jstack/harness/milestone-real-card.ts --verify|--manual-steps [--card ID] | --fixture");
