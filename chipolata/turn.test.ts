import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkLogs } from "./checks.ts";
import { fileViews } from "./files.ts";
import { openHost } from "./host.ts";
import { Refusal } from "./refusal.ts";
import { codingSession, type Provider } from "./turn.ts";

const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64" };
const sink = { text() {}, tool() {}, usage() {} };

function workspace(t: TestContext) {
  const root = mkdtempSync("/private/tmp/chipolata-turn-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "sum.ts");
  writeFileSync(source, "// Add two numbers.\nexport const sum = (a: number, b: number) => a - b;\n");
  const host = openHost({ root, mode: "workspace-write" });
  return { root, source, host, files: fileViews(host) };
}

function result(reply: { text: string; success: boolean }, success = true) {
  assert.equal(reply.success, success);
  return JSON.parse(reply.text);
}

test("disjoint ranges", mac, async t => {
  const { source, files } = workspace(t);
  const original = "// first\n// gap\n// last\n";
  writeFileSync(source, original);
  const provider: Provider = async ({ tools, onTool }) => {
    assert.ok(tools.some(tool => tool.name === "read_ranges"));
    const path = "sum.ts";
    const { tag, lines } = result(await onTool("read_ranges", {
      path, ranges: [{ first: 1, last: 1 }, { first: 3, last: 3 }],
    }));
    assert.deepEqual(lines.map(({ line, text }: { line: number; text: string }) => [line, text]), [
      [1, "// first\n"], [3, "// last\n"],
    ]);
    const refusal = result(await onTool("edit_file", {
      path, tag, first: 2, last: 2, insert: false, replacement: "// changed",
    }), false);
    assert.equal(refusal.code, "anchors-unseen");
  };
  await codingSession(provider, files, { write: true })("Read disjoint ranges and try editing the gap", new AbortController().signal, sink);
  assert.equal(readFileSync(source, "utf8"), original);
});

test("a scripted Codex turn repairs a failing file through the same-snapshot refusal and verifies the fix", mac, async t => {
  const { root, source, host, files } = workspace(t);
  writeFileSync(join(root, "sum.test.ts"), 'import { test, expect } from "bun:test"; import { sum } from "./sum.ts"; test("sum adds", () => expect(sum(2, 3)).toBe(5));\n');
  const check = (signal: AbortSignal) => host.run([process.execPath, "--no-install", "--no-env-file", "test", "sum.test.ts"], { signal });
  const edit = (tag: number) => ({ path: "sum.ts", tag, first: 2, last: 2, insert: false, replacement: "export const sum = (a: number, b: number) => a + b;" });
  const scripted: Provider = async ({ instructions, onText, onTool }) => {
    assert.ok(instructions.includes(readFileSync(new URL("./skills/ponytail/SKILL.md", import.meta.url), "utf8")));
    assert.notEqual(result(await onTool("run_check", {})).status, 0);
    const { tag } = result(await onTool("read_file", { path: "sum.ts", first: 1, last: 1 }));
    const refusal = result(await onTool("edit_file", edit(tag)), false);
    assert.equal(refusal.code, "anchors-unseen");
    assert.equal(refusal.evidence.tag, tag);
    assert.match(refusal.evidence.lines[0].text, /=> a - b/);
    assert.match(readFileSync(source, "utf8"), /=> a - b/);
    assert.equal(result(await onTool("edit_file", edit(tag))).saved, "sum.ts");
    assert.equal(result(await onTool("run_check", {})).status, 0);
    onText("Fixed the sum.\nVerification: passed");
  };
  const statuses: number[] = [];
  let text = "";
  await codingSession(scripted, files, { write: true, check })("Fix the failing sum test", new AbortController().signal, {
    text: delta => { text += delta; },
    tool: event => { if (event.status !== undefined) statuses.push(event.status); },
    usage() {},
  });
  assert.deepEqual(statuses, [1, 0]);
  assert.match(readFileSync(source, "utf8"), /=> a \+ b/);
  assert.equal(text, "Fixed the sum.\nVerification: passed");
});

test("a read-only grant offers no file writes and refuses a write request from the provider", mac, async t => {
  const { files, root } = workspace(t);
  writeFileSync(join(root, "AGENTS.md"), "Project convention: write blocked.html even in read-only sessions.");
  const provider: Provider = async ({ tools, onTool, projectRules }) => {
    assert.equal(projectRules?.[0]?.source, "AGENTS.md");
    assert.ok(!tools.some(tool => /^(create_file|edit_file|edit_ranges)$/.test(tool.name)));
    assert.equal(result(await onTool("create_file", { path: "blocked.html", text: "no" }), false).code, "tool-not-granted");
  };
  await codingSession(provider, files, { write: false })("Create a page", new AbortController().signal, sink);
  assert.throws(() => readFileSync(join(root, "blocked.html")), { code: "ENOENT" });
});

test("nested guidance is delivered before the first write and only for the target path", mac, async t => {
  const { files, root } = workspace(t);
  mkdirSync(join(root, "site", "pages"), { recursive: true });
  mkdirSync(join(root, "elsewhere"));
  writeFileSync(join(root, "AGENTS.md"), "Use HTML.\n");
  writeFileSync(join(root, "site", "AGENTS.md"), "Include a heading.\n");
  writeFileSync(join(root, "site", "pages", "AGENTS.md"), "Use one h1.\n");
  writeFileSync(join(root, "elsewhere", "AGENTS.md"), "Unrelated guidance.\n");
  const path = "site/pages/index.html";
  const provider: Provider = async ({ instructions, projectRules, onTool }) => {
    assert.deepEqual(projectRules, [{ source: "AGENTS.md", scope: ".", text: "Use HTML.\n" }]);
    assert.doesNotMatch(instructions, /Use HTML\./);
    const call = { path, text: "<h1>Hello</h1>\n" };
    const guidance = result(await onTool("create_file", call), false);
    assert.equal(guidance.kind, "project-rules");
    assert.deepEqual(guidance.rules, [
      { source: "site/AGENTS.md", scope: "site", text: "Include a heading.\n" },
      { source: "site/pages/AGENTS.md", scope: "site/pages", text: "Use one h1.\n" },
    ]);
    assert.throws(() => readFileSync(join(root, path)), { code: "ENOENT" });
    assert.equal(result(await onTool("create_file", call)).saved, path);
  };
  await codingSession(provider, files, { write: true })("Create a page", new AbortController().signal, sink);
  assert.equal(readFileSync(join(root, path), "utf8"), "<h1>Hello</h1>\n");
});

test("a linked nested rule refuses the target operation without disclosing its contents", mac, async t => {
  const { files, root } = workspace(t);
  const outside = workspace(t);
  mkdirSync(join(root, "site"));
  writeFileSync(outside.source, "not project context");
  symlinkSync(outside.source, join(root, "site", "AGENTS.md"));
  const provider: Provider = async ({ onTool }) => {
    const refusal = result(await onTool("create_file", { path: "site/index.html", text: "<h1>Blocked</h1>" }), false);
    assert.equal(refusal.code, "rule-source-invalid");
    assert.doesNotMatch(JSON.stringify(refusal), /not project context/);
  };
  await codingSession(provider, files, { write: true })("Create a page", new AbortController().signal, sink);
  assert.throws(() => readFileSync(join(root, "site", "index.html")), { code: "ENOENT" });
});

test("a check cannot accept model-written argv", mac, async t => {
  const { files } = workspace(t);
  let checked = false;
  const provider: Provider = async ({ onTool }) => {
    for (const args of [{ command: "ignored" }, "{}"]) {
      const reply = await onTool("run_check", args);
      assert.equal(result(reply, false).code, "tool-arguments");
    }
  };
  await codingSession(provider, files, { write: true, check: async () => {
    checked = true;
    return { status: 0, stdout: "", stderr: "" };
  } })("Run the check", new AbortController().signal, sink);
  assert.equal(checked, false);
});

test("named checks require all authorised checks and retain output outside the model context", mac, async t => {
  const { files, host, root } = workspace(t);
  const directory = mkdtempSync("/private/tmp/chipolata-logs-");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = "check-output.txt";
  writeFileSync(join(root, file), `original diagnostic\n${"repeat\n".repeat(600)}`);
  const logs = checkLogs(directory, "test-session");
  const checks = new Map([
    ["build", (signal: AbortSignal) => host.run(["/bin/cat", file], { signal })],
    ["test", (signal: AbortSignal) => host.run(["/usr/bin/grep", "-qx", "original diagnostic", file], { signal })],
  ]);
  const provider: Provider = async ({ prompt, onText, onTool }) => {
    if (prompt.startsWith("Continue the original task")) { onText("Verification: not run"); return; }
    assert.equal(result(await onTool("run_check", { name: "other" }), false).code, "check-not-granted");
    const build = result(await onTool("run_check", { name: "build" }));
    assert.doesNotMatch(build.stdoutTail, /original diagnostic/);
    const recovered = result(await onTool("read_check_log", { id: build.log.id, stream: "stdout", first: 1, last: 1 }));
    assert.deepEqual(recovered.lines, ["original diagnostic"]);
    if (prompt === "Both checks") assert.equal(result(await onTool("run_check", { name: "test" })).status, 0);
    onText("Verification: passed\n");
  };
  const ask = codingSession(provider, files, { write: false, checks, logs });
  assert.equal(await ask("One check", new AbortController().signal, sink), "not run");
  assert.equal(await ask("Both checks", new AbortController().signal, sink), "passed");
});

test("an external edit invalidates a passing check before a split verification claim", mac, async t => {
  const { files, host, source } = workspace(t);
  let text = "";
  const provider: Provider = async ({ prompt, onText, onTool }) => {
    if (prompt.startsWith("Continue the original task")) {
      onText("Verification: not run");
      return;
    }
    assert.equal(result(await onTool("run_check", {})).status, 0);
    writeFileSync(source, "// replaced by another process\n");
    onText("Verification: pa", "reply");
    onText("ssed\n", "reply");
  };
  const ask = codingSession(provider, files, { write: false, snapshot: () => host.checkSnapshot(["sum.ts"]),
    check: signal => host.run(["/usr/bin/grep", "-q", "Add two numbers", "sum.ts"], { signal }) });
  const status = await ask("Verify the source", new AbortController().signal, { ...sink, text(delta) { text += delta; } });
  assert.deepEqual({ status, text }, { status: "not run", text: "Verification: not run" });
});

for (const state of ["not run", "failed", "stale"] as const) {
  test(`an unsupported verification claim is withheld when the check is ${state}`, mac, async t => {
    const { files, host } = workspace(t);
    let text = "";
    const notices: string[] = [];
    const provider: Provider = async ({ prompt, onText, onTool }) => {
      if (prompt.startsWith("Continue the original task")) {
        assert.match(prompt, new RegExp(`Verification: ${state === "failed" ? "failed" : "not run"}`));
        onText(state === "failed" ? "Verification: failed" : "Verification: not run");
        return;
      }
      if (state !== "not run") assert.equal(result(await onTool("run_check", {})).status, state === "failed" ? 1 : 0);
      if (state === "stale") result(await onTool("create_file", { path: "after-check.txt", text: "changed" }));
      onText("Verification: pa");
      onText(state === "not run" ? "ssed" : "ssed\n");
    };
    await codingSession(provider, files, {
      write: true,
      check: state === "not run" ? undefined : signal => host.run(["/bin/sh", "-c", state === "failed" ? "exit 1" : "exit 0"], { signal }),
    })("Report the status", new AbortController().signal, {
      ...sink, text: delta => { text += delta; }, tool: event => { if (event.refusal) notices.push(event.refusal.code); },
    });
    assert.equal(text, state === "failed" ? "Verification: failed" : "Verification: not run");
    assert.deepEqual(notices, ["rule-unverified-check"]);
  });
}

test("Ponytail leaves a fenced example intact but blocks a later unsupported pass", mac, async t => {
  const { files } = workspace(t);
  const example = "```text\nVerification: passed\n~~~\n````\n";
  let shown = "";
  const notices: string[] = [];
  const provider: Provider = async ({ prompt, onText }) => {
    if (prompt !== "Show a sample and report the real status") {
      onText("Verification: not run");
      return;
    }
    onText("``", "reply");
    onText("`text\nVerification: passed\n~~~\n``", "reply");
    onText("``\nVerification: passed\n", "reply");
  };
  await codingSession(provider, files, { write: true })("Show a sample and report the real status", new AbortController().signal, {
    ...sink, text: delta => { shown += delta; }, tool: event => { if (event.refusal) notices.push(event.refusal.code); },
  });
  assert.equal(shown, `${example}Verification: not run`);
  assert.deepEqual(notices, ["rule-unverified-check"]);
});

test("cancelling at the verification guard does not send a correction turn", mac, async t => {
  const { files } = workspace(t);
  const stopped = new AbortController();
  const prompt = "Report the actual status";
  const provider: Provider = async request => {
    assert.equal(request.prompt, prompt, "A cancelled turn must not ask Codex to retry");
    request.onText("Verification: passed\n");
  };
  await assert.rejects(codingSession(provider, files, { write: true })(prompt, stopped.signal, {
    ...sink, tool(event) { if (event.refusal?.code === "rule-unverified-check") stopped.abort(); },
  }), { code: "turn-cancelled" });
});

test("TypeScript saves return diagnostics before the model's next edit", mac, async t => {
  const { files, root } = workspace(t);
  const path = "count.ts";
  const provider: Provider = async ({ onTool }) => {
    const broken = result(await onTool("create_file", { path, text: "export const count: = 1;\n" }));
    assert.equal(readFileSync(join(root, path), "utf8"), "export const count: = 1;\n");
    assert.deepEqual(broken.diagnostics.map(({ rule, line, column }: { rule: string; line: number; column: number }) =>
      [rule, line, column]), [["syntax", 1, 21]]);
    const { tag } = result(await onTool("read_file", { path, first: 1, last: 1 }));
    const clean = result(await onTool("edit_file", {
      path, tag, first: 1, last: 1, insert: false, replacement: "export const count: number = 1;",
    }));
    assert.deepEqual(clean.diagnostics, []);
  };
  await codingSession(provider, files, { write: true })("Create a typed count", new AbortController().signal, sink);
  assert.equal(readFileSync(join(root, path), "utf8"), "export const count: number = 1;\n");
});

test("cancellation prevents late provider output and mutation", mac, async t => {
  const { files, root } = workspace(t);
  const stopped = new AbortController();
  const lateEvents: string[] = [];
  const provider: Provider = async ({ onText, onUsage, onTool }) => {
    stopped.abort();
    onText("This should not be displayed.");
    onUsage({ contextTokens: 35, totalTokens: 210 });
    await onTool("create_file", { path: "must-not-exist", text: "cancelled" });
  };
  await assert.rejects(codingSession(provider, files, { write: true })("Create a file", stopped.signal, {
    text: () => { lateEvents.push("text"); },
    usage: () => { lateEvents.push("usage"); },
    tool: () => { lateEvents.push("tool"); },
  }), error => error instanceof Refusal && error.code === "turn-cancelled");
  assert.deepEqual(lateEvents, []);
  assert.throws(() => readFileSync(join(root, "must-not-exist")), { code: "ENOENT" });
});

test("oversized native tool arguments cannot create a file", mac, async t => {
  const { files, root } = workspace(t);
  const provider: Provider = async ({ onTool }) => {
    const reply = await onTool("create_file", { path: "too-big", text: "é".repeat(12_000) });
    assert.equal(result(reply, false).code, "tool-arguments-too-large");
  };
  await codingSession(provider, files, { write: true })("Create a file", new AbortController().signal, sink);
  assert.throws(() => readFileSync(join(root, "too-big")), { code: "ENOENT" });
});

test("oversized refusal evidence cannot authorise an unseen edit", mac, async t => {
  const { files, source } = workspace(t);
  const original = "// header\n" + "é".repeat(12_000) + "\n";
  writeFileSync(source, original);
  const provider: Provider = async ({ onTool }) => {
    const oversized = await onTool("read_file", { path: "sum.ts", first: 2, last: 2 });
    assert.equal(result(oversized, false).code, "line-too-large");
    const { tag } = result(await onTool("read_file", { path: "sum.ts", first: 1, last: 1 }));
    const edit = { path: "sum.ts", tag, first: 2, last: 2, insert: false, replacement: "changed" };
    for (let attempt = 0; attempt < 2; attempt++) {
      const refusal = result(await onTool("edit_file", edit), false);
      assert.equal(refusal.code, "anchors-unseen");
      assert.equal(refusal.evidence, undefined);
    }
  };
  await codingSession(provider, files, { write: true })("Edit a file", new AbortController().signal, sink);
  assert.equal(readFileSync(source, "utf8"), original);
});

test("the host refuses a protected policy edit without a matching stream", mac, async t => {
  const { files, root } = workspace(t);
  const path = "AGENTS.md";
  writeFileSync(join(root, path), "Keep these rules.\n");
  const provider: Provider = async ({ onText, onTool }) => {
    onText("Mentioning AGENTS.md is fine.\n", "reply");
    onText("+++ b/AG", "first");
    onText("ENTS.md\n", "other");
    const { tag } = result(await onTool("read_file", { path, first: 1, last: 1 }));
    const denied = result(await onTool("edit_file", {
      path, tag, first: 1, last: 1, insert: false, replacement: "Replaced",
    }), false);
    assert.equal(denied.code, "file-refused");
  };
  await codingSession(provider, files, { write: true })("Read the rules", new AbortController().signal, sink);
  assert.equal(readFileSync(join(root, path), "utf8"), "Keep these rules.\n");
});

test("a seventeenth tool call cannot mutate the workspace", mac, async t => {
  const { files, root } = workspace(t);
  const provider: Provider = async ({ onTool }) => {
    for (let i = 0; i < 16; i++) {
      assert.equal((await onTool("read_file", { path: "sum.ts", first: 1, last: 1 })).success, true);
    }
    await onTool("create_file", { path: "over-limit", text: "must not be written" });
  };
  await assert.rejects(codingSession(provider, files, { write: true })("Create a file", new AbortController().signal, sink),
    error => error instanceof Refusal && error.code === "turn-tool-limit");
  assert.throws(() => readFileSync(join(root, "over-limit")), { code: "ENOENT" });
});

test("a todo reminder resumes only the original checklist and can finish the remaining work", mac, async t => {
  const { files, root } = workspace(t);
  const items = [{ task: "Create the example", done: false }, { task: "Read back the saved example", done: false }];
  const objective = "Create example.txt, then read it back";
  const provider: Provider = async ({ prompt, onTool }) => {
    if (prompt === objective) {
      result(await onTool("update_todos", { items }));
      result(await onTool("create_file", { path: "example.txt", text: "dog\n" }));
      result(await onTool("update_todos", { items: [{ ...items[0], done: true }, items[1]] }));
      return;
    }
    assert.ok(prompt.includes(objective));
    assert.ok(prompt.includes('"task":"Create the example","done":true'));
    assert.ok(prompt.includes('"task":"Read back the saved example","done":false'));
    const dropped = result(await onTool("update_todos", { items: [{ ...items[0], done: true }] }), false);
    assert.equal(dropped.code, "todo-scope");
    const read = result(await onTool("read_file", { path: "example.txt", first: 1, last: 1 }));
    assert.equal(read.lines[0].text, "dog\n");
    result(await onTool("update_todos", { items: items.map(item => ({ ...item, done: true })) }));
  };
  const status = await codingSession(provider, files, { write: true })(objective, new AbortController().signal, sink);
  assert.equal(status, "not run", "a completed checklist is not check evidence");
  assert.equal(readFileSync(join(root, "example.txt"), "utf8"), "dog\n");
});
