import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

function coreSpeed(selected: Record<"integrate" | "test", "Bun" | "Go">) {
  const Go = { samples: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], median: 5.5, p90: 9 };
  const Bun = { samples: [2, 4, 6, 8, 10, 12, 14, 16, 18, 20], median: 11, p90: 18 };
  const orders = { "Bun first": { Bun, Go }, "Go first": { Bun, Go } };
  const operations = Object.entries(selected).map(([name, selected]) => ({ name, selected, why: "measured", orders }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "core-speed-"));
  try {
    fs.mkdirSync(path.join(dir, "mbt001"));
    fs.writeFileSync(path.join(dir, "mbt001/orchestration-speed.json"), JSON.stringify({ operations }));
    return spawnSync(process.execPath, [verifier, "core", "speed"], { encoding: "utf8", env: { ...process.env, COOK_ORCH: dir } });
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

test("CORESPEED-1 core speed passes a selection that matches what the callers run", () => {
  const r = coreSpeed({ integrate: "Go", test: "Go" });
  assert.equal(r.status, 0, r.stderr);
});

test("CORESPEED-1 core speed rejects a selection that is not installed", () => {
  const r = coreSpeed({ integrate: "Bun", test: "Go" });
  assert.deepEqual([r.status, r.stderr.split("\n", 1)[0]], [1, "core speed: integrate: selected Bun, but jstack/cli/jstack.ts runs Go"]);
});
