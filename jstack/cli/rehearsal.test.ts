import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { captureLiveManifest, firstBrokerFailure, RehearsalFailure, rehearsalParent, rehearsalReport, rehearsalStep, verifyLiveManifest } from "../harness/rehearsal-run.ts";
import { until } from "../harness/rehearsal.ts";

function temporary(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rehearsal-check-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const [name, script, status, output] of [
  ["a failed command", "printf 'not ready\\n' >&2; exit 7", "failed", "not ready\n"],
  ["a timed-out command", "printf 'working\\n'; sleep 3; printf bad > \"$1\"", "timed-out", "working\n"],
] as const) {
  test(`R-JSTK-54 stops after ${name} and records the original output`, async t => {
    const dir = temporary(t);
    const later = path.join(dir, "later");
    const command = ["/bin/sh", "-c", script, "sh", later];
    await rehearsalReport(dir, async step => {
      await step("Run the check", command[0], command.slice(1), { timeout: name === "a timed-out command" ? 300 : 2_000 });
      await step("Start another check", "/usr/bin/touch", [later]);
      return {};
    });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "rehearsal-report.json"), "utf8"));
    assert.deepEqual({ report: recorded, anotherStepRan: fs.existsSync(later) }, {
      report: { headline: "Stopped at Run the check", ok: false, failure: { step: "Run the check", command, output, status } }, anotherStepRan: false,
    });
  });
}

test("R-JSTK-55 refuses an output directory linked into the live Plans checkout", t => {
  const dir = temporary(t);
  const source = path.join(dir, "plans"), alias = path.join(dir, "disposable");
  fs.mkdirSync(source);
  fs.symlinkSync(source, alias);
  assert.throws(() => rehearsalParent(alias, [source]), /cannot be inside a live checkout/);
});

test("R-JSTK-55 refuses a folder under a world-writable ancestor before starting the broker", t => {
  const dir = temporary(t);
  const shared = path.join(dir, "shared");
  const child = path.join(shared, "private");
  fs.mkdirSync(shared);
  fs.chmodSync(shared, 0o777);
  fs.mkdirSync(child, { mode: 0o700 });
  assert.throws(() => rehearsalParent(child, []), { message: /not trusted by the installed broker/ });
});

test("R-JSTK-55 a rehearsal command does not receive the live home or environment", async t => {
  const dir = temporary(t);
  const result = await rehearsalStep("Inspect the command boundary", "/bin/sh", ["-c", "printf '%s\\n' \"$HOME\" \"${CODEX_HOME-unset}\" \"${PLAY_PEN_MCP-unset}\""], { cwd: dir });
  assert.equal(result, "/nonexistent\nunset\nunset\n");
});

test("R-JSTK-54 accepts an already-recorded result but still stops on an unmatched refusal", () => {
  const route = { caller: "chiperus", route: "trail_append" };
  const row = { operation: "publish-three", phase: "result", card: "" };
  const conflict = { ...route, request: { ...row, request: "close-from-event" }, outcome: { status: "refused", code: "conflict", reason: "A different request already closed the decision." } };
  const closed = { ...route, request: { ...row, request: "close-from-lookup" }, outcome: { status: "done" } };
  const realFailure = { caller: "chiperus", route: "admit_card", outcome: { status: "refused", reason: "Card version changed." } };
  assert.deepEqual([
    firstBrokerFailure([conflict, closed]),
    firstBrokerFailure([conflict, { ...closed, request: { ...closed.request, card: "RHS-1" } }])?.output,
    firstBrokerFailure([conflict, closed, realFailure])?.output,
  ], [undefined, conflict.outcome.reason, realFailure.outcome.reason]);
});

test("R-JSTK-54 until handles done, a red event naming its record, and a timeout naming the phase", async t => {
  const dir = temporary(t);
  const code = path.join(dir, "code");
  const jstack = path.join(code, ".git", "jstack");
  const eventsDir = path.join(jstack, "events");
  const mainChecks = path.join(jstack, "main-checks");
  fs.mkdirSync(eventsDir, { recursive: true });
  fs.mkdirSync(mainChecks, { recursive: true });
  const log = path.join(eventsDir, "log.jsonl");
  const writeEvents = (rows: object[]) => fs.writeFileSync(log, rows.map(r => JSON.stringify(r)).join("\n") + "\n");

  // 1. Done case: resolves once the matching event arrives.
  writeEvents([{ seq: 1, time: "2026-12-11T00:00:00Z", kind: "card", subject: "RHS-1", outcome: "admitted", record: ".plans/rehearsal/samples/cards/RHS-1.md", operation: "op-1" }]);
  const pending = until({ code }, "Land RHS-1", evs => evs.some(e => e.kind === "landing" && e.outcome === "landed"), new AbortController().signal, 2);
  queueMicrotask(() => {
    writeEvents([
      { seq: 1, time: "2026-12-11T00:00:00Z", kind: "card", subject: "RHS-1", outcome: "admitted", record: ".plans/rehearsal/samples/cards/RHS-1.md", operation: "op-1" },
      { seq: 2, time: "2026-12-11T00:00:01Z", kind: "landing", subject: "deadbeef", outcome: "landed", record: "landings/l1", operation: "op-2" },
    ]);
  });
  const seen = await pending;
  assert.equal(seen.length, 2);

  // 2. Red event case: stops immediately and names the record.
  fs.writeFileSync(path.join(mainChecks, "l1.json"), JSON.stringify({ state: "red", reason: "swift check failed" }));
  writeEvents([
    { seq: 1, time: "2026-12-11T00:00:00Z", kind: "landing", subject: "deadbeef", outcome: "landed", record: "landings/l1", operation: "op-2" },
    { seq: 2, time: "2026-12-11T00:00:02Z", kind: "main-check", subject: "deadbeef", outcome: "red", record: "main-checks/l1", operation: "op-3" },
  ]);
  await assert.rejects(
    () => until({ code }, "Confirm green main check for RHS-1", () => false, new AbortController().signal, 2),
    (err: unknown) => {
      assert(err instanceof RehearsalFailure);
      assert.equal(err.step, "Confirm green main check for RHS-1");
      assert(err.command.includes("main-checks/l1"));
      assert.match(err.output, /record: main-checks\/l1/);
      assert.match(err.output, /swift check failed/);
      return true;
    },
  );

  // 3. Timeout case: names the phase and the last broker event seen.
  writeEvents([{ seq: 7, time: "2026-12-11T00:00:05Z", kind: "gates", subject: "deadbeef", outcome: "passed", record: "gates/g1", operation: "op-4" }]);
  await assert.rejects(
    () => until({ code }, "Pass RHS-1 independent review", () => false, new AbortController().signal, 0.15),
    (err: unknown) => {
      assert(err instanceof RehearsalFailure);
      assert.equal(err.step, "Pass RHS-1 independent review");
      assert.equal(err.status, "timed-out");
      assert.match(err.output, /Phase "Pass RHS-1 independent review" timed out/);
      assert.match(err.output, /seq=7 gates deadbeef passed/);
      return true;
    },
  );
});

test("R-JSTK-55 live manifest passes when live checkouts stay untouched and fails when a live file changes", async t => {
  const dir = temporary(t);
  const liveCode = path.join(dir, "live-code");
  const livePlans = path.join(dir, "live-plans");
  const liveHome = path.join(dir, "live-home");
  const runRoot = path.join(dir, "run");
  const cloneCode = path.join(runRoot, "code");
  for (const d of [liveCode, livePlans, liveHome, runRoot, path.join(cloneCode, ".git", "jstack"), path.join(liveCode, ".scratch", "dash")]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const repo of [liveCode, livePlans]) {
    await rehearsalStep("init repo", "/usr/bin/git", ["init", "--quiet", repo], { cwd: dir });
    fs.writeFileSync(path.join(repo, "README.md"), "ok\n");
    await rehearsalStep("add", "/usr/bin/git", ["-C", repo, "add", "README.md"]);
    await rehearsalStep("commit", "/usr/bin/git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=t@e.test", "-c", "commit.gpgSign=false", "commit", "--quiet", "-m", "init"]);
  }
  fs.mkdirSync(path.join(liveCode, ".git", "jstack"), { recursive: true });
  fs.writeFileSync(path.join(liveCode, ".git", "jstack", "owner.pub"), "live-key\n");
  fs.writeFileSync(path.join(cloneCode, ".git", "jstack", "owner.pub"), "clone-key\n");

  const manifest = await captureLiveManifest({ root: runRoot, sourceCode: liveCode, sourcePlans: livePlans, liveHome }, rehearsalStep);
  const proof = await verifyLiveManifest({ root: runRoot, code: cloneCode, sourceCode: liveCode, sourcePlans: livePlans }, rehearsalStep, manifest);
  assert.equal(proof.differentOwnerKey, true);
  assert.equal(proof.watchedRootsUnchanged, true);

  // Modify a watched live file outside git status (inside .git/jstack) to verify the find -newer check.
  const jstackTouch = path.join(liveCode, ".git", "jstack", "touched.json");
  fs.writeFileSync(jstackTouch, "{}\n");
  const future = new Date(Date.now() + 2_000);
  fs.utimesSync(jstackTouch, future, future);
  await assert.rejects(
    () => verifyLiveManifest({ root: runRoot, code: cloneCode, sourceCode: liveCode, sourcePlans: livePlans }, rehearsalStep, manifest),
    (err: unknown) => err instanceof RehearsalFailure && err.step === "Verify live kitchen stayed untouched" && err.output.includes("touched.json"),
  );
  fs.rmSync(jstackTouch);

  // Modify the live working tree to verify the git status digest check.
  fs.writeFileSync(path.join(liveCode, "untracked.txt"), "dirty\n");
  await assert.rejects(
    () => verifyLiveManifest({ root: runRoot, code: cloneCode, sourceCode: liveCode, sourcePlans: livePlans }, rehearsalStep, manifest),
    (err: unknown) => err instanceof RehearsalFailure && err.step === "Verify live kitchen stayed untouched" && err.output.includes("working tree status changed"),
  );
});

test("R-JSTK-55 ignores live display history ticks while still catching other .scratch/dash changes", async t => {
  const dir = temporary(t);
  const liveCode = path.join(dir, "live-code");
  const livePlans = path.join(dir, "live-plans");
  const liveHome = path.join(dir, "live-home");
  const runRoot = path.join(dir, "run");
  const cloneCode = path.join(runRoot, "code");
  const dashHistory = path.join(liveCode, ".scratch", "dash", "history");
  for (const d of [liveCode, livePlans, liveHome, runRoot, path.join(cloneCode, ".git", "jstack"), dashHistory]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const repo of [liveCode, livePlans]) {
    await rehearsalStep("init repo", "/usr/bin/git", ["init", "--quiet", repo], { cwd: dir });
    fs.writeFileSync(path.join(repo, ".gitignore"), ".scratch/\n");
    await rehearsalStep("add", "/usr/bin/git", ["-C", repo, "add", ".gitignore"]);
    await rehearsalStep("commit", "/usr/bin/git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=t@e.test", "-c", "commit.gpgSign=false", "commit", "--quiet", "-m", "init"]);
  }
  fs.mkdirSync(path.join(liveCode, ".git", "jstack"), { recursive: true });
  fs.writeFileSync(path.join(liveCode, ".git", "jstack", "owner.pub"), "live-key\n");
  fs.writeFileSync(path.join(cloneCode, ".git", "jstack", "owner.pub"), "clone-key\n");

  const manifest = await captureLiveManifest({ root: runRoot, sourceCode: liveCode, sourcePlans: livePlans, liveHome }, rehearsalStep);
  const future = new Date(Date.now() + 2_000);
  const doraFile = path.join(dashHistory, "dora.deploysPerWeek.jsonl");
  fs.writeFileSync(doraFile, "{\"t\":1,\"v\":0}\n");
  fs.utimesSync(doraFile, future, future);

  const proof = await verifyLiveManifest({ root: runRoot, code: cloneCode, sourceCode: liveCode, sourcePlans: livePlans }, rehearsalStep, manifest);
  assert.equal(proof.watchedRootsUnchanged, true);

  const dashPid = path.join(liveCode, ".scratch", "dash", "dash.pid");
  fs.writeFileSync(dashPid, "12345\n");
  fs.utimesSync(dashPid, future, future);
  await assert.rejects(
    () => verifyLiveManifest({ root: runRoot, code: cloneCode, sourceCode: liveCode, sourcePlans: livePlans }, rehearsalStep, manifest),
    (err: unknown) => err instanceof RehearsalFailure && err.step === "Verify live kitchen stayed untouched" && err.output.includes("dash.pid"),
  );
});

test("rehearsal-report.html renders as a self-contained Sketchbook page with cards, recovery and isolation", async t => {
  const dir = temporary(t);
  await rehearsalReport(dir, async () => ({
    headline: "3 of 3 Done, 1 recovery",
    kitchen: "rehearsal.test",
    cards: [{ id: "RHS-2", title: "Rust rehearsal", lane: "done", moves: [{ at: "2026-12-11T06:04:02Z", lane: "idea" }, { at: "2026-12-11T06:05:44Z", lane: "done" }], writerPid: 111, reviewerPid: 222, landed: "956ec5ab94f48326" }],
    recovery: { point: "owned Rust source written, hand-in withheld", signal: "SIGKILL", pid: 100, at: "2026-12-11T06:04:33Z", commit: "956ec5ab", resumedAllocation: "alloc-2", firstCheck: { outcome: "passed", status: 0, output: "rust: passed\n", at: "2026-12-11T06:04:51Z" } },
    isolation: { noRemotes: true, differentOwnerKey: true, liveCodeTipUnchanged: true, livePlansTipUnchanged: true, liveCodeStatusUnchanged: true, livePlansStatusUnchanged: true, watchedRootsUnchanged: true, watchedRoots: ["/a", "/b"], keychainNote: "macOS security CLI not invoked." },
    limits: "Uses a debug Chipolata build.",
  }));
  const html = fs.readFileSync(path.join(dir, "rehearsal-report.html"), "utf8");
  assert.match(html, /data-scheme="sketchbook"/);
  assert.match(html, /background-color:var\(--paper\)/);
  assert.match(html, /3 of 3 Done, 1 recovery/);
  assert.match(html, /Rust rehearsal \(RHS-2\)/);
  assert.match(html, /956ec5ab/);
  assert.match(html, /2 watched live directories unchanged/);
});
