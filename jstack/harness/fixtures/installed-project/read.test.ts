import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { q } from "../../../cli/quote.ts";
import { newSeed, publicOf, signOwner, writeOwnerPublic } from "../../../dashboard/core/cards/proof.ts";
import { admitManaged, managedProject, prepareSpecCard } from "../../../executive-chef/spec-card-admission.ts";

// The real installed fixture: jstack, the broker and the gate as Go test executables, the Bun adapter from
// project-read.ts, and this Bun. verify-installed-project.sh hands in its stage; without one this file builds its own
// with the Go the gate pins.
const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const staged = process.env.JSTACK_PROJECT_FIXTURES;
const binaries = staged || realpathSync(mkdtempSync(path.join(tmpdir(), "installed-project-bin-")));
after(() => {
  if (!staged) rmSync(binaries, { recursive: true, force: true });
});

before(() => {
  if (staged) return;
  assert.ok(path.isAbsolute(binaries), "self-built installed-project fixtures must use a temporary directory, not the checkout");
  const orch = process.env.COOK_ORCH;
  const go = process.env.GO || (orch ? `${orch.replace(/\/orchestration$/, "")}/toolchains/go1.27.4/bin/go` : "go");
  const env = { ...process.env, GO111MODULE: "off", GOTOOLCHAIN: "local", GOENV: "off", GOPROXY: "off", GOSUMDB: "off", CGO_ENABLED: "0" };
  const version = spawnSync(go, ["version"], { encoding: "utf8", env });
  assert.match(version.stdout ?? "", /^go version go1\.27\.4 /, `need Go 1.27.4 from ${go}: ${version.stderr || String(version.error)}`);
  const builds = [
    ["build", "-trimpath", "-buildvcs=false", "-o", path.join(binaries, "jstack"), "./jstack/cli/go"],
    ["test", "-c", "-o", path.join(binaries, "fixture-jstack"), "./jstack/cli/go"],
    ["test", "-c", "-o", path.join(binaries, "fixture-gate"), "./jstack/git-hooks/go"],
  ];
  for (const args of builds) {
    const built = spawnSync(go, args, { cwd: repoRoot, encoding: "utf8", timeout: 300_000, env });
    assert.equal(built.status, 0, built.stderr || String(built.error));
  }
  const bundle = spawnSync(process.execPath, ["build", "jstack/cli/project-read.ts", "--target=bun", "--outfile", path.join(binaries, "jstack-project-read.js")], {
    cwd: repoRoot, encoding: "utf8", timeout: 120_000,
  });
  assert.equal(bundle.status, 0, bundle.stderr || String(bundle.error));
  copyFileSync(process.execPath, path.join(binaries, "bun"), constants.COPYFILE_FICLONE);
});

function installedFixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "ud1-installed-project-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", NODE_ENV: "test" as const, TMPDIR: root };
  const issuer = newSeed(), reader = newSeed();
  const installed = path.join(root, "installed"), bin = path.join(installed, "bin");
  mkdirSync(installed, { mode: 0o700 });
  mkdirSync(bin, { mode: 0o700 });
  mkdirSync(path.join(installed, "grants"));
  const launcher = path.join(bin, "fixture-jstack");
  copyFileSync(path.join(binaries, "fixture-jstack"), launcher, constants.COPYFILE_FICLONE);
  copyFileSync(path.join(binaries, "bun"), path.join(bin, "bun"), constants.COPYFILE_FICLONE);
  copyFileSync(path.join(binaries, "jstack-project-read.js"), path.join(bin, "jstack-project-read.js"));
  chmodSync(launcher, 0o700);
  chmodSync(path.join(bin, "bun"), 0o700);

  function git(repo: string, ...args: string[]) {
    const result = spawnSync("/usr/bin/git", ["-C", repo, ...args], { env, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    return result.stdout.trim();
  }

  function repo(name: string) {
    const dir = path.join(root, name);
    mkdirSync(dir);
    git(dir, "init", "-qb", "main", "--template=");
    git(dir, "config", "user.name", "UD-1 fixture owner");
    git(dir, "config", "user.email", "fixture@example.test");
    writeOwnerPublic(dir, publicOf(issuer)!);
    return dir;
  }
  return { root, bin, issuer, reader, launcher, repo, git, env };
}

test("the real pre-commit uses only the installed Plans classifier, even after Git replacement", (t) => {
  const { root, repo, git, env } = installedFixture(t);
  const plans = repo("plans");
  const home = path.join(root, "account");
  mkdirSync(home, { mode: 0o700 });
  const host = path.join(home, "Library/Application Support/jstack");
  const inventory = path.join(host, "managed-destinations.json");
  const common = path.join(plans, ".git");
  const area = path.join(plans, ".plans/alpha");
  const readme = path.join(area, "README.md");
  const sample = readFileSync(new URL("../../../cli/fixtures/kitchen/.plans/studio/cards/PS-13.md", import.meta.url), "utf8");
  mkdirSync(path.join(area, "cards"), { recursive: true });
  writeFileSync(path.join(area, "cards/PS-13.md"), sample.replace(/^area: .*$/m, "area: alpha"));
  const good = "---\ntitle: Alpha\nprefix: PS\nstatus: active\n---\n";
  const hook = () => {
    mkdirSync(path.join(common, "hooks"));
    writeFileSync(path.join(common, "hooks/pre-commit"), `#!/bin/sh\nexec ${q(path.join(binaries, "fixture-gate"))} __fixture-pre-commit ${q(home)}\n`, { mode: 0o700 });
  };
  const attempt = () => spawnSync("/usr/bin/git", ["-C", plans, "commit", "-qm", "Write plans"], { env, encoding: "utf8", timeout: 8_000 });
  const stage = (body: string) => {
    writeFileSync(readme, body);
    git(plans, "add", "--", ".plans");
  };
  const refuses = (why: RegExp) => {
    const head = git(plans, "rev-parse", "HEAD"), staged = git(plans, "write-tree");
    const result = attempt();
    assert.equal(result.status, 1, result.stderr || String(result.error));
    assert.match(result.stderr, why);
    assert.equal(git(plans, "rev-parse", "HEAD"), head);
    assert.equal(git(plans, "write-tree"), staged);
  };
  const passes = () => {
    const result = attempt();
    assert.equal(result.status, 0, result.stderr || String(result.error));
  };
  stage(good);
  git(plans, "commit", "-qm", "Seed tracked plans");
  hook();
  stage(good.replace("prefix: PS\n", ""));
  refuses(/orders check.*fails|has no prefix/s);
  stage(good.replace("Alpha", "Uninstalled legacy"));
  passes();

  for (const dir of [path.join(home, "Library"), path.join(home, "Library/Application Support"), host, path.join(host, "bin")]) {
    mkdirSync(dir, { mode: 0o700 });
  }
  const bin = path.join(host, "bin");
  for (const [from, to] of [["fixture-jstack", "jstack"], ["bun", "bun"], ["jstack-project-read.js", "jstack-project-read.js"]]) {
    copyFileSync(path.join(binaries, from), path.join(bin, to), constants.COPYFILE_FICLONE);
  }
  stage(good.replace("Alpha", "Installed legacy"));
  refuses(/installed destination classifier did not prove a destination/);
  writeFileSync(inventory, "malformed\n", { mode: 0o600 });
  refuses(/installed destination classifier did not prove a destination/);
  writeFileSync(inventory, JSON.stringify({ version: 1, destinations: [] }));
  passes();

  const identity = statSync(common, { bigint: true });
  writeFileSync(inventory, JSON.stringify({ version: 1, destinations: [
    { kind: "plans", root: plans, common, device: String(identity.dev), inode: String(identity.ino), ref: "refs/heads/main" },
  ] }));
  stage(good.replace("Alpha", "Unapproved write"));
  refuses(/private plans checkout is protected/);
  renameSync(common, path.join(root, "previous-plans-git"));
  git(plans, "init", "-qb", "main", "--template=");
  git(plans, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "Replacement Git", "--allow-empty");
  git(plans, "config", "user.name", "Fixture");
  git(plans, "config", "user.email", "fixture@invalid");
  hook();
  stage(good);
  refuses(/private plans checkout is protected/);
});

test("installed project reads require the plans key and expose only the private deck", async (t) => {
  const { root, bin, issuer, reader, launcher, repo, git, env } = installedFixture(t);
  const installed = path.dirname(bin);
  const plans = repo("plans");
  writeOwnerPublic(plans, publicOf(reader)!);
  const sample = readFileSync(new URL("../../../cli/fixtures/kitchen/.plans/studio/cards/PS-13.md", import.meta.url), "utf8");
  for (const project of ["alpha", "beta"]) {
    const area = path.join(plans, ".plans", project);
    mkdirSync(path.join(area, "cards"), { recursive: true });
    writeFileSync(path.join(area, "cards/FIX-1.md"), sample
      .replace(/^id: .*$/m, "id: FIX-1")
      .replace(/^title: .*$/m, `title: Only ${project}`)
      .replace(/^area: .*$/m, `area: ${project}`));
  }
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "Fixture cards sharing an ID across namespaces");
  const index = path.join(plans, ".git/jstack/plans-projects.json");
  const head = git(plans, "rev-parse", "HEAD");
  writeFileSync(index, '[["alpha","beta"],["beta","alpha"]]');

  function register(name: string, project: string) {
    const code = repo(name);
    const spec = "spec.md";
    writeFileSync(path.join(code, spec), "# Installed project\n\n## One requirement\nRequirement: REQ-PROOF-01\n\nRead the project's cards.\n");
    git(code, "add", spec);
    git(code, "commit", "-qm", "Track one requirement");
    const revision = git(code, "rev-parse", "HEAD"), ref = "refs/heads/main";
    const prepared = prepareSpecCard({ code, plans, project, ref, spec, check: "true", requirement: "REQ-PROOF-01", managed: {
      integrationRef: ref, paths: [spec], actions: ["publish"], checkRevision: revision,
    } });
    const payload = prepared.checkoutPayload;
    const hash = createHash("sha256").update(payload).digest("hex");
    const signature = signOwner(issuer, "spec-card-checkout", "", hash);
    writeFileSync(path.join(prepared.directory, "spec-card-checkout.json"), JSON.stringify({ payload, signature }));
    if (name === "code-alpha") {
      const outcome = prepared.outcomePayload;
      const approved = signOwner(issuer, "spec-card-outcome", "", createHash("sha256").update(outcome).digest("hex"));
      writeFileSync(path.join(prepared.directory, "spec-card-outcome.json"), JSON.stringify({ payload: outcome, signature: approved }));
      writeFileSync(path.join(code, spec), "# Installed project\n\n## One requirement\nRequirement: REQ-PROOF-01\n\nPublish the project's cards.\n");
      git(code, "commit", "-qam", "Change the approved outcome");
      assert.throws(() => admitManaged(code, project, "publish"), /changed.*fresh outcome approval/i);
      assert.throws(() => managedProject(code, project, publicOf(reader)!), /installed checkout issuer/);
    }
    const created = spawnSync(launcher, ["__fixture-register", code], { input: issuer, env, encoding: "utf8", timeout: 5_000 });
    assert.equal(created.status, 0, created.stderr);
    return created.stdout.trim();
  }
  const alpha = register("code-alpha", "alpha"), beta = register("code-beta", "beta");

  const spoofed = path.join(root, "spoofed"), marker = path.join(root, "unexpected-execution");
  mkdirSync(path.join(spoofed, "jstack/cli"), { recursive: true });
  for (const name of ["bun", "git"]) writeFileSync(path.join(spoofed, name), `#!/bin/sh\ntouch '${marker}'\nexit 99\n`, { mode: 0o700 });
  const preload = path.join(spoofed, "jstack/cli/jstack.ts");
  writeFileSync(preload, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'untrusted'); process.exit(99);\n`);
  const opts = {
    cwd: spoofed,
    env: { PATH: spoofed, JSTACK_ROOT: spoofed, JSTACK_NATIVE_DIR: spoofed, GIT_DIR: spoofed, NODE_OPTIONS: `--require ${preload}`, BUN_OPTIONS: `--preload ${preload}`, NODE_ENV: "test" as const, TMPDIR: env.TMPDIR },
  };
  const cli = (id: string, project: string, seed = reader) => spawnSync(launcher, ["__project-read", id, project], {
    ...opts, input: seed, encoding: "utf8", timeout: 10_000,
  });
  const listed = (body: string) => JSON.parse(body).cards.map(({ id, title }: { id: string; title: string }) => [id, title]);
  const readAlpha = cli(alpha, "alpha"), readBeta = cli(beta, "beta");
  assert.equal(readAlpha.status, 0, readAlpha.stderr);
  assert.equal(readBeta.status, 0, readBeta.stderr);
  assert.deepEqual(listed(readAlpha.stdout), [["FIX-1", "Only alpha"]]);
  assert.deepEqual(listed(readBeta.stdout), [["FIX-1", "Only beta"]]);
  const forged = "0".repeat(64);
  copyFileSync(path.join(installed, "grants", `${alpha}.json`), path.join(installed, "grants", `${forged}.json`));
  for (const denied of [cli(alpha, "beta"), cli(beta, "beta", issuer), cli(beta, "beta", ""), cli(forged, "beta"), cli(alpha, "--preload")]) {
    assert.equal(denied.status, 3, denied.stderr);
    assert.equal(denied.stdout, "");
  }

  assert.doesNotMatch(readAlpha.stdout, new RegExp(reader));
  const openPipe = async (input: string) => {
    const proc = spawn(launcher, ["__fixture-short-read", alpha, "alpha"], opts);
    let stdout = "", stderr = "";
    proc.stdout.setEncoding("utf8").on("data", (text) => { stdout += text; });
    proc.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
    t.after(() => { proc.stdin.destroy(); proc.kill(); });
    const closed = once(proc, "close", { signal: AbortSignal.timeout(4000) });
    proc.stdin.write(input);
    const [status] = await closed;
    proc.stdin.destroy();
    return { status, stdout, stderr };
  };
  const full = await openPipe(reader);
  assert.equal(full.status, 0, full.stderr);
  assert.deepEqual(listed(full.stdout), [["FIX-1", "Only alpha"]]);
  const short = await openPipe(reader.slice(0, 32));
  assert.equal(short.status, 3);
  assert.equal(short.stdout, "");
  assert.ok(!short.stderr.includes(reader.slice(0, 32)));

  const adapter = path.join(bin, "jstack-project-read.js");
  renameSync(adapter, `${adapter}.held`);
  const missing = cli(alpha, "alpha");
  assert.equal(missing.status, 3);
  assert.equal(missing.stdout, "");
  symlinkSync(preload, adapter);
  const linked = cli(alpha, "alpha");
  assert.equal(linked.status, 3);
  assert.equal(linked.stdout, "");
  rmSync(adapter);
  renameSync(`${adapter}.held`, adapter);

  const server = spawn(launcher, ["__project-display", alpha, "alpha", "0"], opts);
  t.after(() => { server.kill(); });
  const ready = createInterface({ input: server.stdout });
  const [line] = await once(ready, "line", { signal: AbortSignal.timeout(5000) });
  ready.close();
  const { address, port } = JSON.parse(line);
  assert.equal(address, "127.0.0.1");
  const base = `http://${address}:${port}`;
  const url = `${base}/api/private-cards?project=beta&registration=${beta}`;
  const headers = { "x-dashboard-owner": reader };
  for (const [route, method] of [["/api/stream", "GET"], ["/api/write", "POST"], ["/api/private-cards", "POST"]]) {
    const response = await fetch(base + route, { method, headers });
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  }
  const anon = await fetch(url);
  assert.equal(anon.status, 403);
  assert.doesNotMatch(await anon.text(), /Only alpha|Only beta/);
  const wrong = await fetch(url, { headers: { "x-dashboard-owner": issuer } });
  assert.equal(wrong.status, 403);
  assert.doesNotMatch(await wrong.text(), /Only alpha|Only beta/);
  const ownerRead = () => fetch(url, { headers });
  const result = await ownerRead();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(listed(await result.text()), [["FIX-1", "Only alpha"]]);

  const duplicate = register("other-code-alpha", "alpha");
  for (const id of [alpha, duplicate]) {
    const denied = cli(id, "alpha");
    assert.equal(denied.status, 3);
    assert.equal(denied.stdout, "");
  }
  const ambiguous = await ownerRead();
  assert.equal(ambiguous.status, 403);
  assert.doesNotMatch(await ambiguous.text(), /Only alpha|Only beta/);
  renameSync(path.join(root, "other-code-alpha/.git/jstack-installation"), path.join(root, "revoked-duplicate"));
  assert.equal((await ownerRead()).status, 200);
  renameSync(path.join(root, "code-alpha/.git/jstack-installation"), path.join(root, "revoked-alpha"));
  const revoked = await ownerRead();
  assert.equal(revoked.status, 403);
  assert.doesNotMatch(await revoked.text(), /Only alpha|Only beta/);
  assert.equal(git(plans, "rev-parse", "HEAD"), head);
  assert.equal(existsSync(marker), false);
});

test("PLANS-4 managed publication requires current approval, resumes the scoped menu after abrupt exit, and is one Plans writer call once live", async (t) => {
  const { root, bin, issuer, launcher, repo, git, env } = installedFixture(t);
  const code = repo("code"), plans = repo("plans");
  const area = (project: string) => path.join(plans, ".plans", project);
  const card = ".plans/alpha/cards/FIX-1.md";
  const menu = ".plans/alpha/menus/PUB001-spec-card.md";
  const neighbour = ".plans/beta/menus/PUB001-spec-card.md";
  for (const project of ["alpha", "beta"]) {
    mkdirSync(path.join(area(project), "menus"), { recursive: true });
    writeFileSync(path.join(area(project), "README.md"), `---\ntitle: ${project}\nprefix: FIX\n---\n`);
  }
  writeFileSync(path.join(plans, neighbour), "Neighbour menu bytes must stay unchanged.\n");
  mkdirSync(path.join(area("beta"), "cards"));
  const sample = readFileSync(new URL("../../../cli/fixtures/kitchen/.plans/studio/cards/PS-13.md", import.meta.url), "utf8");
  writeFileSync(path.join(area("beta"), "cards/FIX-1.md"), sample.replace(/^id: .*$/m, "id: FIX-1").replace(/^area: .*$/m, "area: beta"));
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "Register two fixture namespaces");
  const before = git(plans, "rev-parse", "HEAD");
  const spec = "spec.md", ref = "refs/heads/main", project = "alpha", requirement = "REQ-PUB-01";
  const inventory = path.join(path.dirname(bin), "managed-destinations.json");
  const common = path.join(plans, ".git");
  const identity = statSync(common, { bigint: true });
  const registerPlans = () => writeFileSync(inventory, JSON.stringify({ version: 1, destinations: [
    { kind: "plans", root: plans, common, device: String(identity.dev), inode: String(identity.ino), ref },
  ] }), { mode: 0o600 });
  registerPlans();
  const outcome = "The public outline names its next section.";
  function requirementText(body: string) {
    writeFileSync(path.join(code, spec), `# Fixture\n\n## Outline\nRequirement: ${requirement}\n\n${body}\n`);
    git(code, "add", spec);
    git(code, "commit", "-qm", "Record requirement");
  }
  requirementText(outcome);
  function approvals(actions: string[], withOutcome: boolean) {
    const checkRevision = git(code, "rev-parse", "HEAD");
    const { directory, checkoutPayload, outcomePayload } = prepareSpecCard({ code, plans, project, ref, spec, requirement, check: "false", managed: {
      integrationRef: ref, paths: ["outline.md"], actions, checkRevision,
    } });
    const signed = (name: string, payload: string) => {
      const digest = createHash("sha256").update(payload).digest("hex");
      writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ payload, signature: signOwner(issuer, name, "", digest) }));
    };
    signed("spec-card-checkout", checkoutPayload);
    if (withOutcome) signed("spec-card-outcome", outcomePayload);
    return checkRevision;
  }
  approvals(["publish"], false);
  const registered = spawnSync(launcher, ["__fixture-register", code], { input: issuer, env, encoding: "utf8", timeout: 5_000 });
  assert.equal(registered.status, 0, registered.stderr);
  const argv = ["__project-publish", registered.stdout.trim(), project];
  const proposal = { menu: "PUB001", item: "outline", title: "Show the next section", words: "Update the outline.", checkText: "The signed check covers the outline." };
  const call = (input: object = proposal) => spawnSync(launcher, argv, { input: JSON.stringify(input), env, encoding: "utf8", timeout: 12_000 });
  const refused = (reason: RegExp, input?: object) => {
    const result = call(input);
    assert.equal(result.status, 3, result.stderr || result.stdout);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
  };
  refused(/signed spec-card-outcome/i);
  approvals(["publish"], true);
  refused(/regular jstack-checks\.json/i);
  mkdirSync(path.join(code, "acceptance"));
  const ran = path.join(root, "should-not-run");
  writeFileSync(path.join(code, "acceptance/check"), `#!/bin/sh\n/usr/bin/touch ${q(ran)}\n`, { mode: 0o700 });
  writeFileSync(path.join(code, "jstack-checks.json"), '{"bundle":"acceptance","checks":[["check"]],"frozen":"none"}\n');
  git(code, "add", "acceptance", "jstack-checks.json");
  git(code, "commit", "-qm", "Pin the accepted policy");
  approvals(["assign"], true);
  refused(/does not permit publish/i);
  const checkRevision = approvals(["publish"], true);
  const neighbourCard = ".plans/beta/cards/FIX-1.md";
  const retainedNeighbour = git(plans, "show", `HEAD:${neighbourCard}`);
  const indexNeighbour = `${git(plans, "show", `HEAD:${neighbour}`)}\nStaged by a different writer.\n`;
  writeFileSync(path.join(plans, neighbour), indexNeighbour);
  git(plans, "add", "--", neighbour);
  const checkBlob = git(code, "rev-parse", `${checkRevision}:jstack-checks.json`);
  rmSync(inventory);
  refused(/registered protected plans destination/);
  registerPlans();
  refused(/Proposal must contain/, { ...proposal, command: `touch ${ran}` });
  assert.equal(git(plans, "rev-parse", "HEAD"), before);
  assert.equal(existsSync(path.join(plans, card)), false);
  assert.equal(existsSync(path.join(plans, menu)), false);

  const adapter = path.join(bin, "jstack-project-read.js");
  const bundle = readFileSync(adapter, "utf8");
  // The named point is publish-plan at a base past the card's commit: the card is committed and the menu is not.
  // There the installed reader reports its PID on a pipe the test holds, then blocks on a FIFO nobody writes, so
  // the test SIGKILLs the publisher at exactly that point. It kills only the owner process and that paused reader,
  // not the Git holder, which must receive EOF and release the verified code ref pins.
  const reached = path.join(root, "card-written"), gate = path.join(root, "pause-publisher");
  for (const fifo of [reached, gate]) assert.equal(spawnSync("/usr/bin/mkfifo", [fifo]).status, 0);
  writeFileSync(adapter, `if (process.argv[2] === "publish-plan" && process.argv[5] !== ${JSON.stringify(before)}) {
    const fs = await import("node:fs");
    fs.writeFileSync(${JSON.stringify(reached)}, \`reached \${process.pid}\\n\`);
    fs.readFileSync(${JSON.stringify(gate)});
  }\n${bundle}`);
  const report = createInterface({ input: createReadStream(reached) });
  t.after(() => report.close());
  const child = spawn(launcher, argv, { env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null && child.pid) process.kill(-child.pid, "SIGKILL"); });
  const closed = once(child, "close", { signal: AbortSignal.timeout(12_000) });
  let diagnostic = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { diagnostic += text; });
  child.stdin.end(JSON.stringify(proposal));
  const [line] = await Promise.race([once(report, "line"), closed.then(() => { throw new Error(`Publisher exited before the card was committed: ${diagnostic}`); })]);
  const paused = /^reached ([1-9][0-9]*)$/.exec(line);
  assert.ok(paused, `unexpected report: ${line}`);
  const cardHead = git(plans, "rev-parse", "HEAD");
  assert.notEqual(cardHead, before);
  assert.equal(git(plans, "show", "--format=", "--name-only", cardHead), card);
  assert.match(git(plans, "log", "-1", "--format=%B"), /Card-Write: .* \.plans\/alpha\/cards\/FIX-1\.md/);
  assert.equal(existsSync(path.join(plans, menu)), false);
  refused(/publication is active/);
  child.kill("SIGKILL");
  process.kill(Number(paused[1]), "SIGKILL");
  const [, signal] = await closed;
  assert.equal(signal, "SIGKILL");
  writeFileSync(adapter, bundle);

  const savedCard = git(plans, "show", `HEAD:${card}`);
  const resumed = call();
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(JSON.parse(resumed.stdout), { card: "FIX-1", menu, created: false });
  const head = git(plans, "rev-parse", "HEAD");
  assert.equal(git(plans, "show", "--format=", "--name-only", head), menu);
  assert.equal(git(plans, "show", `HEAD:${card}`), savedCard);
  const savedMenu = git(plans, "show", `HEAD:${menu}`);
  assert.match(savedCard, /^status: idea$/m);
  assert.match(savedCard, /^acceptance: \[\]$/m);
  assert.match(savedMenu, /Open FIX-1.*\.\.\/cards\/FIX-1\.md/);
  assert.ok(savedMenu.includes(checkRevision) && savedMenu.includes(checkBlob));
  assert.ok(savedMenu.includes(createHash("sha256").update(outcome).digest("hex")));
  for (const [mutation, reason] of [
    ["next.record.text = next.record.text.replace('../cards/', '../../beta/cards/')", /does not link its admitted committed card/],
    ["next.record.path = next.record.path.replace('/alpha/', '/beta/')", /exactly one new card or linked menu/],
  ] as const) {
    // Corrupt preparation within this disposable installation. The real
    // staged Orders and menu proof still decide whether a ref may advance.
    writeFileSync(adapter, `if (process.argv[2] === "publish-plan") {
      const log = console.log;
      console.log = (line) => { const reply = JSON.parse(line); const { next } = reply; if (next.record) { ${mutation}; } log(JSON.stringify(reply)); };
    }\n${bundle}`);
    refused(reason, { ...proposal, menu: "PUB003" });
    assert.equal(git(plans, "rev-parse", "HEAD"), head);
  }
  writeFileSync(adapter, bundle);
  assert.equal(git(plans, "diff", before, "HEAD", "--", ".plans/beta"), "");
  assert.equal(git(plans, "show", `HEAD:${neighbourCard}`), retainedNeighbour);
  assert.equal(git(plans, "show", `:${neighbour}`), indexNeighbour.trim());
  assert.equal(git(plans, "diff", "--cached", "--name-only"), neighbour);
  assert.equal(existsSync(ran), false);

  writeFileSync(path.join(code, "outline.md"), "An unrelated planning change.\n");
  git(code, "add", "outline.md");
  git(code, "commit", "-qm", "Unrelated planning commit");
  const replay = call();
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout), JSON.parse(resumed.stdout));
  assert.equal(git(plans, "rev-parse", "HEAD"), head);
  const sent = path.join(code, ".scratch/orchestration/sent");
  mkdirSync(sent, { recursive: true });
  const brief = path.join(sent, "Alpha.md");
  writeFileSync(brief, "An existing brief must stay unchanged.\n");
  const alternate = call({ ...proposal, menu: "PUB002", item: "reuse-outline", words: "A proposal cannot replace the existing brief." });
  assert.equal(alternate.status, 0, alternate.stderr);
  assert.deepEqual(JSON.parse(alternate.stdout), { card: "FIX-1", menu: ".plans/alpha/menus/PUB002-spec-card.md", created: false });
  assert.equal(git(plans, "show", `HEAD:${card}`), savedCard);
  assert.equal(readFileSync(brief, "utf8"), "An existing brief must stay unchanged.\n");
  const reused = git(plans, "rev-parse", "HEAD");
  requirementText(`${outcome} It publishes a report too.`);
  refused(/changed.*fresh outcome approval/i);
  const grant = path.join(path.dirname(bin), "grants", `${registered.stdout.trim()}.json`);
  renameSync(grant, `${grant}.revoked`);
  refused(/no current installation/);
  renameSync(`${grant}.revoked`, grant);
  approvals(["publish"], true);
  refused(/no longer covers this pinned requirement/);
  assert.equal(git(plans, "rev-parse", "HEAD"), reused);

  // An unbound kitchen keeps the settled publish route: a commit someone else made is built on, with no writer tip.
  requirementText(outcome);
  approvals(["publish"], true);
  writeFileSync(path.join(area("beta"), "README.md"), "---\ntitle: beta\nprefix: FIX\n---\nEdited outside the writer.\n");
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "A direct commit");
  const direct = git(plans, "rev-parse", "HEAD");
  const unbound = call({ ...proposal, menu: "PUB004" });
  assert.equal(unbound.status, 0, unbound.stderr);
  assert.equal(git(plans, "rev-parse", "HEAD~1"), direct);

  // Once the chef binds the kitchen, the writer's guard applies: a commit it did not make is refused by name and
  // writes nothing, until the chef adopts the tip through jstack plans adopt, which records the first trusted tip.
  const bound = spawnSync(launcher, ["__fixture-bind", code, plans, project], { input: issuer, env, encoding: "utf8", timeout: 30_000 });
  assert.equal(bound.status, 0, bound.stdout + bound.stderr);
  writeFileSync(path.join(area("beta"), "README.md"), "---\ntitle: beta\nprefix: FIX\n---\nEdited outside the writer again.\n");
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "Another direct commit");
  const foreign = git(plans, "rev-parse", "HEAD");
  refused(new RegExp(`did not make: ${foreign}`), { ...proposal, menu: "PUB005" });
  assert.equal(git(plans, "rev-parse", "HEAD"), foreign);
  const adopted = spawnSync(launcher, ["__fixture-plans-adopt", code, foreign], { input: issuer, env, encoding: "utf8", timeout: 30_000 });
  assert.equal(adopted.status, 0, adopted.stdout + adopted.stderr);
  const trusted = call({ ...proposal, menu: "PUB005" });
  assert.equal(trusted.status, 0, trusted.stderr);
  assert.equal(git(plans, "rev-parse", "HEAD~1"), foreign);
  // Live, the publication is one Plans writer call: its commit carries the writer's trailers, its operation is
  // recorded, and the kitchen's event log holds its menu event.
  const kitchenID = JSON.parse(readFileSync(path.join(code, ".git/jstack/binding.json"), "utf8")).binding.kitchen;
  assert.match(git(plans, "log", "-1", "--format=%B"), new RegExp(`^Plans-Operation: ${kitchenID.replace(".", "\\.")}/chef/publish-[0-9a-f]{32}$`, "m"));
  assert.match(git(plans, "log", "-1", "--format=%B"), new RegExp(`^Plans-Namespace: ${project}$`, "m"));
  const logged = readFileSync(path.join(code, ".git/jstack/events/log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(logged.filter((e) => e.kind === "menu").map((e) => [e.subject, e.outcome]), [["PUB005-spec-card", "created"]]);
});

test("PLANS-4 a live kitchen publishes a new card and its menu as one Plans writer commit, operation and event pair", (t) => {
  const { bin, issuer, launcher, repo, git, env } = installedFixture(t);
  const code = repo("code"), plans = repo("plans");
  const project = "alpha", ref = "refs/heads/main", spec = "spec.md", requirement = "REQ-PUB-02";
  const card = ".plans/alpha/cards/FIX-1.md", menu = ".plans/alpha/menus/PUB001-spec-card.md";
  mkdirSync(path.join(plans, ".plans/alpha/menus"), { recursive: true });
  writeFileSync(path.join(plans, ".plans/alpha/README.md"), "---\ntitle: alpha\nprefix: FIX\n---\n");
  git(plans, "add", ".plans");
  git(plans, "commit", "-qm", "Register the fixture namespace");
  const common = path.join(plans, ".git"), identity = statSync(common, { bigint: true });
  writeFileSync(path.join(path.dirname(bin), "managed-destinations.json"), JSON.stringify({ version: 1, destinations: [
    { kind: "plans", root: plans, common, device: String(identity.dev), inode: String(identity.ino), ref },
  ] }), { mode: 0o600 });
  writeFileSync(path.join(code, spec), `# Fixture\n\n## Outline\nRequirement: ${requirement}\n\nThe outline names its next section.\n`);
  mkdirSync(path.join(code, "acceptance"));
  writeFileSync(path.join(code, "acceptance/check"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(path.join(code, "jstack-checks.json"), '{"bundle":"acceptance","checks":[["check"]],"frozen":"none"}\n');
  git(code, "add", spec, "acceptance", "jstack-checks.json");
  git(code, "commit", "-qm", "Record the requirement and its accepted policy");
  const { directory, checkoutPayload, outcomePayload } = prepareSpecCard({ code, plans, project, ref, spec, requirement, check: "false", managed: {
    integrationRef: ref, paths: ["outline.md"], actions: ["publish"], checkRevision: git(code, "rev-parse", "HEAD"),
  } });
  for (const [name, payload] of [["spec-card-checkout", checkoutPayload], ["spec-card-outcome", outcomePayload]]) {
    const digest = createHash("sha256").update(payload).digest("hex");
    writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ payload, signature: signOwner(issuer, name, "", digest) }));
  }
  const fixture = (...args: string[]) => {
    const result = spawnSync(launcher, args, { input: issuer, env, encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim();
  };
  const registration = fixture("__fixture-register", code);
  fixture("__fixture-bind", code, plans, project);
  // The namespace's own commit predates the writer, so the chef adopts it as the first trusted tip.
  const before = git(plans, "rev-parse", "HEAD");
  fixture("__fixture-plans-adopt", code, before);
  const records = path.join(code, ".git/jstack/operations");
  const publications = () => (existsSync(records) ? readdirSync(records) : []).filter((name) => name.endsWith(".json"))
    .map((name) => ({ name, record: JSON.parse(readFileSync(path.join(records, name), "utf8")) }))
    .filter(({ record }) => record.route === "plans publish");
  assert.deepEqual(publications(), []);

  const proposal = { menu: "PUB001", item: "outline", title: "Show the next section", words: "Update the outline.", checkText: "The signed check covers the outline." };
  const published = spawnSync(launcher, ["__project-publish", registration, project], { input: JSON.stringify(proposal), env, encoding: "utf8", timeout: 12_000 });
  assert.equal(published.status, 0, published.stderr);
  assert.deepEqual(JSON.parse(published.stdout), { card: "FIX-1", menu, created: true });

  // One commit on the adopted tip, adding the card and the menu together.
  assert.equal(git(plans, "rev-list", "--count", `${before}..HEAD`), "1");
  assert.equal(git(plans, "rev-parse", "HEAD~1"), before);
  assert.deepEqual(git(plans, "diff-tree", "--no-commit-id", "--name-status", "-r", "HEAD").split("\n").sort(), [`A\t${card}`, `A\t${menu}`]);
  const kitchen: string = JSON.parse(readFileSync(path.join(code, ".git/jstack/binding.json"), "utf8")).binding.kitchen;
  const operation = git(plans, "log", "-1", "--format=%(trailers:key=Plans-Operation,valueonly)");
  assert.match(operation, new RegExp(`^${kitchen.replaceAll(".", "\\.")}/chef/publish-[0-9a-f]{32}$`));
  assert.equal(git(plans, "log", "-1", "--format=%(trailers:key=Plans-Namespace,valueonly)"), project);

  // One operation record, filed under the broker-wide ID the commit names, with its receipt.
  const [only, ...others] = publications();
  assert.deepEqual(others, []);
  assert.equal(only.name, `${createHash("sha256").update(operation).digest("hex")}.json`);
  assert.equal(only.record.id, operation);
  assert.ok(only.record.receipt, "the publication's operation has no receipt");

  // The kitchen's log holds the card's and the menu's created events, once each.
  const logged = readFileSync(path.join(code, ".git/jstack/events/log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(logged.filter((e) => e.kind === "card" || e.kind === "menu").map((e) => [e.kind, e.subject, e.outcome]).sort(),
    [["card", "FIX-1", "created"], ["menu", "PUB001-spec-card", "created"]]);
});
