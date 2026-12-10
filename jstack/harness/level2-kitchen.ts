// A bound level 2 fixture kitchen on real processes, for level2-scenario.ts and level2-cases.ts: the Go broker built as
// its test executable (fixture-jstack, which signs as the fixture chef with a seed it is handed, never the Keychain)
// installed under a throwaway HOME, a clone of this repo as the code checkout with a card check list, a plans
// checkout holding the given cards, the checkout grant, the outcome approval and Chiperus's actor grant, its key from
// the debug Chipolata's test keychain. Chiperus and her cooks run in real panes on the Nodeterm canvas, never
// headless: the stage's nodeterm.sh passes through to the one pane opener here, which opens each pane through
// Nodeterm's own. The cook's model or the cook itself is stood in for, as each caller installs.
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createPrivateKey, type KeyObject, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";

export const repo = path.resolve(import.meta.dirname, "../..");
export const debugChipolata = path.join(repo, "chipolata/native/target/debug/chipolata");
const gitEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

// The Nodeterm canvas every test kitchen's panes open on. One frame per run, titled for the script, holds every pane
// the run opens, and the run's end closes them and the frame in one call.
let run = "";

/** The run's folder, holding its canvas identity, frame and pane ids. Made once; without the canvas, the run stops. */
export function canvasRun(): string {
  if (run) return run;
  if (!process.env.NODETERM_CANVAS_CONTROL) {
    console.error("The acceptance runs need the Nodeterm canvas, so Chiperus and her cooks run where the chef can see them. Run this from a Nodeterm terminal.");
    process.exit(2);
  }
  run = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "test-kitchen-")));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("NODETERM_") || k === "HOME" || k === "PATH"));
  fs.writeFileSync(path.join(run, "canvas.json"), JSON.stringify({ env, title: `Test kitchen: ${path.basename(process.argv[1] ?? "")}` }));
  process.on("exit", () => closeRun(run));
  return run;
}

/** Nodeterm's own nodeterm.sh, as the run's node, from the run's real home: the pane opener runs under a stage's
 *  home, whose nodeterm.sh is the pass-through, without the canvas's environment. */
function canvas(at: string, ...args: string[]): string {
  const { env } = readJSON(path.join(at, "canvas.json"));
  const nodeterm = path.join(env.HOME, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
  const r = spawnSync("/bin/sh", [nodeterm, ...args], { env, encoding: "utf8", timeout: 180_000 });
  if (r.status !== 0) throw new Error(`nodeterm.sh ${args[0]}: ${show(r)}`);
  return r.stdout + r.stderr;
}

/** Closes the run's panes still on the canvas, and its frame, in one call. A failure is reported, not the run's result. */
function closeRun(at: string) {
  const frame = path.join(at, "frame"), nodes = path.join(at, "nodes");
  const ids = [...(fs.existsSync(nodes) ? fs.readFileSync(nodes, "utf8").split("\n") : []), fs.existsSync(frame) ? fs.readFileSync(frame, "utf8") : ""].filter(Boolean);
  try {
    const live = ids.length ? canvas(at, "list") : "";
    const open = ids.filter((id) => live.includes(id));
    if (open.length) canvas(at, "close", "--node", open.join(","));
  } catch (e) {
    console.error(`The run's panes stay open: ${(e as Error).message}`);
  }
}

/**
 * The one pane opener: nodeterm.sh's open-terminal as jstack's launcher calls it, and as the harness starts Chiperus.
 * The pane opens on the canvas in the run's frame and runs its command under script(1) into the stage's pane log, in
 * the stage's home, with the crash point named in home/crash-at. Once the command exits, however it ends, the pane
 * closes itself, so a run shows only the panes still working; the log stays. The command sits in a file beside the
 * log, so the line typed into the pane stays under the terminal's 1024-byte line limit. Answers the pane's node id.
 */
export function openPane(at: string, panes: string, home: string, args: string[]): string {
  if (args[0] !== "open-terminal") throw new Error(`test kitchen: ${args[0]} is not open-terminal`);
  const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? "";
  const id = flag("request-id") || randomUUID();
  const crashAt = path.join(home, "crash-at");
  const crash = fs.existsSync(crashAt) ? fs.readFileSync(crashAt, "utf8").trim() : "";
  const file = path.join(panes, `${id}.sh`);
  fs.writeFileSync(file, `exec /usr/bin/env -i HOME=${quote(home)} PATH=/usr/bin:/bin LC_ALL=C TERM=xterm-256color NODETERM_NODE_ID="$NODETERM_NODE_ID" JSTACK_CRASH_AT=${quote(crash)} /bin/sh -c ${quote(flag("cmd"))}\n`);
  const cmd = `/usr/bin/script -q ${quote(path.join(panes, `${id}.log`))} /bin/sh ${quote(file)}; ` +
    `${quote(process.execPath)} --no-install --no-env-file ${quote(import.meta.filename)} --close-pane ${quote(at)} "$NODETERM_NODE_ID"`;
  const open = (...group: string[]) => {
    const reply = canvas(at, "open-terminal", `--cwd=${flag("cwd")}`, `--cmd=${cmd}`, ...group, "--run-now");
    const node = /opened 1 terminal\(s\): (\S+)/.exec(reply)?.[1];
    if (!node) throw new Error(`nodeterm.sh open-terminal opened no pane: ${reply}`);
    fs.appendFileSync(path.join(at, "nodes"), `${node}\n`);
    return node;
  };
  const frameFile = path.join(at, "frame"), lock = path.join(at, "frame.lock");
  const frame = () => (fs.existsSync(frameFile) ? fs.readFileSync(frameFile, "utf8") : "");
  if (frame()) return open("--group", frame());
  // The run's first pane makes its frame; a pane opened meanwhile waits for it.
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    if (frame()) return open("--group", frame());
    const node = open();
    const reply = canvas(at, "group", "--nodes", node, "--label", readJSON(path.join(at, "canvas.json")).title);
    const group = /into (group-\S+)/.exec(reply)?.[1];
    if (!group) throw new Error(`nodeterm.sh group made no frame: ${reply}`);
    fs.writeFileSync(frameFile, group);
    return node;
  } finally {
    fs.rmdirSync(lock);
  }
}

/** Connect the fixture broker's pane command to the same canvas as the harness. */
export function installPaneOpener(at: string, panes: string, home: string): void {
  const shimDir = path.join(home, "Library/Application Support/node-terminal/canvas-control");
  fs.mkdirSync(shimDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(shimDir, "nodeterm.sh"),
    `#!/bin/sh\nexec ${quote(process.execPath)} --no-install --no-env-file ${quote(import.meta.filename)} --open-pane ${[at, panes, home].map(quote).join(" ")} "$@"\n`, { mode: 0o700 });
}

export type Answer = { exit: number | null; json: Record<string, any>; raw: string };
export type Event = { seq: number; operation: string; kind: string; subject: string; outcome: string; record: string; step: number; final: boolean };

export function git(dir: string, ...args: string[]): string {
  const r = spawnSync("/usr/bin/git", ["-C", dir, ...args], { env: gitEnv, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
export const show = (r: SpawnSyncReturns<string>) => `exit ${r.status}\n${r.stdout}${r.stderr}`;
export const readJSON = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {});
export const jsonLines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
/** A launch record as jstack writes it (launchRecord in jstack/cli/go/cook_records.go), the fields the harness reads. */
export type LaunchRecord = {
  allocation: string; operation: string; card: string; slice: string; holder: string; station: string; base: string; brief: string;
  state: string; resume_of: string; role?: string; repair?: string;
  review?: { candidate: string; base: string; lineage: string[]; public_key: string; retired?: string };
  history: { state: string; at: string }[];
  identity: { launcher_pid: number; pgid: number } | null;
  baseline: { outcome: string; at: string; run: string } | null;
};
/** The launch records under records/launches, leaving out a write still in progress. */
export const launchRecords = (records: string): LaunchRecord[] => {
  const dir = path.join(records, "launches");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJSON(path.join(dir, f))) : [];
};

/** Builds the broker and the reader bundle once, for every kitchen a run stages. */
export function buildBroker(dir: string): string {
  canvasRun(); // Every run builds its broker first, so a run without the canvas stops here, before the build.
  fs.mkdirSync(dir, { recursive: true });
  const go = spawnSync("go", ["test", "-c", "-o", path.join(dir, "fixture-jstack"), "./jstack/cli/go"], {
    cwd: repo, encoding: "utf8", env: { ...process.env, GO111MODULE: "off", GOTOOLCHAIN: "local", GOENV: "off", GOPROXY: "off", GOSUMDB: "off", CGO_ENABLED: "0" },
  });
  if (go.status !== 0) throw new Error(go.stderr);
  const bundle = spawnSync(process.execPath, ["build", "jstack/cli/project-read.ts", "--target=bun", "--outfile", path.join(dir, "jstack-project-read.js")], { cwd: repo, encoding: "utf8" });
  if (bundle.status !== 0) throw new Error(bundle.stderr);
  return dir;
}

export type CardSpec = { id: string; status?: string; owns: string[]; check?: string; body?: string; priority?: string; slices?: string[]; dependsOn?: string[] };

/** One card as today's board keeps it, with its owned paths and its command check naming a check list entry. */
export function cardText(c: CardSpec): string {
  const list = (key: string, items?: string[]) => (items?.length ? `${key}:\n${items.map((p) => `  - ${p}`).join("\n")}\n` : "");
  const slices = c.slices?.length ? `slices:\n${c.slices.map((s) => `  - id: ${s}\n    title: Slice ${s}\n    words: Do ${s}.\n    state: open\n    allocation: null`).join("\n")}\n` : "";
  const items = (c.slices?.length ? c.slices : [null]).map((s, i) => `  - id: a${i + 1}
    text: Check ${i + 1}
    how: command
    command: ${c.check ?? "greeting"}
    check: ${c.check ?? "greeting"}${s ? `\n    slice: ${s}` : ""}
    claim: null
    verified: null`).join("\n");
  return `---
id: ${c.id}
title: Card ${c.id}
area: work
status: ${c.status ?? "ready"}
owner: Ben
agent: ${c.status === "doing" || c.status === "review" ? `cook-${c.id}` : "null"}
estimate: null
priority: ${c.priority ?? "P1"}
created: "2026-12-08T00:00:00Z"
updated: "2026-12-08T00:00:00Z"
archived: null
${list("owns", c.owns)}${list("dependsOn", c.dependsOn)}${slices}acceptance:
${items}
suggestions: []
log:
  - at: "2026-12-08T00:00:00Z"
    by: Ben
    text: created
---

${c.body ?? `Write ${c.owns.join(", ")}.`}
`;
}

export type StageOptions = {
  name: string;
  built: string;
  cards: CardSpec[];
  /** The card check list, or a function of the kitchen's checkouts for checks that name them. */
  checks: unknown[] | ((at: { code: string; plans: string }) => unknown[]);
  grant: string[];
  cookLimit?: number;
  /** Extra [team] lines for kitchen.config, such as cook_spend_usd. */
  team?: string;
  /** Writes the cook under home/.chipolata: its bin/chipolata and libexec. */
  installCook: (home: string) => void;
  /** The level the fixture broker runs at: 2, for level 2's own rules, unless the test asks for another. */
  level?: number;
  /** The kitchen's gate policy, jstack-checks.json, and its bundle folder's files (each executable), committed at the
   *  check revision. */
  gates?: { bundle: string; checks: string[][]; files: Record<string, string> };
};

export type Kitchen = ReturnType<typeof stageKitchen>;

/** Stages a bound kitchen, switched off, with Chiperus granted. Throws, naming the step, when a step fails. */
export function stageKitchen(o: StageOptions) {
  const at = canvasRun();
  const S = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${o.name}-`)));
  const home = path.join(S, "home");
  const inst = path.join(home, "Library/Application Support/jstack");
  const bin = path.join(inst, "bin");
  const launcher = path.join(bin, "fixture-jstack");
  const keychain = path.join(S, "keychain");
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  fs.chmodSync(inst, 0o700);
  fs.mkdirSync(path.join(inst, "grants"), { mode: 0o700 });
  fs.mkdirSync(keychain, { mode: 0o700 });
  for (const f of ["fixture-jstack", "jstack-project-read.js"]) fs.copyFileSync(path.join(o.built, f), path.join(bin, f));
  fs.copyFileSync(process.execPath, path.join(bin, "bun"));
  fs.chmodSync(path.join(bin, "bun"), 0o700);
  fs.chmodSync(launcher, 0o700);
  // The installed name Chipolata and the pane run. The broker's own verbs go to the fixture build, whose TestMain
  // locates the login installation from its own path; any other argument would run the Go test suite.
  fs.writeFileSync(path.join(bin, "jstack"), `#!/bin/sh
case "$1" in __project-chef|__project-read|__project-publish|__project-destination|__launch-cook) exec "\${0%/*}/fixture-jstack" "$@" ;; esac
echo "level2 kitchen: refused $1" >&2
exit 2
`, { mode: 0o700 });
  for (const dir of [".chipolata", ".chipolata/bin", ".chipolata/libexec", ".chipolata-codex"]) fs.mkdirSync(path.join(home, dir), { recursive: true, mode: 0o700 });
  fs.copyFileSync(process.execPath, path.join(home, ".chipolata/libexec/bun"));
  fs.chmodSync(path.join(home, ".chipolata/libexec/bun"), 0o700);
  o.installCook(home);
  fs.writeFileSync(path.join(home, "fixture-level"), `${o.level ?? 2}\n`);

  const panes = path.join(S, "panes");
  fs.mkdirSync(panes);
  installPaneOpener(at, panes, home);

  // The kitchen: a clone of this repo as the code checkout, and a plans checkout, both under the fixture chef's key.
  const issuer = newSeed();
  const code = path.join(S, "code"), plans = path.join(S, "plans");
  git(S, "clone", "-q", "--no-local", repo, code);
  git(code, "checkout", "-qB", "main");
  git(code, "config", "user.name", "Chef fixture");
  git(code, "config", "user.email", "chef@example.test");
  git(code, "config", "commit.gpgSign", "false");
  writeOwnerPublic(code, publicOf(issuer)!);
  fs.writeFileSync(path.join(code, "kitchen.config"), `[paths.shared]\ntrail = ".plans/trail"\ntodos = ".scratch/todos"\n\n[team]\ncook_limit = ${o.cookLimit ?? 4}\npark_minutes = 1\ncook_model = "gpt-6.2-sol"\n${o.team ?? ""}`);
  const checks = typeof o.checks === "function" ? o.checks({ code, plans }) : o.checks;
  fs.writeFileSync(path.join(code, "jstack-card-checks.json"), JSON.stringify({ checks }, null, 2) + "\n");
  fs.mkdirSync(path.join(code, "docs/level2"), { recursive: true });
  fs.writeFileSync(path.join(code, "docs/level2/spec.md"), "# Greeting\n\n```requirements\n  - { id: R-L2-1, when: \"a cook greets\", then: \"the greeting says hello\" }\n```\n");
  const gated: string[] = [];
  if (o.gates) {
    fs.writeFileSync(path.join(code, "jstack-checks.json"), JSON.stringify({ bundle: o.gates.bundle, checks: o.gates.checks, frozen: "none" }, null, 2) + "\n");
    fs.mkdirSync(path.join(code, o.gates.bundle), { recursive: true });
    for (const [name, text] of Object.entries(o.gates.files)) fs.writeFileSync(path.join(code, o.gates.bundle, name), text, { mode: 0o755 });
    gated.push("jstack-checks.json", o.gates.bundle);
  }
  git(code, "add", "jstack-card-checks.json", "docs/level2/spec.md", ...gated);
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
  for (const c of o.cards) fs.writeFileSync(path.join(area, `cards/${c.id}.md`), cardText(c));
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "the pilot namespace");

  const chef = (verb: string, ...args: string[]) => spawnSync(launcher, [verb, ...args], { input: issuer, env: gitEnv, encoding: "utf8", timeout: 60_000 });
  const must = (step: string, r: SpawnSyncReturns<string>) => {
    if (r.status !== 0) throw new Error(`${step}: ${show(r)}`);
    return r;
  };
  must("fixture-register", chef("__fixture-register", code));
  must("fixture-bind", chef("__fixture-bind", code, plans, "pilot"));
  must("binding scope", chef("__fixture-binding-scope", code, checkRevision, ...o.grant));
  must("approve spec", chef("__fixture-approve", code, "docs/level2/spec.md"));
  const kitchenId = readJSON(path.join(code, ".git/jstack/binding.json")).binding.kitchen as string;

  // Chiperus's grant, as level 1 gives it, and its key from the test keychain to sign its routes as it does. It finds
  // the installed jstack from the account's user record; its debug build takes the fixture account here.
  const chiperusEnv = { HOME: home, PATH: "/usr/bin:/bin", CHIPOLATA_TEST_KEYCHAIN: keychain, CHIPOLATA_TEST_ACCOUNT_HOME: home, TERM: "xterm-256color", TERM_PROGRAM: "ghostty" };
  const validate = () => spawnSync(debugChipolata, ["--executive-chef", "--validate-config"], { cwd: code, env: chiperusEnv, encoding: "utf8", timeout: 60_000 });
  const named = /--public-key ([0-9a-f]{64})/.exec(validate().stderr)?.[1];
  if (!named) throw new Error("Chiperus named no key");
  must("actor grant", chef("__fixture-actor-grant", code, named));
  must("plans adopt", chef("__fixture-plans-adopt", code, git(plans, "rev-parse", "HEAD")));
  const validated = validate();
  if (validated.status !== 0) throw new Error(`--validate-config: ${show(validated)}`);
  let seed = "";
  for (const f of fs.readdirSync(keychain)) {
    const data = fs.readFileSync(path.join(keychain, f), "utf8");
    if (data.slice(0, data.indexOf("\n")).endsWith(` granted ${named}`)) seed = data.slice(data.indexOf("\n") + 1);
  }
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
    return JSON.stringify(value);
  };
  const signed = (name: string, request: Record<string, unknown>, by = key) => {
    const operation = typeof request.operation === "string" ? request.operation : randomUUID();
    const envelope = { operation, destination: kitchenId, verb: name, request, time: Math.floor(Date.now() / 1000) };
    const signature = sign(null, Buffer.concat([Buffer.from("jstack-chiperus-request-v1\0"), Buffer.from(canonical(envelope))]), by).toString("hex");
    return JSON.stringify({ envelope, signature });
  };
  const answer = (status: number | null, stdout: string, stderr: string): Answer => {
    let parsed: Record<string, any> = {};
    try { parsed = JSON.parse(stdout); } catch {}
    return { exit: status, json: parsed, raw: `exit ${status}\n${stdout}${stderr}` };
  };
  const env = { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C" };
  /** One of Chiperus's routes, signed as Chipolata signs it, or by another key; extra names variables for the host. */
  const route = (name: string, request: Record<string, unknown>, o: { by?: KeyObject; env?: Record<string, string> } = {}): Answer => {
    const out = spawnSync(path.join(bin, "jstack"), ["__project-chef", name, code], { input: signed(name, request, o.by), env: { ...env, ...o.env }, cwd: "/", encoding: "utf8", timeout: 60_000 });
    return answer(out.status, out.stdout, out.stderr);
  };
  /** The same, started now and answered later, so two requests can race. */
  const routeLater = (name: string, request: Record<string, unknown>): Promise<Answer> => {
    const child = spawn(path.join(bin, "jstack"), ["__project-chef", name, code], { env, cwd: "/" });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d));
    child.stderr.on("data", (d: Buffer) => (stderr += d));
    child.stdin.end(signed(name, request));
    const { promise, resolve } = Promise.withResolvers<Answer>();
    child.on("exit", (status: number | null) => resolve(answer(status, stdout, stderr)));
    return promise;
  };
  const records = path.join(code, ".git/jstack");
  const events = (): Event[] => jsonLines(path.join(records, "events/log.jsonl"));
  let chiperusRuns = 0;
  const chiperus = (extra: Record<string, string> = {}) => startChiperus(at, panes, home, code, `chiperus-${++chiperusRuns}`, { ...chiperusEnv, ...extra });
  return { S, home, bin, launcher, keychain, code, plans, issuer, checkRevision, kitchenId, chiperusKey: named, records, panes, chiperusEnv, chef, must, route, routeLater, events, chiperus };
}

/** Starts Chiperus in a pane on the canvas and answers once the pane runs her. */
export async function startChiperus(at: string, panes: string, home: string, code: string, id: string, env: Record<string, string>): Promise<Pane> {
  const pidFile = path.join(panes, `${id}.pid`);
  const vars = Object.entries(env).map(([name, value]) => `${name}=${quote(value)}`).join(" ");
  openPane(at, panes, home, ["open-terminal", `--cwd=${code}`, `--cmd=echo $$ > ${quote(pidFile)}; exec /usr/bin/env ${vars} ${quote(debugChipolata)} --executive-chef`, `--request-id=${id}`]);
  for (const end = Date.now() + 120_000; !fs.existsSync(pidFile) || !fs.readFileSync(pidFile, "utf8").trim(); await sleep(250)) {
    if (Date.now() > end) throw new Error(`Chiperus's pane ${id} did not start within 120 seconds`);
  }
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const log = path.join(panes, `${id}.log`);
  return {
    pid,
    out: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : ""),
    exited: () => !alive(),
    /** Sends the signal to Chiperus and waits for her to be gone. */
    stop: async (signal: NodeJS.Signals) => {
      if (alive()) process.kill(pid, signal);
      while (alive()) await sleep(100);
    },
  };
}
/** Chiperus in her pane: her pid, the pane's log so far, whether she has exited, and a stop that waits for her to go. */
export type Pane = { pid: number; out(): string; exited(): boolean; stop(signal: NodeJS.Signals): Promise<void> };

// Run as the stage's nodeterm.sh: open the pane, answering its id as Nodeterm does. Run by a pane whose command has
// exited: close that pane.
if (process.argv[1] === import.meta.filename && process.argv[2] === "--open-pane") {
  const [at, panes, home, ...args] = process.argv.slice(3);
  try {
    console.log(JSON.stringify({ id: openPane(at!, panes!, home!, args) }));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
} else if (process.argv[1] === import.meta.filename && process.argv[2] === "--close-pane") {
  canvas(process.argv[3]!, "close", "--node", process.argv[4]!);
}
