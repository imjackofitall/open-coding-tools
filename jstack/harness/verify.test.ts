import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const verifier = fileURLToPath(new URL("verify.ts", import.meta.url));
for (const args of [["not-a-card", "inventory"], ["core", "not-a-check"], ["core", "inventory", "extra"]]) {
  test(`refuses an unknown verification request: ${args.join(" ")}`, () => {
    const r = spawnSync(process.execPath, [verifier, ...args], { encoding: "utf8" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /usage: bun jstack\/harness\/verify.ts/);
    assert.equal(r.stdout, "");
  });
}
