import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(path.join(import.meta.dirname, "../../.scratch/pass-test-"));
writeFileSync(`${dir}/pass.txt`, "OK\ttrue\nNO\techo boom; false\n");
const pass = (key: string) =>
  spawnSync("node", [path.join(import.meta.dirname, "pass.ts"), "check", key], { env: { ...process.env, PASS_DIR: dir }, encoding: "utf8" });

test("only a passing check writes the done file", () => {
  assert.equal(pass("OK").status, 0);
  assert.ok(existsSync(`${dir}/done/OK.txt`));
  assert.equal(pass("NO").status, 1);
  assert.ok(!existsSync(`${dir}/done/NO.txt`));
  assert.match(readFileSync(`${dir}/verdicts/NO.txt`, "utf8"), /^FAIL [\s\S]*boom/);
  assert.match(readFileSync(`${dir}/trail.md`, "utf8"), /\| NO \| FAIL \(cook\) \|/);
});
