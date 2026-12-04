import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Refusal } from "./refusal.ts";
import { promptLimit, sessionMetrics, sessionRun } from "./session-run.ts";
import { inspectSession, openSession, type SessionOptions } from "./session-store.ts";

const mac = { skip: process.platform !== "darwin" };

function fixture(t: { after(fn: () => void): void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "chipolata-session-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  return { directory: join(root, "sessions"), workspace, grantIdentity: "workspace-write and a fixed check" };
}

const checkLog = { id: "4093a466-342c-490f-9b84-7909b1600e29", bytes: 811 };

function abandoned(options: SessionOptions, mutation: "completed" | "interrupted") {
  const runtime = "bun" in process.versions ? ["--config=/dev/null", "--no-env-file", "--no-install"] : ["--input-type=module"];
  const child = spawnSync(process.execPath, [...runtime, "--eval", `
    import { writeFileSync, writeSync } from "node:fs";
    import { join } from "node:path";
    import { openSession } from ${JSON.stringify(new URL("./session-store.ts", import.meta.url).href)};
    const session = openSession(${JSON.stringify(options)});
    session.append({ type: "prompt", text: "An unfinished turn" });
    session.append({ type: "mutation-start", id: "edit-1", name: "edit_file", path: "one.ts" });
    writeFileSync(join(${JSON.stringify(options.workspace)}, "one.ts"), "written before the crash\\n", { flag: "wx" });
    if (${JSON.stringify(mutation === "completed")}) {
      session.append({ type: "mutation-end", id: "edit-1", status: "completed" });
      session.append({ type: "tool", name: "run_check", check: "type-check", status: 1, code: "check-error",
        log: ${JSON.stringify(checkLog)}, stdout: "secret check output" });
      session.append({ type: "text", text: "This incomplete reply is not recovery context." });
    }
    writeSync(1, session.id);
    process.kill(process.pid, "SIGKILL");
  `], { encoding: "utf8", timeout: 5_000 });
  assert.equal(child.signal, "SIGKILL", child.stderr || child.error?.message);
  return child.stdout.trim();
}

test("resumes the same session with completed conversation, not tool data", mac, (t) => {
  const options = fixture(t);
  const session = openSession(options);
  const { id } = session;
  t.after(() => session.close());
  session.append({ type: "ponytail", level: "ultra" });
  session.append({ type: "prompt", text: "Review one.ts" });
  const tool = { type: "tool", name: "read_file", path: "one.ts", output: "not-journalled", success: true } as const;
  const failedCheck = {
    type: "tool", name: "run_check", check: "type-check", success: false, status: 1,
    log: { ...checkLog, credential: "not-journalled" },
  } as const;
  session.append(tool);
  const saved = session.append(failedCheck);
  session.append({ type: "text", text: "No " });
  session.append({ type: "text", text: "findings." });
  session.append({ type: "outcome", status: "completed" });
  session.close();

  const alias = join(options.directory, "..", "workspace-alias");
  symlinkSync(options.workspace, alias);
  const resumed = openSession({ ...options, workspace: alias, id });
  t.after(() => resumed.close());
  const inspection = inspectSession(options.directory, id);
  assert.deepEqual(resumed.history, [
    { role: "user", text: "Review one.ts" }, { role: "assistant", text: "No findings." },
  ]);
  assert.equal(resumed.id, id);
  assert.equal(resumed.ready.seq, 9);
  assert.deepEqual(inspection.events.at(-1), resumed.ready);
  assert.equal(resumed.ponytail, "ultra");
  assert.deepEqual(resumed.recent.find(event => event.type === "tool" && event.name === "run_check"), saved);
  const journal = readFileSync(join(options.directory, `${id}.jsonl`), "utf8");
  assert.doesNotMatch(journal, /not-journalled|workspace-write and a fixed check/);
});

test("observed context metrics", mac, t => {
  const options = fixture(t);
  const session = openSession(options);
  t.after(() => session.close());
  const metrics = () => sessionMetrics(inspectSession(options.directory, session.id).events);

  assert.equal(metrics().latestContextTokens, null);
  assert.equal(metrics().peakContextTokens, null);

  session.append({ type: "prompt", text: "Review one.ts" });
  session.append({ type: "usage", contextTokens: 80, totalTokens: 100 });
  session.append({ type: "usage", contextTokens: 40, totalTokens: 150 });
  assert.equal(metrics().latestContextTokens, 40);
  assert.equal(metrics().peakContextTokens, 80);

  session.append({ type: "usage", contextTokens: null, totalTokens: 150 });
  session.append({ type: "outcome", status: "completed", verification: "passed" });
  assert.deepEqual(metrics(), {
    reportedTokens: 150, verifiedTasks: 1, tokensPerVerifiedTask: 150,
    latestContextTokens: null, peakContextTokens: 80,
  });
});

test("keeps legacy v1 plate records readable", mac, t => {
  const options = fixture(t);
  const journal = openSession(options);
  journal.close();
  const plate = { version: 1, seq: 2, sessionId: journal.id, type: "plate", status: "passed", commit: "a".repeat(40) };
  appendFileSync(join(options.directory, `${journal.id}.jsonl`), `${JSON.stringify(plate)}\n`);
  assert.deepEqual(inspectSession(options.directory, journal.id).events.at(-1), plate);
});

test("MCH001 recovery: ambiguous or stale grants are refused before adding a ready record", mac, (t) => {
  const options = fixture(t);
  const session = openSession(options);
  const { id } = session;
  session.close();
  const other = join(options.workspace, "other");
  mkdirSync(other);
  assert.throws(() => openSession({ ...options, id, workspace: other }), { code: "session-authority" });
  assert.throws(() => openSession({ ...options, id, grantIdentity: "read-only" }), { code: "session-authority" });
  assert.equal(inspectSession(options.directory, id).events.length, 1);
});

test("excludes another writer while an active session can be inspected", mac, (t) => {
  const options = fixture(t);
  const session = openSession(options);
  t.after(() => session.close());
  assert.throws(() => openSession({ ...options, id: session.id }), { code: "session-busy" });
  assert.deepEqual(inspectSession(options.directory, session.id).events, [session.ready]);
});

test("MCH001 recovery: ambiguous or stale mutations refuse resume unless the write was confirmed", mac, (t) => {
  const options = fixture(t);
  const completed = abandoned(options, "completed");
  const firstResume = openSession({ ...options, id: completed });
  t.after(() => firstResume.close());
  assert.equal(firstResume.ready.seq, 7);
  firstResume.close();
  const resumed = openSession({ ...options, id: completed });
  t.after(() => resumed.close());
  assert.deepEqual(resumed.history, []);
  assert.deepEqual(resumed.recovery, {
    status: "interrupted", task: "An unfinished turn", writes: [{ name: "edit_file", path: "one.ts" }],
    failedChecks: [{ check: "type-check", status: 1, code: "check-error", log: checkLog }],
  });
  assert.equal(readFileSync(join(options.workspace, "one.ts"), "utf8"), "written before the crash\n");
  const run = sessionRun(resumed);
  run.record({ type: "prompt", text: "Continue the previous task" });
  const history = run.history()!;
  assert.deepEqual(JSON.parse(history).recovery, {
    status: "interrupted", task: "An unfinished turn", confirmedWrites: [{ name: "edit_file", path: "one.ts" }],
    failedChecks: [{ check: "type-check", status: 1, code: "check-error", log: checkLog }],
  });
  assert.doesNotMatch(history, /incomplete reply|secret check output|Continue the previous task/);
  assert.doesNotMatch(readFileSync(join(options.directory, `${completed}.jsonl`), "utf8"), /secret check output/);

  const interruptedOptions = fixture(t);
  const interrupted = abandoned(interruptedOptions, "interrupted");
  assert.equal(inspectSession(interruptedOptions.directory, interrupted).pendingMutation, "edit-1");
  assert.throws(() => openSession({ ...interruptedOptions, id: interrupted }), { code: "session-mutation-uncertain" });
  assert.equal(inspectSession(interruptedOptions.directory, interrupted).events.at(-1)?.type, "mutation-start");
});

test("MCH001 recovery: known effects survive a failed turn", mac, (t) => {
  const options = fixture(t);
  const original = openSession(options);
  t.after(() => original.close());
  const run = sessionRun(original);
  run.record({ type: "prompt", text: "Add both files" });
  run.mutate("create_file", "one.ts", () => writeFileSync(join(options.workspace, "one.ts"), "saved\n", { flag: "wx" }));
  assert.throws(() => run.mutate("create_file", "two.ts", () => {
    throw new Refusal("path-denied", "Path denied", "Use a different path.");
  }), { code: "path-denied" });
  run.record({ type: "outcome", status: "failed" });
  original.close();

  const resumed = openSession({ ...options, id: original.id });
  t.after(() => resumed.close());
  assert.equal(resumed.recovery?.status, "failed");
  assert.equal(resumed.recovery?.task, "Add both files");
  assert.deepEqual(resumed.recovery?.writes, [{ name: "create_file", path: "one.ts" }]);
});

test("job recovery retains confirmed writes and user steering", mac, (t) => {
  const options = fixture(t);
  const session = openSession(options);
  t.after(() => session.close());
  const objective = "Add both files.".padEnd(promptLimit, "x");
  session.append({ type: "prompt", text: objective });
  session.append({ type: "mutation-start", id: "write-1", name: "create_file", path: "one.ts" });
  session.append({ type: "mutation-end", id: "write-1", status: "completed" });
  session.append({ type: "steer", text: "Use green for the second file." });
  session.append({ type: "tool", name: "run_check", check: "types", status: 1 });
  session.append({ type: "outcome", status: "refused", code: "turn-tool-limit" });

  const before = inspectSession(options.directory, session.id).events.length;
  assert.throws(() => session.append({ type: "prompt", text: "Different objective", continuation: true }),
    { code: "session-invalid", message: "Continuation does not match a turn-tool-limit refusal" });
  assert.equal(inspectSession(options.directory, session.id).events.length, before);

  session.append({ type: "prompt", text: objective, continuation: true });
  session.append({ type: "mutation-start", id: "write-2", name: "create_file", path: "two.ts" });
  session.append({ type: "mutation-end", id: "write-2", status: "completed" });
  session.append({ type: "outcome", status: "refused", code: "turn-tool-limit" });
  session.close();

  const resumed = openSession({ ...options, id: session.id });
  t.after(() => resumed.close());
  const requested = `${objective}\n\nUser steering:\nUse green for the second file.`;
  assert.equal(resumed.recovery?.task, requested);
  assert.equal(JSON.parse(sessionRun(resumed).history()!).recovery.task, requested);
  assert.deepEqual(resumed.recovery?.writes, [
    { name: "create_file", path: "one.ts" },
    { name: "create_file", path: "two.ts" },
  ]);
  assert.equal(resumed.recovery?.failedChecks[0]?.check, "types");
});
test("MCH001 recovery: unresolved checks and both logs reach the next request until each passes", mac, (t) => {
  const options = fixture(t);
  const session = openSession(options);
  t.after(() => session.close());
  const run = sessionRun(session);
  run.record({ type: "prompt", text: "Verify the change" });
  run.mutate("edit_file", "one.ts", () => writeFileSync(join(options.workspace, "one.ts"), "edited\n", { flag: "wx" }));
  const typesLog = { id: "cbcba4dd-817c-4576-ab98-463f91923984", bytes: 125 };
  run.record({ type: "tool", name: "run_check", check: "types", success: false, code: "check-timeout", log: typesLog });
  run.record({ type: "tool", name: "run_check", check: "tests", status: 1, log: checkLog });
  run.record({ type: "tool", name: "run_check", success: false, code: "check-not-granted" });
  run.record({ type: "outcome", status: "completed", verification: "failed" });
  session.close();

  const resumed = openSession({ ...options, id: session.id });
  t.after(() => resumed.close());
  assert.equal(resumed.recovery?.status, "check-failed");
  assert.deepEqual(resumed.recovery?.writes, [{ name: "edit_file", path: "one.ts" }]);
  const nextRequest = () => JSON.parse(sessionRun(resumed).history()!).recovery;
  assert.deepEqual(nextRequest().failedChecks, [
    { check: "types", code: "check-timeout", log: typesLog },
    { check: "tests", status: 1, log: checkLog },
  ]);
  resumed.append({ type: "prompt", text: "Rerun verification" });
  resumed.append({ type: "tool", name: "run_check", check: "tests", status: 0 });
  assert.deepEqual(nextRequest().failedChecks, [{ check: "types", code: "check-timeout", log: typesLog }]);
  resumed.append({ type: "tool", name: "run_check", check: "types", status: 0 });
  resumed.append({ type: "outcome", status: "completed", verification: "passed" });
  assert.equal(resumed.recovery, undefined);
  assert.equal(JSON.parse(sessionRun(resumed).history()!).recovery, undefined);
});

test("refuses private storage in either direction of workspace overlap and through symlinks", mac, (t) => {
  const options = fixture(t);
  assert.throws(() => openSession({ ...options, directory: join(options.workspace, "sessions") }), { code: "session-storage" });
  assert.throws(() => openSession({ ...options, directory: join(options.workspace, "..") }), { code: "session-storage" });
  mkdirSync(options.directory, { mode: 0o700 });
  const alias = join(options.workspace, "..", "session-link");
  symlinkSync(options.directory, alias);
  assert.throws(() => openSession({ ...options, directory: join(alias, "nested") }), { code: "session-storage" });
});

test("rejects oversized records and does not resume past a torn journal tail", mac, (t) => {
  const options = fixture(t);
  const session = openSession(options);
  t.after(() => session.close());
  assert.throws(() => session.append({ type: "prompt", text: "é".repeat(40_000) }), { code: "session-record-too-large" });
  assert.equal(inspectSession(options.directory, session.id).events.length, 1);
  session.close();
  appendFileSync(join(options.directory, `${session.id}.jsonl`), '{"type":"mutation-start"');
  assert.throws(() => openSession({ ...options, id: session.id }), { code: "session-invalid" });
});
