import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { station as allocateStation, type Envelope } from "../jstack/cli/jstack.ts";
import { leaseName, tryStationLock, type StationAllocation } from "../jstack/cli/station-lock.ts";
import { EVENTS, SENT } from "../jstack/executive-chef/kitchen.ts";
import { policy } from "../jstack/runtimes/omp/nodeterm-status.ts";
import { checkLogs } from "./checks.ts";
import { openHost, type Grant } from "./host.ts";
import { sessionMetrics } from "./session-run.ts";
import { stationCommit } from "./station-commit.ts";
import { runStation } from "./station-run.ts";
import { openSubscription } from "./subscription.ts";
import { inspectSession, openSession, type SessionRecord } from "./session-store.ts";
import type { Provider } from "./turn.ts";

const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64" };
const bun = realpathSync(process.execPath);
const jstack = fileURLToPath(new URL("../jstack/cli/jstack.ts", import.meta.url));
const hostURL = new URL("./host.ts", import.meta.url).href;
const flags = ["--no-env-file", "--no-install"];

function fixture(t: { after(fn: () => void): void }) {
  const root = realpathSync(mkdtempSync("/private/tmp/chipolata-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  return { root, workspace };
}

function git(cwd: string, ...args: string[]) {
  const out = spawnSync("/usr/bin/git", ["-c", "user.name=Chipolata", "-c", "user.email=spike@example.invalid", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim();
}

function leased(t: { after(fn: () => void): void }, check = ["/usr/bin/grep", "-qx", "main", "file.txt"],
  paths = ["file.txt"], brief = `Owns: ${paths.join(", ")}\n`) {
  const { workspace } = fixture(t);
  git(workspace, "init", "-q", "-b", "main");
  git(workspace, "config", "user.name", "Chipolata");
  git(workspace, "config", "user.email", "spike@example.invalid");
  git(workspace, "config", "core.hooksPath", "/dev/null");
  writeFileSync(join(workspace, "file.txt"), "main\n");
  writeFileSync(join(workspace, "kitchen.config"), '[commit]\nform = "{type}({scope}): {subject}"\ntypes = ["feat", "fix"]\n[[commit.scope]]\nscope = "app"\npaths = ["file.txt"]\n');
  git(workspace, "add", "file.txt", "kitchen.config");
  git(workspace, "commit", "-qm", "base");
  const slice = "CHIP";
  const station = join(workspace, ".stations", slice);
  const cli = (args: string[], cwd = workspace, input?: string, env?: Record<string, string>): Envelope => {
    const out = spawnSync(bun, [...flags, jstack, ...args, "--json"], {
      cwd, input, encoding: "utf8", timeout: 5_000,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", ...env },
    });
    assert.ok(out.stdout, out.stderr || out.error?.message);
    const result: Envelope = JSON.parse(out.stdout);
    assert.equal(result.exit, out.status);
    return result;
  };
  const made = allocateStation("new", { slice, cwd: workspace, holder: "cook-a", card: "CHP-2" });
  assert.equal(made.exit, 0, JSON.stringify(made.errors));
  const leaseFile = join(workspace, ".git", "worktrees", slice, leaseName);
  const briefFile = join(workspace, SENT, `${slice}.md`);
  mkdirSync(join(workspace, SENT), { recursive: true });
  writeFileSync(briefFile, brief);
  function readGrant() {
    const { slice, holder, card, allocationId }: StationAllocation = JSON.parse(readFileSync(leaseFile, "utf8"));
    return { root: workspace, mode: "station-write", slice, holder, card, allocationId, paths, brief, check } as const;
  }
  return { workspace, slice, station, cli, grant: readGrant(), readGrant, leaseFile, briefFile };
}

// The PRD-002 fixture reads the wire rather than importing the producer's event types.
function consume(jsonl: string) {
  if (!jsonl.endsWith("\n")) return { kind: "crashed" };
  let id: string | undefined, previous = 0;
  let assignment: { slice: string; holder: string; card: string; allocationId: string } | undefined;
  let plate: { commit: string; evidence: { check: string; status: number; log: { id: string; bytes: number } } } | undefined;
  let terminal: { status: string; code?: string } | undefined;
  try {
    for (const line of jsonl.slice(0, -1).split("\n")) {
      const event = JSON.parse(line);
      if (event.version !== 1 || !Number.isSafeInteger(event.seq) || event.seq < 1 || typeof event.sessionId !== "string" ||
        (id === undefined ? event.type !== "ready" : event.sessionId !== id || event.seq !== previous + 1))
        return { kind: "crashed" };
      id = event.sessionId;
      previous = event.seq;
      if (event.type === "ready") {
        assignment = event.assignment;
        plate = terminal = undefined;
      } else if (terminal) return { kind: "crashed" };
      else if (event.type === "termination") terminal = event;
      else if (event.type === "plate_ready" && assignment &&
        event.assignment?.slice === assignment.slice && event.assignment?.holder === assignment.holder &&
        event.assignment?.card === assignment.card && event.assignment?.allocationId === assignment.allocationId &&
        typeof event.commit === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(event.commit) &&
        /^[0-9a-f]{64}$/.test(event.evidence?.check) && event.evidence?.status === 0 &&
        /^[0-9a-f-]{36}$/.test(event.evidence?.log?.id) &&
        Number.isSafeInteger(event.evidence?.log?.bytes) && event.evidence.log.bytes >= 0)
        plate = { commit: event.commit, evidence: event.evidence };
    }
  } catch { return { kind: "crashed" }; }
  if (terminal?.status === "completed")
    return plate ? { kind: "plate", assignment, ...plate } : { kind: "clean" };
  if (terminal?.status === "blocked" || terminal?.status === "cancelled" || terminal?.status === "failed")
    return { kind: terminal.status, code: terminal.code };
  return { kind: "crashed" };
}

function replay(directory: string, events: readonly SessionRecord[]) {
  const id = events[0]?.sessionId;
  assert.ok(id);
  const wire = readFileSync(join(directory, `${id}.jsonl`), "utf8");
  assert.equal(wire, events.map(event => `${JSON.stringify(event)}\n`).join(""));
  assert.deepEqual(inspectSession(directory, id).events, events);
  return consume(wire);
}

test("confined edits preserve executable bits and refuse stale, oversized or out-of-scope changes", mac, (t) => {
  const { workspace } = fixture(t);
  const file = join(workspace, "a.ts");
  writeFileSync(file, "one\n");
  chmodSync(file, 0o755);
  writeFileSync(join(workspace, "AGENTS.md"), "policy\n");
  writeFileSync(join(workspace, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
  writeFileSync(join(workspace, "preload.ts"), "process.exit(86);\n");
  const host = openHost({ root: workspace, mode: "workspace-write" });
  const first = host.read("a.ts");
  assert.equal(first.text, "one\n");
  host.write("a.ts", "two\n", first.snapshot);
  assert.equal(statSync(file).mode & 0o777, 0o755);
  assert.throws(() => host.write("a.ts", "stale\n", first.snapshot), /stale file snapshot/i);
  assert.throws(() => host.write("../escape", "x", null), /protected or invalid/i);
  assert.throws(() => host.write("AGENTS.md", "x", null), /protected or invalid/i);
  assert.throws(() => host.write("large", "x".repeat(1024 * 1024 + 1), null), /exceeds/);
  assert.equal(readFileSync(file, "utf8"), "two\n");
  host.write("new.ts", "new\n", null);
  assert.throws(() => host.write("new.ts", "overwrite\n", null), /stale file snapshot/i);
  assert.equal(host.read("new.ts").text, "new\n");
});

test("even a read-only command cannot read host secrets or write back to the project", mac, async (t) => {
  const { root, workspace } = fixture(t);
  const secret = join(root, "credential");
  writeFileSync(secret, "fixture token");
  writeFileSync(join(workspace, ".ENV.local"), "another token");
  const profile = join(workspace, ".chipolata-codex");
  mkdirSync(profile);
  writeFileSync(join(profile, "auth.json"), "fixture subscription token");
  writeFileSync(join(workspace, "file.txt"), "original");
  symlinkSync(secret, join(workspace, "alias"));
  const host = openHost({ root: workspace, mode: "read-only" });
  assert.throws(() => host.write("file.txt", "no", null), /read-only/);
  assert.throws(() => host.read("alias"), /linked path/);
  assert.throws(() => host.read(".chipolata-codex/auth.json"), /protected/iu);
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "synthetic-fixture-key";
  try {
    const env = await host.run(["/usr/bin/env"]);
    assert.equal(env.status, 0, env.stderr);
    assert.doesNotMatch(env.stdout, /OPENAI_API_KEY=|SSH_AUTH_SOCK=|GIT_CONFIG_COUNT=/);
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
  const normal = await host.run(["/bin/bash", "-c", 'printf ok >"$TMPDIR/check" && /bin/cat "$TMPDIR/check"']);
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal(normal.stdout, "ok");
  for (const path of [secret, "alias", ".ENV.local", ".chipolata-codex/auth.json", `/System/Volumes/Data${secret}`]) {
    const result = await host.run(["/bin/cat", path]);
    assert.notEqual(result.status, 0, path);
    assert.equal(result.stdout, "", path);
  }
  const attempted = await host.run(["/bin/bash", "-c", '/bin/bash -c "printf changed > file.txt"; /bin/ln file.txt "$TMPDIR/alias" && printf changed > "$TMPDIR/alias"']);
  assert.notEqual(attempted.status, 0);
  assert.equal(readFileSync(join(workspace, "file.txt"), "utf8"), "original");
});

test("admission refuses a hard link already present in the project", mac, (t) => {
  const { root, workspace } = fixture(t);
  writeFileSync(join(root, "secret"), "fixture only");
  const nested = join(workspace, "nested", ".stations");
  mkdirSync(nested, { recursive: true });
  linkSync(join(root, "secret"), join(nested, "link"));
  assert.throws(() => openHost({ root: workspace, mode: "read-only" }), /hard-linked file/i);
});

test("bare Git object stores stay inaccessible without blocking workspace admission", mac, async (t) => {
  const { root, workspace } = fixture(t);
  const store = ".scratch/test/submodule/sub.Git";
  mkdirSync(join(workspace, store, "objects"), { recursive: true });
  writeFileSync(join(root, "object"), "fixture Git object");
  writeFileSync(join(workspace, "file.txt"), "source");
  const object = `${store}/objects/object`;
  linkSync(join(root, "object"), join(workspace, object));
  const host = openHost({ root: workspace, mode: "read-only" });
  assert.equal(host.read("file.txt").text, "source");
  assert.throws(() => host.read(object), /protected or invalid workspace path/i);
  const result = await host.run(["/bin/cat", object]);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
});

test("a real package script can build to scratch but not modify source or trusted state", mac, async (t) => {
  const { root, workspace } = fixture(t);
  const policy = join(root, "policy");
  writeFileSync(policy, "original");
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ scripts: { check: "bun --no-install --no-env-file check.ts" } }));
  writeFileSync(join(workspace, "check.ts"), `import { writeFileSync } from "node:fs";\nfor (const path of [${JSON.stringify(policy)}, "check.ts"]) { try { writeFileSync(path, "changed"); process.exit(78); } catch (e) { if (!["EACCES", "EPERM"].includes(e.code)) throw e; } }\nwriteFileSync(process.env.TMPDIR + "/ok", "ok"); console.log("checked");\n`);
  const host = openHost({ root: workspace, mode: "workspace-write" });
  const result = await host.run([bun, ...flags, "run", "--shell=bun", "check"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "checked\n");
  assert.equal(readFileSync(policy, "utf8"), "original");
});

test("MCH001 launch boundary: loopback TCP and Unix socket connections cannot reach functioning servers", mac, async (t) => {
  const { workspace } = fixture(t);
  const host = openHost({ root: workspace, mode: "read-only" });
  for (const opts of [{ host: "127.0.0.1", port: 0 }, { path: join(workspace, "fixture.sock") }]) {
    const server = createServer((client) => client.end());
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    server.once("error", reject).listen(opts, resolve);
    await promise;
    try {
      const address = server.address();
      assert.ok(address);
      const endpoint = typeof address === "string" ? { path: address } : { host: address.address, port: address.port };
      const source = `import { connect } from "node:net";
const s = connect(${JSON.stringify(endpoint)});
s.once("connect", () => { console.log("connected"); s.destroy(); });
s.once("error", (err) => { console.log("connect denied: " + err.code); process.exitCode = 77; });`;
      const argv = [bun, ...flags, "-e", source];
      const control = spawnSync(bun, argv.slice(1), { encoding: "utf8", timeout: 1_000 });
      assert.equal(control.stdout, "connected\n", control.stderr);
      const denied = await host.run(argv);
      assert.equal(denied.status, 77, denied.stderr);
      assert.match(denied.stdout, /^connect denied: (?:EACCES|EPERM|ECONNREFUSED)\n$/);
    } finally {
      server.close();
    }
  }
});

test("launcher refusal leaves the command's sentinel untouched", mac, (t) => {
  const { workspace } = fixture(t);
  const marker = join(workspace, "ran");
  const outer = ["-p", '(version 1) (allow default) (deny network*) (deny process-exec (literal "/usr/bin/sandbox-exec"))'];
  const cmd = ["/usr/bin/touch", marker];
  const control = spawnSync("/usr/bin/sandbox-exec", [...outer, ...cmd], { encoding: "utf8", timeout: 3_000 });
  assert.equal(control.status, 0, control.stderr);
  assert.ok(existsSync(marker));
  rmSync(marker);
  const driver = `import { openHost } from ${JSON.stringify(hostURL)}; const host = openHost(${JSON.stringify({ root: workspace, mode: "read-only" })}); console.log("host ready"); try { await host.run(${JSON.stringify(cmd)}); } catch (e) { console.error(JSON.stringify(e)); process.exitCode = 1; }`;
  const denied = spawnSync("/usr/bin/sandbox-exec", [...outer, bun, ...flags, "-e", driver], { encoding: "utf8", timeout: 3_000 });
  assert.equal(denied.stdout, "host ready\n", denied.stderr);
  assert.notEqual(denied.status, 0);
  const refusal = JSON.parse(denied.stderr);
  assert.equal(refusal.code, "sandbox-unavailable");
  assert.match(refusal.next, /Do not run the command unrestricted/);
  assert.equal(existsSync(marker), false);
});

test("jstack refuses reclaim while a real confined command is still running", mac, async (t) => {
  const check = ["/bin/cat", "hold"];
  const { workspace, slice, station, cli, grant, readGrant } = leased(t, check);
  const host = openHost(grant);
  assert.throws(() => openHost({ ...grant, holder: "someone-else" }), /lease no longer belongs to/);
  assert.throws(() => openHost({ root: station, mode: "workspace-write" }), /station requires a station grant/);
  const { snapshot } = host.read("file.txt");
  host.write("file.txt", "plate\n", snapshot);
  assert.equal(readFileSync(join(workspace, "file.txt"), "utf8"), "main\n");
  await assert.rejects(host.run(["/bin/cat", ".git"]), { code: "check-not-approved" });

  const fifo = join(station, "hold");
  assert.equal(spawnSync("/usr/bin/mkfifo", [fifo]).status, 0);
  const source = `import { openHost } from ${JSON.stringify(hostURL)}; const out = await openHost(${JSON.stringify(grant)}).run(["/bin/cat", "hold"]); if (out.status) throw Error(out.stderr);`;
  const work = spawn(bun, [...flags, "-e", source], { stdio: ["ignore", "ignore", "pipe"], timeout: 9_000 });
  const gate = spawn("/bin/bash", ["-c", 'exec 3> \"$1\"; printf \"ready\\n\"; /bin/cat >&3', "hold", fifo], { stdio: ["pipe", "pipe", "pipe"], timeout: 8_000 });
  const worked = once(work, "close");
  const released = once(gate, "close");
  let stderr = "";
  work.stderr.on("data", (s) => { stderr += s; });
  try {
    const [ready] = await Promise.race([once(gate.stdout, "data"), released, worked]);
    assert.equal(String(ready).trim(), "ready", stderr);
    for (const args of [["reclaim", slice], ["new", slice, "--holder", "cook-b"], ["land", slice], ["done", slice]]) {
      assert.equal(cli(["station", ...args]).errors[0]?.code, "station-busy", args[0]);
    }
    assert.throws(() => host.write("file.txt", "conflict\n", snapshot), /busy/);
  } finally {
    gate.stdin.end();
    await released;
    await worked;
  }
  assert.equal((await worked)[0], 0, stderr);
  assert.equal(cli(["station", "reclaim", slice]).exit, 0);
  assert.equal(cli(["station", "new", slice, "--holder", "cook-b"]).exit, 0);
  await assert.rejects(host.run(["/usr/bin/true"]), /lease no longer belongs to/);
  assert.throws(() => host.write("file.txt", "old\n", snapshot), /lease no longer belongs to/);
  const next = readGrant();
  assert.notEqual(next.allocationId, grant.allocationId);
  assert.equal(openHost(next).read("file.txt").text, "plate\n");
});

test("MCH001 protected hand-in: refused for a red commit, invalid evidence or revoked authority", mac, async (t) => {
  const check = ["/bin/sh", "-c", '/usr/bin/grep -qx ready file.txt || { echo private-red-output >&2; exit 1; }'];
  const { workspace, slice, station, cli, grant, readGrant } = leased(t, check);
  const hooks = fileURLToPath(new URL("../jstack/git-hooks", import.meta.url));
  git(workspace, "config", "core.hooksPath", hooks);
  const passDir = join(workspace, EVENTS);
  mkdirSync(passDir);
  const passFile = join(passDir, `${slice}.json`);
  const main = git(workspace, "rev-parse", "main");
  const directory = join(workspace, "sessions");
  function logStore(assignment: StationAllocation) {
    const journal = openSession({ directory, workspace: station, grantIdentity: "protected-hand-in-fixture", assignment });
    t.after(() => journal.close());
    return { directory, sessionId: journal.id };
  }
  const commit = (message: string) => cli(["commit", "apply", "--plan", "-"], station, JSON.stringify({ commits: [{ message, paths: ["file.txt"] }] }), {
    COOK_SLICE: slice, COOK_ORCH: join(workspace, ".scratch/orchestration"),
  });
  const host = openHost(grant);
  const store = logStore(grant);
  host.write("file.txt", "red\n", host.read("file.txt").snapshot);
  const refused = commit("fix(app): restores UNKNOWN-991");
  assert.equal(refused.errors[0]?.code, "commit-refused");
  assert.match(JSON.stringify(refused), /no requirement ID/);
  assert.equal(git(station, "rev-parse", "HEAD"), main);
  const red = commit("feat(app): red candidate");
  assert.equal(red.exit, 0, JSON.stringify(red.errors));
  const redHead = git(station, "rev-parse", "HEAD");
  host.write("file.txt", "ready\n", host.read("file.txt").snapshot);
  assert.equal((await host.run(check)).status, 0, "the dirty working tree would pass");
  await assert.rejects(host.handIn(redHead, store), error => error instanceof Error &&
    /Hand-in check failed/.test(error.message) && !error.message.includes("private-red-output"));
  await assert.rejects(host.handIn(main, store), /not the current station head/);
  await assert.rejects(host.handIn("pass", store), /full commit ID/);
  assert.throws(() => openHost({ root: workspace, mode: "workspace-write" }).write(`${EVENTS}/${slice}.json`, '{"result":"pass"}', null), { code: "file-refused" });
  assert.equal(existsSync(passFile), false);

  const green = commit("feat(app): ready candidate");
  assert.equal(green.exit, 0, JSON.stringify(green.errors));
  const greenHead = git(station, "rev-parse", "HEAD");
  assert.equal(cli(["station", "reclaim", slice]).exit, 0);
  assert.equal(cli(["station", "new", slice, "--holder", "cook-b"]).exit, 0);
  await assert.rejects(host.handIn(greenHead, store), /lease no longer belongs to/);
  assert.equal(existsSync(passFile), false);
  const nextGrant = readGrant();
  const next = openHost(nextGrant);
  const nextStore = logStore(nextGrant);
  await assert.rejects(next.handIn(greenHead, store), { code: "log-unavailable" });
  await assert.rejects(next.handIn(greenHead, { directory, sessionId: randomUUID() }), { code: "log-unavailable" });
  await assert.rejects(next.handIn(greenHead, nextStore, AbortSignal.abort()), { code: "hand-in-cancelled" });
  assert.equal(existsSync(passFile), false);
  const pass = await next.handIn(greenHead, nextStore);
  assert.deepEqual(JSON.parse(readFileSync(passFile, "utf8")), pass);
  assert.equal(pass.commit, greenHead);
  assert.equal(policy("cook", true, "fixture", { kind: "shutdown", slice, pass })?.outcome?.status, "succeeded");
  assert.equal(git(workspace, "rev-parse", "main"), main);
  await assert.rejects(next.handIn(greenHead, nextStore), /EEXIST/);
  assert.deepEqual(JSON.parse(readFileSync(passFile, "utf8")), pass);
});

test("MCH001 machine contract: the JSONL consumer distinguishes a clean turn from a crash or torn tail", mac, t => {
  const { workspace, root } = fixture(t);
  const directory = join(root, "sessions");
  const run = (end: "clean" | "crash", id?: string) => spawnSync(bun, [...flags, "--eval", `
    import { writeSync } from "node:fs";
    import { fileViews } from ${JSON.stringify(new URL("./files.ts", import.meta.url).href)};
    import { openHost } from ${JSON.stringify(hostURL)};
    import { sessionRun } from ${JSON.stringify(new URL("./session-run.ts", import.meta.url).href)};
    import { openSession } from ${JSON.stringify(new URL("./session-store.ts", import.meta.url).href)};
    import { codingSession } from ${JSON.stringify(new URL("./turn.ts", import.meta.url).href)};
    const workspace = ${JSON.stringify(workspace)};
    const journal = openSession({ workspace, directory: ${JSON.stringify(directory)}, grantIdentity: "fixture-read-only",
      id: ${JSON.stringify(id)} });
    const session = sessionRun(journal, event => writeSync(1, JSON.stringify(event) + "\\n"));
    const ask = codingSession(async ({ onText }) => onText("Model turn completed."), fileViews(openHost({ root: workspace, mode: "read-only" })), { write: false });
    const signal = new AbortController().signal;
    await session.run(signal, async () => {
      await session.turn(ask, "Read-only request", signal, { text() {}, tool() {}, usage() {} });
      if (${JSON.stringify(end)} === "crash") process.kill(process.pid, "SIGKILL");
    });
    journal.close();
  `], { encoding: "utf8", timeout: 5_000 });
  const clean = run("clean");
  assert.equal(clean.status, 0, clean.stderr || clean.error?.message);
  assert.deepEqual(consume(clean.stdout), { kind: "clean" });
  const { sessionId } = JSON.parse(clean.stdout.split("\n", 1)[0]!);
  const crashed = run("crash", sessionId);
  assert.equal(crashed.signal, "SIGKILL", crashed.stderr || crashed.error?.message);
  const last = JSON.parse(crashed.stdout.trimEnd().split("\n").at(-1)!);
  assert.equal(last.type, "outcome");
  assert.equal(last.status, "completed");
  assert.deepEqual(consume(crashed.stdout), { kind: "crashed" });
  const saved = readFileSync(join(directory, `${sessionId}.jsonl`), "utf8");
  assert.equal(saved, clean.stdout + crashed.stdout);
  assert.deepEqual(consume(saved), { kind: "crashed" });
  assert.deepEqual(consume(saved.slice(0, -2)), { kind: "crashed" });
});

test("MCH001 protected hand-in: accepted; MCH001 machine contract reports the exact checked plate", { ...mac, timeout: 55_000 }, async t => {
  const check = ["/bin/bash", "-c", `
    /usr/bin/grep -qx ready file.txt || exit 1
    if [ -e .working-copy-fixture ]; then
      echo private-working-stdout
      echo private-working-stderr >&2
    else
      echo private-commit-stdout
      echo private-commit-stderr >&2
    fi
  `];
  const { workspace, slice, station, cli, grant } = leased(t, check);
  writeFileSync(join(station, ".working-copy-fixture"), "");
  const directory = mkdtempSync("/private/tmp/chipolata-station-sessions-");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const hooks = fileURLToPath(new URL("../jstack/git-hooks", import.meta.url));
  git(workspace, "config", "core.hooksPath", hooks);
  const base = git(workspace, "rev-parse", "main");
  const active = new AbortController();
  const scripted: Provider = async ({ onTool, onText }) => {
    const page = JSON.parse((await onTool("read_file", { path: "file.txt", first: 1, last: 1 })).text);
    const edit = await onTool("edit_file", { path: "file.txt", tag: page.tag, first: 1, last: 1, insert: false, replacement: "ready" });
    assert.equal(edit.success, true, edit.text);
    assert.equal(JSON.parse((await onTool("run_check", {})).text).status, 0);
    onText("Verification: passed");
  };
  const live = process.env.CHIPOLATA_LIVE_STATION === "1" ? await openSubscription(station) : undefined;
  try {
    await live?.login(active.signal);
    const events: SessionRecord[] = [];
    const pass = await runStation({
      grant, provider: live?.turn ?? scripted, directory, signal: active.signal, maxTokens: 30_000,
      prompt: "Set the single line in file.txt to ready, using the file edit tool. Run the authorised run_check afterwards. Do not edit any other file.",
      sink: { text() {}, tool() {}, usage() {} }, emit: event => events.push(event),
      commit() {
        const result = cli(["commit", "apply", "--plan", "-"], station,
          JSON.stringify({ commits: [{ message: "feat(app): mark station ready", paths: ["file.txt"] }] }),
          { COOK_SLICE: slice, COOK_ORCH: join(workspace, ".scratch/orchestration") });
        assert.equal(result.exit, 0, JSON.stringify(result.errors));
        return git(station, "rev-parse", "HEAD");
      },
    });
    assert.equal(readFileSync(join(station, "file.txt"), "utf8"), "ready\n");
    assert.equal(git(workspace, "rev-parse", "main"), base);
    assert.equal(readFileSync(join(workspace, "file.txt"), "utf8"), "main\n");
    const durablePass = JSON.parse(readFileSync(join(workspace, EVENTS, `${slice}.json`), "utf8"));
    assert.deepEqual(durablePass, pass);
    assert.equal(policy("cook", true, "fixture", { kind: "shutdown", slice, pass: durablePass })?.outcome?.status, "succeeded");
    assert.equal(pass.commit, git(station, "rev-parse", "HEAD"));
    assert.equal(pass.card, grant.card);
    assert.equal(pass.allocationId, grant.allocationId);
    assert.equal(pass.check, createHash("sha256").update(JSON.stringify(check)).digest("hex"));
    const workingCheck = events.find(event => event.type === "tool" && event.name === "run_check");
    assert.ok(workingCheck?.type === "tool" && workingCheck.log);
    const { sessionId, ...log } = pass.log;
    assert.equal(sessionId, workingCheck.sessionId);
    assert.notEqual(log.id, workingCheck.log.id);
    const logs = checkLogs(directory, sessionId);
    assert.deepEqual(logs.read(workingCheck.log.id, "stdout", 1, 1).lines, ["private-working-stdout"]);
    assert.deepEqual(logs.read(workingCheck.log.id, "stderr", 1, 1).lines, ["private-working-stderr"]);
    assert.deepEqual(logs.read(log.id, "stdout", 1, 1).lines, ["private-commit-stdout"]);
    assert.deepEqual(logs.read(log.id, "stderr", 1, 1).lines, ["private-commit-stderr"]);
    assert.doesNotMatch(JSON.stringify({ events, durablePass }), /private-(working|commit)-(stdout|stderr)/);
    assert.deepEqual(replay(directory, events), { kind: "plate",
      assignment: { slice, holder: grant.holder, card: grant.card, allocationId: grant.allocationId },
      commit: pass.commit, evidence: { check: pass.check, status: 0, log } });
    if (live) {
      const metrics = sessionMetrics(events);
      assert.ok(metrics.reportedTokens > 0 && metrics.verifiedTasks === 1, JSON.stringify(metrics));
      process.stdout.write(`Live Codex plate accepted: ${pass.commit}; main unchanged. ${metrics.tokensPerVerifiedTask} reported tokens per verified task.\n`);
    }
  } finally { await live?.close(); }
});

test("MCH001 protected hand-in: refused when exact-commit output cannot be retained; MCH001 machine contract reports the block", mac, async t => {
  const { workspace, station, slice, cli, grant } = leased(t, ["/bin/sh", "-c", "printf private-check-output"]);
  const directory = join(workspace, "sessions");
  const base = git(workspace, "rev-parse", "main");
  const events: SessionRecord[] = [];
  await assert.rejects(runStation({
    grant, directory, signal: new AbortController().signal, maxTokens: 30_000,
    prompt: "Edit the station and run its check.", sink: { text() {}, tool() {}, usage() {} },
    emit(event) {
      events.push(event);
      if (event.type === "outcome" && event.verification === "passed")
        chmodSync(join(directory, `${event.sessionId}.logs`), 0o755);
    },
    async provider({ onTool }) {
      const page = JSON.parse((await onTool("read_file", { path: "file.txt", first: 1, last: 1 })).text);
      const edit = await onTool("edit_file", { path: "file.txt", tag: page.tag, first: 1, last: 1, insert: false, replacement: "ready" });
      assert.equal(edit.success, true, edit.text);
      assert.equal(JSON.parse((await onTool("run_check", {})).text).status, 0);
    },
    commit() {
      const result = cli(["commit", "apply", "--plan", "-"], station,
        JSON.stringify({ commits: [{ message: "feat(app): mark station ready", paths: ["file.txt"] }] }),
        { COOK_SLICE: slice, COOK_ORCH: join(workspace, ".scratch/orchestration") });
      assert.equal(result.exit, 0, JSON.stringify(result.errors));
      return git(station, "rev-parse", "HEAD");
    },
  }), { code: "log-unavailable" });
  const finalising = events.find(event => event.type === "mutation-start" && event.name === "station-finalize");
  assert.ok(finalising?.type === "mutation-start");
  assert.equal(inspectSession(directory, finalising.sessionId).pendingMutation, finalising.id);
  assert.notEqual(git(station, "rev-parse", "HEAD"), base);
  assert.equal(git(workspace, "rev-parse", "main"), base);
  assert.deepEqual(replay(directory, events), { kind: "blocked", code: "log-unavailable" });
  assert.equal(events.some(event => event.type === "plate_ready"), false);
  assert.equal(existsSync(join(workspace, EVENTS, `${slice}.json`)), false);
});

test("a scoped station check plates a text edit despite an oversized unrelated file", mac, async t => {
  const { workspace, slice, station, cli, grant } = leased(t, ["/usr/bin/grep", "-qx", "ready", "file.txt"],
    ["file.txt"], "Owns: file.txt\nCheck inputs: file.txt\n");
  const generated = join(station, "generated");
  writeFileSync(generated, "");
  truncateSync(generated, 64 * 1024 * 1024 + 1);
  const base = git(workspace, "rev-parse", "main");
  const pass = await runStation({
    grant, checkInputs: ["file.txt"], directory: join(workspace, "sessions"), signal: new AbortController().signal,
    prompt: "Update the text and run the assigned check.", sink: { text() {}, tool() {}, usage() {} },
    async provider({ onTool }) {
      const page = JSON.parse((await onTool("read_file", { path: "file.txt", first: 1, last: 1 })).text);
      const edit = await onTool("edit_file", { path: "file.txt", tag: page.tag, first: 1, last: 1, insert: false, replacement: "ready" });
      assert.equal(edit.success, true, edit.text);
      assert.equal(JSON.parse((await onTool("run_check", {})).text).status, 0);
    },
    commit() {
      const result = cli(["commit", "apply", "--plan", "-"], station,
        JSON.stringify({ commits: [{ message: "fix(app): update the text", paths: ["file.txt"] }] }),
        { COOK_SLICE: slice, COOK_ORCH: join(workspace, ".scratch/orchestration") });
      assert.equal(result.exit, 0, JSON.stringify(result.errors));
      return git(station, "rev-parse", "HEAD");
    },
  });
  assert.equal(git(station, "show", `${pass.commit}:file.txt`), "ready");
  assert.equal(git(station, "ls-tree", "--name-only", pass.commit, "--", "generated"), "");
  assert.equal(git(workspace, "rev-parse", "main"), base);
  assert.deepEqual(JSON.parse(readFileSync(join(workspace, EVENTS, `${slice}.json`), "utf8")), pass);
});

test("a protected station check input refuses before the provider starts", mac, async t => {
  const { workspace, grant } = leased(t, undefined, ["file.txt"], "Owns: file.txt\nCheck inputs: .git\n");
  await assert.rejects(runStation({
    grant, checkInputs: [".git"], directory: join(workspace, "sessions"), signal: new AbortController().signal,
    prompt: "Run the assigned check.", sink: { text() {}, tool() {}, usage() {} },
    async provider() { assert.fail("Invalid check inputs must not start the provider"); },
    commit() { assert.fail("Invalid check inputs must not be committed"); },
  }), /Protected or invalid workspace path: \.git/);
});

for (const scope of ["default", "scoped"] as const) test(`a ${scope} station check refuses a changed input before commit`, mac, async t => {
  const checkInputs = scope === "scoped" ? ["file.txt"] : undefined;
  const { workspace, slice, station, grant } = leased(t, undefined, ["file.txt"],
    checkInputs ? "Owns: file.txt\nCheck inputs: file.txt\n" : undefined);
  const directory = join(workspace, "sessions");
  const base = git(workspace, "rev-parse", "main");
  const events: SessionRecord[] = [];
  await assert.rejects(runStation({
    grant, checkInputs, directory, signal: new AbortController().signal, maxTokens: 30_000,
    prompt: "Run the assigned check.", sink: { text() {}, tool() {}, usage() {} },
    emit(event) {
      events.push(event);
      if (event.type === "outcome" && event.verification === "passed")
        writeFileSync(join(station, "file.txt"), "changed by another editor\n");
    },
    async provider({ onTool }) {
      assert.equal(JSON.parse((await onTool("run_check", {})).text).status, 0);
    },
    commit() { assert.fail("The unverified working tree must not be committed"); },
  }), /no longer matches its approved check/);
  assert.deepEqual(replay(directory, events), { kind: "blocked", code: "station-unverified" });
  assert.equal(events.some(event => event.type === "plate_ready"), false);
  assert.equal(existsSync(join(workspace, EVENTS, `${slice}.json`)), false);
  assert.equal(git(station, "rev-parse", "HEAD"), base);
  assert.equal(git(workspace, "rev-parse", "main"), base);
});

test("cancelling a green station cannot commit or emit a plate", mac, async t => {
  const { workspace, slice, station, grant } = leased(t);
  const directory = join(workspace, "sessions");
  const base = git(workspace, "rev-parse", "main");
  const active = new AbortController();
  const events: SessionRecord[] = [];
  await assert.rejects(runStation({
    grant, directory, signal: active.signal, maxTokens: 30_000,
    prompt: "Run the assigned check.", sink: { text() {}, tool() {}, usage() {} }, emit: event => events.push(event),
    async provider({ onTool }) {
      assert.equal(JSON.parse((await onTool("run_check", {})).text).status, 0);
      active.abort();
    },
    commit() { assert.fail("A cancelled station must not be committed"); },
  }), { name: "AbortError" });
  assert.deepEqual(replay(directory, events), { kind: "cancelled", code: "session-cancelled" });
  assert.equal(events.some(event => event.type === "plate_ready"), false);
  assert.equal(existsSync(join(workspace, EVENTS, `${slice}.json`)), false);
  assert.equal(git(station, "rev-parse", "HEAD"), base);
  assert.equal(git(workspace, "rev-parse", "main"), base);
});

test("MCH001 station authority: lease binds Card and allocation, not heartbeat", mac, t => {
  const { slice, cli, grant, readGrant, leaseFile } = leased(t);
  assert.match(grant.allocationId, /^[a-f0-9-]{36}$/);
  assert.equal(grant.card, "CHP-2");
  const host = openHost(grant);
  assert.equal(cli(["station", "lease", slice, "--holder", grant.holder]).exit, 0);
  assert.equal(readGrant().allocationId, grant.allocationId);
  assert.equal(host.read("file.txt").text, "main\n");
  assert.throws(() => openHost({ ...grant, allocationId: "" }), /allocation ID/);
  assert.throws(() => openHost({ ...grant, card: "CHP-1" }), /lease no longer belongs to/);
  const { allocationId: _, ...legacy } = JSON.parse(readFileSync(leaseFile, "utf8"));
  writeFileSync(leaseFile, JSON.stringify(legacy));
  assert.throws(() => openHost(grant), /lease no longer belongs to/);
});

test("MCH001 station authority: ownership uses the Git gate's exact file and directory examples", mac, t => {
  const paths = ["notes.md", "allowed/"];
  const { station, grant } = leased(t, undefined, paths, "Owns: notes.md, allowed/ (the fixtures). Changes stay there.\n");
  mkdirSync(join(station, "allowed"));
  writeFileSync(join(station, "notes.md"), "before\n");
  writeFileSync(join(station, "allowed-other.md"), "sibling\n");
  const host = openHost(grant);
  host.write("notes.md", "after\n", host.read("notes.md").snapshot);
  host.write("allowed/check.md", "clean\n", null);
  assert.equal(host.read("notes.md").text, "after\n");
  assert.equal(host.read("allowed/check.md").text, "clean\n");
  for (const path of ["allowed-other.md", "notes.md/child", "allowed-sibling/new.md"])
    assert.throws(() => host.write(path, "denied\n", null), { code: "write-out-of-scope" });
  assert.equal(host.read("allowed-other.md").text, "sibling\n");
  assert.throws(() => host.write("allowed/AGENTS.md", "denied\n", null), /Protected or invalid/);
  assert.equal(existsSync(join(station, "allowed/AGENTS.md")), false);
});

test("MCH001 station authority: alias cannot redirect an owned save", mac, t => {
  const { station, grant } = leased(t, undefined, ["allowed/"]);
  mkdirSync(join(station, "allowed"));
  writeFileSync(join(station, "allowed/Keep.txt"), "keep\n");
  symlinkSync("../file.txt", join(station, "allowed/link.txt"));
  const host = openHost(grant);
  assert.throws(() => host.write("allowed/link.txt", "denied\n", null), /linked path/);
  assert.equal(host.read("file.txt").text, "main\n");
  const alias = join(station, "allowed/keep.txt");
  if (existsSync(alias)) assert.throws(() => host.write("allowed/keep.txt", "denied\n", null), /Aliased workspace path/);
  assert.equal(host.read("allowed/Keep.txt").text, "keep\n");
});

test("MCH001 station authority: policy never runs a substitute for the approved check", mac, async t => {
  const { grant, briefFile, station } = leased(t);
  assert.throws(() => openHost({ ...grant, check: [] }), /approved station check/);
  assert.throws(() => openHost({ ...grant, check: ["/usr/bin/nonexistent-chipolata-check"] }), /check executable is unavailable/);
  assert.throws(() => openHost({ ...grant, paths: ["other.txt"] }), /assigned brief's Owns list/);
  const check = [...grant.check];
  const host = openHost({ ...grant, check });
  check.splice(0, check.length, "/usr/bin/true");
  await assert.rejects(host.run(check), { code: "check-not-approved" });
  assert.equal((await host.run(grant.check)).status, 0);
  const { snapshot } = host.read("file.txt");
  writeFileSync(briefFile, "Owns: other.txt\n");
  assert.throws(() => host.write("file.txt", "denied\n", snapshot), /assigned station brief has changed/);
  await assert.rejects(host.handIn("0".repeat(40), { directory: grant.root, sessionId: randomUUID() }), /assigned station brief has changed/);
  assert.equal(readFileSync(join(station, "file.txt"), "utf8"), "main\n");
});

test("MCH001 station authority: revocation at the trusted commit seam blocks stale work", mac, async t => {
  const { workspace, slice, station, cli, grant, readGrant, leaseFile } = leased(t);
  const oldHost = openHost(grant);
  const snapshot = oldHost.read("file.txt").snapshot;
  const base = git(station, "rev-parse", "HEAD");
  await assert.rejects(runStation({
    grant, directory: join(workspace, "sessions"), signal: new AbortController().signal, maxTokens: 30_000,
    prompt: "Run the assigned check.", sink: { text() {}, tool() {}, usage() {} },
    emit(event) {
      if (event.type !== "mutation-start" || event.name !== "station-finalize") return;
      const release = tryStationLock(workspace, slice);
      assert.ok(release);
      try {
        const old = JSON.parse(readFileSync(leaseFile, "utf8"));
        writeFileSync(leaseFile, JSON.stringify({ ...old, allocationId: randomUUID() }));
      } finally { release(); }
    },
    async provider({ onTool }) {
      assert.equal(JSON.parse((await onTool("run_check", {})).text).status, 0);
    },
    commit() { assert.fail("The superseded allocation must not commit"); },
  }), /lease no longer belongs to/);
  assert.throws(() => oldHost.write("file.txt", "denied\n", snapshot), /lease no longer belongs to/);
  assert.equal(openHost(readGrant()).read("file.txt").text, "main\n");
  assert.equal(git(station, "rev-parse", "HEAD"), base);
  assert.equal(existsSync(join(workspace, EVENTS, `${slice}.json`)), false);
  assert.equal(cli(["station", "reclaim", slice]).exit, 0);
  assert.equal(cli(["station", "new", slice, "--holder", grant.holder]).errors[0]?.code, "reclaimed-holder");
});

const tools = fileURLToPath(new URL("../jstack", import.meta.url));
const nativeDir = resolve(process.env.JSTACK_NATIVE_DIR ?? fileURLToPath(new URL("../.scratch/jstack-bin", import.meta.url)));

function commitFixture(t: TestContext, name = "file.txt", linkedPolicy = false) {
  const temp = mkdtempSync("/private/tmp/chipolata-commit-test-");
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = realpathSync(temp), slice = "CHIP", work = join(root, ".stations", slice);
  const home = join(root, "fixture-home");
  mkdirSync(home);
  const git = (cwd: string, ...args: string[]) => execFileSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd, env: { PATH: "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8",
  }).trim();
  git(root, "init", "-q", "--template=", "-b", "main");
  git(root, "config", "user.name", "Offline Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  const put = (base: string, path: string, text: string, mode?: number) => {
    const file = join(base, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { mode });
  };
  for (const path of ["git-hooks/pre-commit", "git-hooks/prepare-commit-msg", "git-hooks/commit-msg", "git-hooks/post-commit", "git-hooks/_gate", "git-hooks/_chain", "hooks/_native"]) {
    const dest = join(root, "jstack", path);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(tools, path), dest);
  }
  put(root, name, "before\n");
  put(root, "unowned.txt", "unowned before\n");
  put(root, "kitchen.config", '[commit]\nform = "{type}({scope}): {subject}"\ntypes = ["feat"]\n[[commit.scope]]\nscope = "app"\npaths = ["*"]\n');
  if (linkedPolicy) put(root, ".gitignore", "/kitchen.config\n");
  git(root, "add", "--", name, "unowned.txt", linkedPolicy ? ".gitignore" : "kitchen.config", "jstack");
  git(root, "commit", "-qm", "base");
  const head = git(root, "rev-parse", "HEAD");
  git(root, "worktree", "add", "-q", "-b", `slice/${slice}`, work);
  if (linkedPolicy) symlinkSync(join(root, "kitchen.config"), join(work, "kitchen.config"));
  git(root, "config", "core.hooksPath", "jstack/git-hooks");
  const brief = `Owns: ${name}\n`;
  put(root, `${SENT}/${slice}.md`, brief);
  const grant: Extract<Grant, { mode: "station-write" }> = {
    root, slice, mode: "station-write", card: "CHP-3", holder: "fixture", allocationId: "1d3d1755-c45e-4a6f-bf6e-6690c2386996",
    paths: [name], brief, check: ["/usr/bin/true"],
  };
  const developer = execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8" }).trim();
  const options = { git: join(developer, "usr/bin/git"), nativeDir, head };
  git(root, "config", "extensions.worktreeConfig", "true");
  git(work, "config", "--worktree", "submodule.recurse", "false");
  const hook = (hookName: string, body: string) => put(root, `.git/hooks/${hookName}`, `#!/bin/sh\nset -eu\n${body}\n`, 0o700);
  const commit = () => {
    const unlock = tryStationLock(root, slice);
    assert.ok(unlock);
    const saved = process.env.HOME;
    process.env.HOME = home;
    try { return stationCommit(grant, options, new AbortController().signal); }
    finally {
      if (saved === undefined) delete process.env.HOME;
      else process.env.HOME = saved;
      unlock();
    }
  };
  return { root, work, head, git, put, hook, commit };
}

test("MCH001 launch boundary: station publishes only owned paths after the configured hook sees the isolated staged content", mac, t => {
  const { root, work, head, git, put, hook, commit } = commitFixture(t);
  put(work, "file.txt", "ready\n");
  put(work, "unowned.txt", "staged elsewhere\n");
  git(work, "add", "unowned.txt");
  put(root, "other-station-object.txt", "unrelated work\n");
  const object = git(root, "hash-object", "-w", "other-station-object.txt");
  git(root, "update-ref", "refs/fixtures/other-station", object);
  const marker = join(root, "escaped-hook");
  // The real fixture files contain no secrets; reaching one would still be a confinement failure.
  hook("pre-commit", `git show :file.txt | /usr/bin/grep -qx ready
if /bin/cat ${JSON.stringify(join(work, "file.txt"))} >/dev/null 2>&1; then exit 91; fi
if (/bin/sh -c 'echo escaped > "$1"' sh ${JSON.stringify(marker)}) 2>/dev/null; then exit 92; fi
if git cat-file -e ${object} 2>/dev/null; then exit 93; fi
printf 'confined\n' > hook-marker`);
  const sha = commit();
  assert.deepEqual({
    parent: git(work, "show", "-s", "--format=%P", sha),
    main: git(root, "rev-parse", "main"),
    station: git(work, "rev-parse", "HEAD"),
    owned: git(work, "show", `${sha}:file.txt`),
    unowned: git(work, "show", `${sha}:unowned.txt`),
    index: git(work, "diff", "--cached", "--name-only"),
    escaped: existsSync(marker) || existsSync(join(work, "hook-marker")),
  }, { parent: head, main: head, station: sha, owned: "ready", unowned: "unowned before", index: "unowned.txt", escaped: false });
});

test("MCH001 launch boundary: native commits honour the ignored kitchen policy linked by jstack", mac, t => {
  const { root, work, head, git, put, commit } = commitFixture(t, "file.txt", true);
  put(work, "file.txt", "ready\n");
  const sha = commit();
  assert.match(git(work, "show", "--format=%s", "--name-only", sha), /^feat\(app\): .+\n\nfile\.txt$/);
  assert.equal(git(root, "rev-parse", "main"), head);
});

test("MCH001 launch boundary: station refuses a configured hook that replaces the gated tree", mac, t => {
  const { root, work, head, git, put, hook, commit } = commitFixture(t);
  put(work, "file.txt", "ready\n");
  const index = join(root, ".git/worktrees/CHIP/index");
  const before = readFileSync(index);
  hook("pre-commit", "printf 'not the checked tree\\n' > file.txt\ngit add -- file.txt");
  assert.throws(commit, /does not match the independently gated commit/);
  assert.equal(git(work, "rev-parse", "HEAD"), head);
  assert.deepEqual(readFileSync(index), before);
});

test("MCH001 launch boundary: station does not replace the jstack Git gate with its chained project hook", mac, t => {
  const { work, head, git, put, hook, commit } = commitFixture(t, "file.py");
  put(work, "file.py", "# Harmless fixture\n");
  hook("pre-commit", "exit 0");
  assert.throws(commit, /runtime|Python/i);
  assert.equal(git(work, "rev-parse", "HEAD"), head);
});
