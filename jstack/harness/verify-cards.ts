import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const cards = ["prep", "hooks", "core", "dashboard", "docs"] as const;
export type Card = typeof cards[number];
export const checks = ["inventory", "determinism", "bun-cutover", "go-build", "speed"] as const;
export type Check = typeof checks[number];

type Entry = readonly [path: string, signature: string, outcome: string];
const entryPoints: Record<Card, readonly Entry[]> = {
  prep: [
    ["jstack/prep/prep", "prep.js", "parse Prep options and run a setup or undo"],
    ["package.json", "bun jstack/harness/frozen-install.ts", "install the saved workspace graph"],
    ["jstack/prep/src/steps.js", "jstack/harness/frozen-install.ts", "install the same graph in the workshop"],
    ["jstack/prep/src/steps.js", "kitchen/invariants/invariants", "seed source limits for a new kitchen"],
    ["jstack/prep/src/flow.js", "workshop.docsBuild", "install only the checker when Docs is selected"],
  ],
  hooks: [
    ["jstack/git-hooks/pre-commit", "_gate", "check the staged tree"],
    ["jstack/git-hooks/commit-msg", "_gate", "check commit text and card proof"],
    ["jstack/git-hooks/pre-push", "_gate", "check the pushed objects"],
    ["jstack/hooks/_native", "jstack-bin", "resolve the one installed hook path"],
    ["jstack/hooks/orders-check.sh", "orders", "check the accepted order before a write"],
  ],
  core: [
    ["jstack/cli/jstack.ts", "nativeTool", "dispatch native tools and retain the framework commands"],
    ["jstack/test.sh", "go-core", "run the installed gate, including a clean --at checkout"],
    ["jstack/invariants/invariants", "invariants", "check the kitchen or an explicit staged tree"],
    ["jstack/cli/go/results.go", "results", "append a result through the native tool"],
    ["jstack/harness/go/install.sh", "jstack-bin", "install the tested native binaries"],
  ],
  dashboard: [
    ["jstack/dashboard/bin/dash", "bun", "start and stop the real Next display"],
    ["jstack/dashboard/baseline/measure.mjs", "buildReport(input)", "run the same report for live collection and offline replay"],
    ["jstack/dashboard/baseline/report.mjs", "gzipSync", "keep the established compression metric byte for byte"],
    ["jstack/dashboard/app/results/[[...path]]/route.ts", "serveResults", "serve a result in process with no second HTTP hop"],
    ["jstack/dashboard/modules/invariants/index.ts", "kitchen/invariants/invariants", "read the installed checker envelope"],
  ],
  docs: [
    ["docs/package.json", "build:native", "build pinned native tools separately from normal checks"],
    ["docs/package.json", "docs-site", "check generated pages with the installed native checker"],
    ["docs/package.json", "quotes:live", "fetch once at the edge and render quotes with the native tool"],
    ["docs/package.json", "check:jstack-pages", "check documented diagram commands on Bun"],
    ["docs/scripts/build-native.sh", "harness/go/build.sh", "build only the selected docs helpers"],
  ],
};
const removed: Record<Card, readonly string[]> = {
  prep: ["package-lock.json"],
  hooks: ["jstack/git-hooks/gate.ts", "jstack/hooks/_common.sh"],
  core: ["jstack/invariants/invariants.ts"],
  dashboard: ["jstack/dashboard/baseline/native-report.mjs"],
  docs: ["docs/scripts/check.js", "docs/scripts/quotes.js"],
};

const fixture = (name: string, file = "replay.ts") => `jstack/harness/fixtures/${name}/${file}`;
const replay = { name: "installed-replay", script: "jstack/harness/go/verify-install.sh" };
const replayChecks: Partial<Record<Card, readonly Check[]>> = {
  hooks: ["determinism", "bun-cutover", "speed"],
  core: ["determinism", "bun-cutover"],
};

/** A taste can run any one of these commands and use its log for all of them. */
export function sharedReplayEvidence(command: string): string | undefined {
  for (const [card, operations] of Object.entries(replayChecks)) {
    if (operations.some(check => command === `bun jstack/harness/verify.ts ${card} ${check}`)) return replay.name;
  }
}

// Requirement: KT4-1 Hooks and Core share two independent installed replays per taste
// A taste MUST use the same evidence for equivalent checks, from two clean paths with different settings.
// Relied on: KT4-1 shared replay runs twice from clean paths and both cards cite it
const replayFailures = new Map<string, string>();
function verifyInstalledReplay(repo: string) {
  const key = fs.realpathSync(repo);
  if (!replayFailures.has(key)) {
    // The archived launcher has a 1024-byte command limit; Darwin's default TMPDIR is too long here.
    const work = fs.mkdtempSync("/tmp/jstack-replay-");
    const failures: string[] = [];
    const BUN = fs.realpathSync(process.execPath);
    try {
      for (const [name, TZ] of [["first", "UTC"], ["second-run", "Pacific/Auckland"]]) {
        const TMPDIR = path.join(work, name);
        fs.mkdirSync(TMPDIR);
        console.log(`> ${replay.name}: bash ${replay.script} (${name}, TZ=${TZ})`);
        const result = spawnSync("bash", [replay.script], {
          cwd: repo, stdio: "inherit", env: { ...process.env, BUN, TMPDIR, TZ },
        });
        if (result.status !== 0) failures.push(`${name}: ${result.error?.message ?? result.signal ?? `exited ${result.status}`}`);
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    replayFailures.set(key, failures.join("; "));
  }
  const failure = replayFailures.get(key);
  if (failure) throw new Error(`${replay.name}: ${failure}`);
  console.log(`Evidence: ${replay.name}`);
}

const goProbes: Record<Card, readonly string[]> = {
  prep: [],
  hooks: [],
  core: [],
  dashboard: [fixture("go-dashboard-run", "verify.sh"), fixture("go-dashboard-measure", "verify.sh")],
  docs: [fixture("go-docs-site", "verify.sh"), fixture("go-docs-quotes", "verify.sh")],
};
const packages: Record<Card, readonly string[]> = {
  prep: [],
  hooks: ["jstack/git-hooks/go", "jstack/hooks/go"],
  core: ["jstack/cli/go", "jstack/executive-chef/go", "jstack/invariants/go"],
  dashboard: [fixture("go-dashboard-run", "candidate"), "jstack/dashboard/baseline/go"],
  docs: ["docs/scripts/go-site", "docs/scripts/go-quotes"],
};

async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyBuilds(repo: string, card: Card) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "jstack-go-rebuild-"));
  const builder = path.join(repo, "jstack/harness/go/build.sh");
  try {
    for (const folder of packages[card]) {
      const files = fs.readdirSync(path.join(repo, folder)).filter(file => file.endsWith(".go") && !file.endsWith("_test.go")).sort();
      assert.ok(files.length, `no Go sources in ${folder}`);
      const hashes: string[] = [];
      for (const [i, name] of ["one", "two with spaces"].entries()) {
        const root = path.join(work, name);
        const source = path.join(root, folder);
        const out = path.join(root, "tool");
        fs.mkdirSync(source, { recursive: true });
        for (const file of i ? files.toReversed() : files) fs.copyFileSync(path.join(repo, folder, file), path.join(source, file));
        // The package's go:embed files go with its sources.
        for (const file of fs.readdirSync(path.join(repo, folder)).filter(file => file.endsWith(".json"))) fs.copyFileSync(path.join(repo, folder, file), path.join(source, file));
        const env = i ? { ...process.env, HOME: root, TMPDIR: root, LC_ALL: "C", TZ: "Pacific/Auckland",
          GOOS: "plan9", GOARCH: "386", GOFLAGS: "--wrong", GOTOOLCHAIN: "wrong", CGO_ENABLED: "1" } : process.env;
        let args = [builder, source, out, ...files];
        if (folder === "jstack/dashboard/baseline/go") {
          const readers = "jstack/dashboard/scripts/go";
          fs.cpSync(path.join(repo, readers), path.join(root, readers), { recursive: true });
          const script = path.join(source, "build.sh");
          fs.copyFileSync(path.join(repo, folder, "build.sh"), script);
          args = [script, out];
        }
        const run = spawnSync("bash", args, { cwd: root, env, stdio: "inherit" });
        if (run.error) throw run.error;
        assert.equal(run.status, 0, `building ${folder} in ${root}`);
        hashes.push(await digest(out));
        fs.rmSync(root, { recursive: true });
      }
      assert.equal(hashes[0], hashes[1], `${folder} did not rebuild byte for byte`);
      console.log(`${folder} SHA-256 ${hashes[0]}`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
const production: Record<Card, ReadonlyArray<readonly [string, ...string[]]>> = {
  prep: [["bun", "test", "jstack/harness/frozen-install.test.ts"], ["bun", fixture("prep")]],
  hooks: [],
  core: [],
  dashboard: [["bun", fixture("dashboard-run")], ["bash", fixture("go-dashboard-measure", "verify.sh")]],
  docs: [["bash", fixture("go-docs-site", "verify.sh")], ["bash", fixture("go-docs-quotes", "verify.sh")]],
};

type SpeedStats = { samples: number[]; median: number; p90: number };

// Requirement: CORESPEED-1 Core speed checks the runtime the caller runs
// Core speed MUST observe dispatch through both production entrypoints before accepting their measured runtime selections.
// Scenario: WHEN a measured selection differs from the caller's observed runtime THEN core speed rejects it.
// Relied on: CORESPEED-1 core speed passes a selection that matches what the callers run
// Relied on: CORESPEED-1 core speed rejects a selection that is not installed
function probeCoreDispatch(repo: string) {
  const commands = {
    integrate: [process.execPath, "jstack/cli/jstack.ts", "integrate", "--help"],
    test: ["bash", "jstack/test.sh"],
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jstack-core-dispatch-"));
  const marker = path.join(dir, "invoked");
  const env = { ...process.env, JSTACK_NATIVE_DIR: dir };
  try {
    fs.writeFileSync(path.join(dir, "go-core"), '#!/bin/sh\n: > "$JSTACK_NATIVE_DIR/invoked"\n', { mode: 0o700 });
    return Object.entries(commands).map(([name, [bin, file, ...args]]) => {
      fs.rmSync(marker, { force: true });
      const r = spawnSync(bin, [file, ...args], { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
      if (r.error) throw r.error;
      assert.equal(r.status, 0, `${file}: dispatch probe ${r.signal ?? `exited ${r.status}`}: ${r.stderr.trim()}`);
      return { name, file, installed: fs.existsSync(marker) ? "Go" : "Bun" };
    });
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

function verifyCoreSpeed(repo: string) {
  const dir = process.env.COOK_ORCH || path.join(repo, ".scratch/orchestration");
  const { operations }: {
    operations: { name: string; selected: string; why: string; orders: Record<string, Record<"Bun" | "Go", SpeedStats>> }[];
  } = JSON.parse(fs.readFileSync(path.join(dir, "mbt001/orchestration-speed.json"), "utf8"));
  assert.ok(Array.isArray(operations) && operations.length === 2, "expected integrate and test speed evidence");
  for (const { name, file, installed } of probeCoreDispatch(repo)) {
    const op = operations.find(op => op.name === name);
    assert.ok(op && (op.selected === "Bun" || op.selected === "Go") && op.why?.trim(), `${name}: missing selection or reason`);
    assert.equal(op.selected, installed, `${name}: selected ${op.selected}, but ${file} runs ${installed}`);
    assert.equal(Object.keys(op.orders).length, 2, `${name}: expected both orders`);
    for (const order of ["Bun first", "Go first"]) {
      const pair: Record<"Bun" | "Go", SpeedStats> | undefined = op.orders[order];
      assert.ok(pair, `${name}: missing ${order} evidence`);
      const label = `${name}, ${order}`;
      for (const runtime of ["Bun", "Go"] as const) {
        const run: SpeedStats | undefined = pair[runtime];
        assert.ok(run && Array.isArray(run.samples) && run.samples.length === 10 &&
          run.samples.every(ms => Number.isFinite(ms) && ms > 0), `${label}: expected 10 ${runtime} timings`);
        const sorted = run.samples.toSorted((a, b) => a - b);
        assert.equal(run.median, (sorted[4] + sorted[5]) / 2, `${label}: ${runtime} median disagrees with samples`);
        assert.equal(run.p90, sorted[8], `${label}: ${runtime} p90 disagrees with samples`);
      }
      if (op.selected === "Go") {
        assert.ok(pair.Go.median <= 0.95 * pair.Bun.median, `${label}: Go median improved by less than 5%`);
        assert.ok(pair.Go.p90 < 1.05 * pair.Bun.p90, `${label}: Go p90 regressed by at least 5%`);
      }
    }
    console.log(`${name}: ${op.selected} (${op.why})`);
  }
}

export async function verifyCard(repo: string, card: Card, check: Check) {
  if (check === "go-build") return verifyBuilds(repo, card);
  if (card === "core" && check === "speed") return verifyCoreSpeed(repo);
  if (replayChecks[card]?.includes(check)) return verifyInstalledReplay(repo);
  if (check === "inventory") {
    for (const [file, signature, outcome] of entryPoints[card]) {
      assert.ok(fs.readFileSync(path.join(repo, file), "utf8").includes(signature), `${file}: expected ${signature} (${outcome})`);
      console.log(`${file}: ${outcome}`);
    }
    for (const file of removed[card]) {
      assert.ok(!fs.existsSync(path.join(repo, file)), `obsolete live path remains: ${file}`);
      console.log(`Removed: ${file}`);
    }
    console.log(`${entryPoints[card].length} live entry points, ${removed[card].length} retired paths`);
    return;
  }
  const bun = fs.realpathSync(process.execPath);
  function run(bin: string, args: readonly string[]) {
    console.log(`> ${bin} ${args.join(" ")}`);
    const result = spawnSync(bin === "bun" ? bun : bin, args, { cwd: repo, stdio: "inherit", env: { ...process.env, BUN: bun } });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${bin} ${args.join(" ")} ${result.signal ?? `exited ${result.status}`}`);
  }
  const probes = goProbes[card].map(script => ["bash", script] as const);
  const selected = check === "speed" ? probes : production[card];
  for (const [bin, ...args] of selected) run(bin, args);
  if (check === "determinism") for (const [bin, script] of probes) {
    if (!selected.some(([entry, arg, ...extra]) => entry === bin && arg === script && extra.length === 0)) run(bin, [script]);
  }
}
