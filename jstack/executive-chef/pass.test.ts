import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const orders = mkdtempSync(path.join(import.meta.dirname, "../../.scratch/pass-test-"));
mkdirSync(`${orders}/pass`);
writeFileSync(`${orders}/pass/OK.json`, JSON.stringify({ check: "true", watcherFails: 0 }));
writeFileSync(`${orders}/pass/NO.json`, JSON.stringify({ check: "echo boom; false", watcherFails: 0 }));
const check = (key: string) =>
  spawnSync("node", [path.join(import.meta.dirname, "pass.ts"), "check", key, `${key} cooked`], { env: { ...process.env, PASS_DIR: orders }, encoding: "utf8" });
const slice = (key: string) => JSON.parse(readFileSync(`${orders}/pass/${key}.json`, "utf8"));

test("a cook's check records its run, and only a pass exits 0", () => {
  assert.equal(check("OK").status, 0);
  assert.deepEqual([slice("OK").last.ok, slice("OK").last.by, slice("OK").result], [true, "cook", "OK cooked"]);
  assert.equal(check("NO").status, 1);
  assert.equal(slice("NO").last.ok, false);
  assert.match(readFileSync(`${orders}/pass/NO.log`, "utf8"), /boom/);
});
