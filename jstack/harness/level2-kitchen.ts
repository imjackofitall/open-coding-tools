// A bound level 2 fixture kitchen on real processes, for level2-scenario.ts and level2-cases.ts: the Go broker built as
// its test executable (fixture-jstack, which signs as the fixture chef with a seed it is handed, never the Keychain)
// installed under a throwaway HOME, a clone of this repo as the code checkout with a card check list, a plans
// checkout holding the given cards, the checkout grant, the outcome approval and Chiperus's actor grant, its key from
// the debug Chipolata's test keychain. Two outside boundaries are stood in for: Nodeterm's pane opener, by a shim that
// runs the command in a pseudo-terminal of its own, and the cook's model or the cook itself, as each caller installs.
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createPrivateKey, type KeyObject, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";

export const repo = path.resolve(import.meta.dirname, "../..");
export const debugChipolata = path.join(repo, "chipolata/native/target/debug/chipolata");
const gitEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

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
/** The launch records under records/launches, leaving out a write still in progress. */
export const launchRecords = (records: string): Record<string, any>[] => {
  const dir = path.join(records, "launches");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJSON(path.join(dir, f))) : [];
};

/** Builds the broker and the reader bundle once, for every kitchen a run stages. */
export function buildBroker(dir: string): string {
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
  /** The level the fixture broker runs at, 2 unless a later level's test asks for its own. */
  level?: number;
  /** The kitchen's gate policy, jstack-checks.json, and its bundle folder's files (each executable), committed at the
   *  check revision. */
  gates?: { bundle: string; checks: string[][]; files: Record<string, string> };
};

export type Kitchen = ReturnType<typeof stageKitchen>;

/** Stages a bound kitchen, switched off, with Chiperus granted. Throws, naming the step, when a step fails. */
export function stageKitchen(o: StageOptions) {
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

  // Nodeterm's pane opener, as jstack calls it: the command runs in a pseudo-terminal of its own, in the background.
  // A test asks the launcher to stop at a crash point by writing its name to home/crash-at.
  const shimDir = path.join(home, "Library/Application Support/node-terminal/canvas-control");
  fs.mkdirSync(shimDir, { recursive: true, mode: 0o700 });
  const panes = path.join(S, "panes");
  fs.mkdirSync(panes);
  fs.writeFileSync(path.join(shimDir, "nodeterm.sh"), `#!/bin/sh
[ "$1" = open-terminal ] || { echo "level2 shim: $1 is not open-terminal" >&2; exit 2; }
shift
cmd= cwd= id=
for a in "$@"; do case "$a" in --cmd=*) cmd=\${a#--cmd=} ;; --cwd=*) cwd=\${a#--cwd=} ;; --request-id=*) id=\${a#--request-id=} ;; esac; done
log="${panes}/$id.log"
printf '%s\\n' "$cmd" > "${panes}/$id.cmd"
crash=$(cat "${home}/crash-at" 2>/dev/null)
cd "$cwd" || exit 2
JSTACK_CRASH_AT="$crash" TERM=xterm-256color NODETERM_NODE_ID="pane-$id" nohup /usr/bin/expect -c "set timeout -1; log_file -noappend {$log}; spawn -noecho /bin/sh -c {$cmd}; stty rows 40 columns 120 < \\$spawn_out(slave,name); expect eof; catch wait r; exit [lindex \\$r 3]" >/dev/null 2>&1 &
echo "{\\"id\\":\\"pane-$id\\"}"
`, { mode: 0o700 });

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
  return { S, home, bin, launcher, keychain, code, plans, issuer, checkRevision, kitchenId, chiperusKey: named, records, panes, chiperusEnv, chef, must, route, routeLater, events };
}
