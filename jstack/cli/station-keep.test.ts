// R-JSTK-52, station keep (specifications/jstack/rehearsal.md and architecture.md, "Station recovery"), on real
// processes: a bound fixture kitchen, built as level2-kitchen.ts builds one, whose installed broker is the Go test
// executable. Its cook is the stand-in cook (level2-fake-cook.ts) under jstack's real launcher, killed with SIGKILL at
// a named point after it writes and before it commits. The chef signs station keep with the fixture's key, never the
// Keychain. The cook's pane runs headless, through a stand-in Nodeterm that starts the launcher in the background, so
// the test runs as a gate with no canvas. Its sandbox profile is the fixture's own, as level2-cases.ts writes one.
// Needs Go 1.27.4, Bun 1.4.5 and Xcode's Git. Run: bun test jstack/cli/station-keep.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, type KeyObject, randomUUID, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { newSeed, publicOf, writeOwnerPublic } from "../dashboard/core/cards/proof.ts";
import { FAKE_COOK } from "../harness/level2-fake-cook.ts";
import { cardText, git, jsonLines, launchRecords, readJSON } from "../harness/level2-kitchen.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const gitEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", NODE_ENV: "test" };
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const built = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "station-keep-broker-")));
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

// RFC 8785 canonical JSON for the envelopes here: keys sorted, JSON.stringify's strings and integers.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
const signed = (domain: string, key: KeyObject, destination: string, verb: string, request: Record<string, unknown>, operation: string = randomUUID()) => {
  const envelope = { operation, destination, verb, request, time: Math.floor(Date.now() / 1000) };
  return JSON.stringify({ envelope, signature: sign(null, Buffer.concat([Buffer.from(domain), Buffer.from(canonical(envelope))]), key).toString("hex") });
};

const CARD = "PIL-1";
const OWNED = "docs/keep/a.md";
const OUTSIDE = "docs/keep/spec.md";

/** A bound kitchen, switched on, whose one Ready card owns OWNED, with Chiperus's actor granted a key made here. */
function kitchen(t: TestContext) {
  const S = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "station-keep-")));
  const home = path.join(S, "home"), inst = path.join(home, "Library/Application Support/jstack"), bin = path.join(inst, "bin");
  const broker = path.join(bin, "fixture-jstack"), code = path.join(S, "code"), plans = path.join(S, "plans");
  const records = path.join(code, ".git/jstack");
  t.after(async () => {
    // Every cook this kitchen started ends on its own, killed or exited: wait for each launch to be proved stopped.
    for (const end = Date.now() + 30_000; launchRecords(records).some((l) => l.state !== "stopped" && l.state !== "undone"); await sleep(150)) {
      if (Date.now() > end) throw new Error(`a cook launch in ${S} did not stop`);
    }
    fs.rmSync(S, { recursive: true, force: true });
  });

  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  fs.chmodSync(inst, 0o700);
  fs.mkdirSync(path.join(inst, "grants"), { mode: 0o700 });
  // fixture-jstack answers the broker's routes and starts cooks; installed as jstack, it is the chef's CLI.
  for (const [from, to] of [["fixture-jstack", "fixture-jstack"], ["fixture-jstack", "jstack"], ["jstack-project-read.js", "jstack-project-read.js"]]) {
    fs.copyFileSync(path.join(built, from!), path.join(bin, to!));
  }
  fs.copyFileSync(process.execPath, path.join(bin, "bun"));
  for (const f of ["fixture-jstack", "jstack", "bun"]) fs.chmodSync(path.join(bin, f), 0o700);
  const cook = path.join(home, ".chipolata");
  for (const dir of ["bin", "libexec"]) fs.mkdirSync(path.join(cook, dir), { recursive: true, mode: 0o700 });
  fs.copyFileSync(process.execPath, path.join(cook, "libexec/bun"));
  fs.chmodSync(path.join(cook, "libexec/bun"), 0o700);
  fs.writeFileSync(path.join(cook, "bin/chipolata"), `#!${path.join(cook, "libexec/bun")}\n${FAKE_COOK}`, { mode: 0o700 });
  fs.mkdirSync(path.join(home, "cook-plans"));
  fs.writeFileSync(path.join(home, "fixture-level"), "2\n");
  // The check's sandbox: it reads its own station and the cook's Bun, never the kitchen's records, plans or home.
  fs.writeFileSync(path.join(home, "cook-profile"), `(version 1)
(allow default)
(deny file-read* (subpath ${JSON.stringify(home)}) (subpath ${JSON.stringify(plans)}) (subpath ${JSON.stringify(path.join(code, ".git"))}))
(allow file-read* (subpath ${JSON.stringify(cook)}))
`);
  // The stand-in Nodeterm: runs the cook's pane command in its station, in the background, logging to home/panes.log.
  const shim = path.join(home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
  fs.mkdirSync(path.dirname(shim), { recursive: true, mode: 0o700 });
  fs.writeFileSync(shim, `for a; do case $a in --cmd=*) cmd=\${a#*=} ;; --cwd=*) cwd=\${a#*=} ;; esac; done
(cd "$cwd" && exec /bin/sh -c "$cmd") </dev/null >>${quote(path.join(home, "panes.log"))} 2>&1 &
echo "opened 1 terminal(s): term-1"
`, { mode: 0o700 });

  const issuer = newSeed();
  const repo = (dir: string) => {
    fs.mkdirSync(dir);
    git(dir, "init", "-qb", "main", "--template=");
    for (const [k, v] of [["user.name", "Chef fixture"], ["user.email", "chef@example.test"], ["commit.gpgSign", "false"]]) git(dir, "config", k!, v!);
    writeOwnerPublic(dir, publicOf(issuer)!);
  };
  repo(code);
  fs.writeFileSync(path.join(code, ".gitignore"), "kitchen.config\n");
  fs.writeFileSync(path.join(code, "kitchen.config"), `[paths.shared]\ntrail = ".plans/trail"\ntodos = ".scratch/todos"\n\n[team]\ncook_limit = 4\npark_minutes = 1\ncook_model = "gpt-6.2-sol"\n`);
  fs.writeFileSync(path.join(code, "jstack-card-checks.json"), JSON.stringify({ checks: [{ id: "always", run: ["/usr/bin/true"] }] }) + "\n");
  fs.mkdirSync(path.join(code, "docs/keep"), { recursive: true });
  fs.writeFileSync(path.join(code, OUTSIDE), "# Keep\n\n```requirements\n  - { id: R-KEEP-1, when: \"a cook writes\", then: \"its work is kept\" }\n```\n");
  git(code, "add", ".");
  git(code, "commit", "-qm", "the card check list and the spec");
  repo(plans);
  const area = path.join(plans, ".plans/pilot/work");
  fs.mkdirSync(path.join(area, "cards"), { recursive: true });
  fs.writeFileSync(path.join(area, "README.md"), "---\ntitle: Work\nprefix: PIL\nstatus: active\n---\n");
  fs.writeFileSync(path.join(area, `cards/${CARD}.md`), cardText({ id: CARD, owns: [OWNED], check: "always" }));
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "the pilot namespace");

  const actor = generateKeyPairSync("ed25519");
  const actorPublic = actor.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
  const chef = (verb: string, ...args: string[]) => {
    const r = spawnSync(broker, [verb, ...args], { input: issuer, env: gitEnv, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 0, `${verb}: ${r.stdout}${r.stderr}`);
  };
  chef("__fixture-register", code);
  chef("__fixture-bind", code, plans, "pilot");
  chef("__fixture-binding-scope", code, git(code, "rev-parse", "HEAD"), "docs/keep");
  chef("__fixture-approve", code, OUTSIDE);
  chef("__fixture-actor-grant", code, actorPublic);
  chef("__fixture-plans-adopt", code, git(plans, "rev-parse", "HEAD"));
  chef("__fixture-kitchen", code, "on");
  const kitchenId = readJSON(path.join(records, "binding.json")).binding.kitchen as string;
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C", NODE_ENV: "test" };

  /** One of Chiperus's routes, signed with its granted key. */
  const route = (name: string, request: Record<string, unknown>) => {
    const r = spawnSync(broker, ["__project-chef", name, code], {
      input: signed("jstack-chiperus-request-v1\0", actor.privateKey, kitchenId, name, request, request.operation as string | undefined), env, cwd: "/", encoding: "utf8", timeout: 60_000,
    });
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    return JSON.parse(r.stdout);
  };
  /** jstack station keep from the kitchen's main checkout, with the request signed by the fixture chef's key. */
  const keep = (request: Record<string, string>) => {
    const operation = randomUUID(), file = path.join(S, `${operation}.json`);
    const chefKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(issuer, "hex")]), format: "der", type: "pkcs8" });
    fs.writeFileSync(file, signed("jstack-chef-request-v1\0", chefKey, kitchenId, "station keep", request, operation));
    const r = spawnSync(path.join(bin, "jstack"), ["station", "keep", "--operation", operation, "--signed", file, "--json"], { env: { ...gitEnv, HOME: home }, cwd: code, encoding: "utf8", timeout: 60_000 });
    return JSON.parse(r.stdout);
  };
  const plan = (steps: unknown[]) => fs.writeFileSync(path.join(home, "cook-plans", `${CARD}.json`), JSON.stringify(steps));
  const until = async <T>(what: string, check: () => T): Promise<NonNullable<T>> => {
    for (const end = Date.now() + 60_000; ; await sleep(150)) {
      const got = check();
      if (got) return got;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n${fs.existsSync(path.join(home, "panes.log")) ? fs.readFileSync(path.join(home, "panes.log"), "utf8") : ""}`);
    }
  };

  /** Opens a cook that writes `writes` and is killed at cook-wrote before it commits; answers once its station is dirty. */
  const killedCook = async (writes: Record<string, string>) => {
    fs.writeFileSync(path.join(home, "crash-at"), "cook-wrote");
    plan([{ ready: true }, { lease: true }, ...Object.entries(writes).map(([write, text]) => ({ write, text })), { crash: "cook-wrote" }, { exit: 0 }]);
    const version = route("read_board", { lanes: ["ready"] }).result.cards.find((c: { id: string }) => c.id === CARD).version;
    const opened = route("open_cook", { operation: randomUUID(), card: CARD, version, slice: CARD, title: "Keep", brief: `Write ${OWNED}.`, check: "always", holder: "cook-a" });
    const allocation = opened.receipt.allocation as string;
    await until("the killed cook's station dirty", () =>
      jsonLines(path.join(records, "events/log.jsonl")).find((e) => e.kind === "park" && e.subject === CARD && e.outcome === "dirty"));
    fs.rmSync(path.join(home, "crash-at"));
    const station = readJSON(path.join(records, "launches", `${allocation}.json`)).station as string;
    return { allocation, station, head: git(station, "rev-parse", "HEAD") };
  };
  return { home, route, keep, plan, until, killedCook };
}

test("R-JSTK-52 station keep commits a killed cook's owned work as one wip commit, parks the station, and the resumed cook starts from it", { timeout: 300_000 }, async (t) => {
  const k = kitchen(t);
  const { allocation, station, head } = await k.killedCook({ [OWNED]: "kept\n" });
  const kept = k.keep({ slice: CARD, allocation, head });
  const commit = kept.data?.result?.commit as string;
  const parked = k.route("line_check", {}).result.stations.find((s: { slice: string }) => s.slice === CARD)?.state;
  k.plan([{ ready: true }, { look: OWNED }, { exit: 0 }]);
  const resumed = k.route("resume_cook", { operation: randomUUID(), slice: CARD, holder: "cook-b", reason: "resume" }).receipt.allocation as string;
  const look = await k.until("the resumed cook's look", () =>
    jsonLines(path.join(k.home, "cook-log", `${resumed}.jsonl`)).find((x) => x.look));
  assert.deepEqual({
    exit: kept.exit, state: kept.data?.result?.state, events: kept.data?.events?.map((e: { kind: string; outcome: string }) => `${e.kind} ${e.outcome}`),
    commits: git(station, "rev-list", `${head}..${commit}`).split("\n"),
    subject: git(station, "log", "-1", "--format=%s", commit), files: git(station, "diff", "--name-only", head, commit), parked,
    look: { head: look.head, text: look.text },
  }, {
    exit: 0, state: "parked", events: ["park parked"],
    commits: [commit],
    subject: `wip: kept after ${allocation} stopped`, files: OWNED, parked: "parked",
    look: { head: commit, text: "kept\n" },
  });
});

test("R-JSTK-52 station keep refuses a killed cook's station that changed a path outside its allocation, naming it and committing nothing", { timeout: 300_000 }, async (t) => {
  const k = kitchen(t);
  const { allocation, station, head } = await k.killedCook({ [OWNED]: "kept\n", [OUTSIDE]: "changed\n" });
  const kept = k.keep({ slice: CARD, allocation, head });
  assert.deepEqual({
    exit: kept.exit, code: kept.errors?.[0]?.code, message: kept.errors?.[0]?.message,
    head: git(station, "rev-parse", "HEAD"), status: git(station, "status", "--porcelain", "--untracked-files=all"),
    state: k.route("line_check", {}).result.stations.find((s: { slice: string }) => s.slice === CARD)?.state,
  }, {
    exit: 3, code: "outside-allocation", message: `Changed paths outside the allocation's paths: ${OUTSIDE}.`,
    head, status: ` M ${OUTSIDE}\n?? ${OWNED}`.trim(), state: "dirty",
  });
});
