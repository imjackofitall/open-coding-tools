import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Envelope } from "../jstack/cli/jstack.ts";
import { EVENTS, SENT } from "../jstack/executive-chef/kitchen.ts";
import { policy } from "../jstack/runtimes/omp/nodeterm-status.ts";
import { openHost } from "./host.ts";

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

function leased(t: { after(fn: () => void): void }) {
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
  assert.equal(cli(["station", "new", slice, "--holder", "cook-a"]).exit, 0);
  const grant = { root: workspace, mode: "station-write", slice, holder: "cook-a" } as const;
  return { workspace, slice, station, cli, grant };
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
  writeFileSync(join(workspace, "file.txt"), "original");
  symlinkSync(secret, join(workspace, "alias"));
  const host = openHost({ root: workspace, mode: "read-only" });
  assert.throws(() => host.write("file.txt", "no", null), /read-only/);
  assert.throws(() => host.read("alias"), /linked path/);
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
  for (const path of [secret, "alias", ".ENV.local", `/System/Volumes/Data${secret}`]) {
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

test("loopback TCP and Unix socket connections cannot reach functioning servers", mac, async (t) => {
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
  const { workspace, slice, station, cli, grant } = leased(t);
  const host = openHost(grant);
  assert.throws(() => openHost({ ...grant, holder: "someone-else" }), /lease no longer belongs to/);
  assert.throws(() => openHost({ root: station, mode: "workspace-write" }), /station requires a station grant/);
  const { snapshot } = host.read("file.txt");
  host.write("file.txt", "plate\n", snapshot);
  assert.equal(readFileSync(join(workspace, "file.txt"), "utf8"), "main\n");
  assert.notEqual((await host.run(["/bin/cat", ".git"])).status, 0);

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
  assert.equal(openHost({ ...grant, holder: "cook-b" }).read("file.txt").text, "plate\n");
});

test("only the exact checked station commit can reach the real jstack pass consumer", mac, async (t) => {
  const { workspace, slice, station, cli, grant } = leased(t);
  const hooks = fileURLToPath(new URL("../jstack/git-hooks", import.meta.url));
  git(workspace, "config", "core.hooksPath", hooks);
  const briefDir = join(workspace, SENT);
  mkdirSync(briefDir, { recursive: true });
  writeFileSync(join(briefDir, `${slice}.md`), "Owns: file.txt\n");
  const passDir = join(workspace, EVENTS);
  mkdirSync(passDir);
  const passFile = join(passDir, `${slice}.json`);
  const main = git(workspace, "rev-parse", "main");
  const commit = (message: string) => cli(["commit", "apply", "--plan", "-"], station, JSON.stringify({ commits: [{ message, paths: ["file.txt"] }] }), {
    COOK_SLICE: slice, COOK_ORCH: join(workspace, ".scratch/orchestration"),
  });
  const check = ["/usr/bin/grep", "-qx", "ready", "file.txt"];
  const host = openHost({ ...grant, check });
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
  await assert.rejects(host.handIn(redHead), /Hand-in check failed/);
  await assert.rejects(host.handIn(main), /not the current station head/);
  await assert.rejects(host.handIn("pass"), /full commit ID/);
  await assert.rejects(openHost(grant).handIn(redHead), /authorised check/);
  assert.throws(() => openHost({ root: workspace, mode: "workspace-write" }).write(`${EVENTS}/${slice}.json`, '{"result":"pass"}', null), /Protected workspace path/);
  assert.equal(existsSync(passFile), false);

  const green = commit("feat(app): ready candidate");
  assert.equal(green.exit, 0, JSON.stringify(green.errors));
  const greenHead = git(station, "rev-parse", "HEAD");
  assert.equal(cli(["station", "reclaim", slice]).exit, 0);
  assert.equal(cli(["station", "new", slice, "--holder", "cook-b"]).exit, 0);
  await assert.rejects(host.handIn(greenHead), /lease no longer belongs to/);
  assert.equal(existsSync(passFile), false);
  const next = openHost({ ...grant, holder: "cook-b", check });
  const pass = await next.handIn(greenHead);
  assert.deepEqual(JSON.parse(readFileSync(passFile, "utf8")), pass);
  assert.equal(pass.commit, greenHead);
  assert.equal(policy("cook", true, "fixture", { kind: "shutdown", slice, pass })?.outcome?.status, "succeeded");
  assert.equal(git(workspace, "rev-parse", "main"), main);
  await assert.rejects(next.handIn(greenHead), /EEXIST/);
  assert.deepEqual(JSON.parse(readFileSync(passFile, "utf8")), pass);
});
