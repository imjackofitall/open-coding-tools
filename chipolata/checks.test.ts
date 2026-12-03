import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPreview } from "./checks.ts";

test("check preview includes a cleaned stderr head only for truncated failures", () => {
  const cleaned = "First diagnostic\n" + "x".repeat(1600) + "\nLast diagnostic\n";
  const stderr = "\x1b[31mFirst diagnostic\x1b[0m" + cleaned.slice("First diagnostic".length);
  const failure = checkPreview({ status: 1, stdout: "", stderr });
  assert.equal(failure.stderrHead, cleaned.slice(0, 400));
  assert.equal(failure.stderrTail, cleaned.slice(-1600));
  assert.ok(!("stderrHead" in checkPreview({ status: 0, stdout: "", stderr })));
  assert.ok(!("stderrHead" in checkPreview({ status: 1, stdout: "", stderr: "\x1b[31m" + "x".repeat(1600) + "\x1b[0m" })));
});

test("check preview includes a cleaned stdout head only for truncated stdout-only failures", () => {
  const cleaned = "First diagnostic\n" + "x".repeat(1600) + "\nLast diagnostic\n";
  const stdout = "\x1b[31mFirst diagnostic\x1b[0m" + cleaned.slice("First diagnostic".length);
  const failure = checkPreview({ status: 1, stdout, stderr: "" });
  assert.equal(failure.stdoutHead, cleaned.slice(0, 400));
  assert.equal(failure.stdoutTail, cleaned.slice(-1600));
  assert.ok(!("stdoutHead" in checkPreview({ status: 0, stdout, stderr: "" })));
  assert.ok(!("stdoutHead" in checkPreview({ status: 1, stdout, stderr: "Error" })));
  assert.ok(!("stdoutHead" in checkPreview({ status: 1, stdout: "\x1b[31m" + "x".repeat(1600) + "\x1b[0m", stderr: "" })));
});
