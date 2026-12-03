import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sharedReplayEvidence, verifyCard } from "./verify-cards.ts";

const verifier = fileURLToPath(new URL("verify.ts", import.meta.url));
for (const args of [["not-a-card", "inventory"], ["core", "not-a-check"], ["core", "inventory", "extra"]]) {
  test(`refuses an unknown verification request: ${args.join(" ")}`, () => {
    const r = spawnSync(process.execPath, [verifier, ...args], { encoding: "utf8" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /usage: bun jstack\/harness\/verify.ts/);
    assert.equal(r.stdout, "");
  });
}

test("KT4-1 shared replay runs twice from clean paths and both cards cite it", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "shared-replay-"));
  try {
    fs.mkdirSync(path.join(repo, "jstack/harness/go"), { recursive: true });
    fs.writeFileSync(path.join(repo, "jstack/harness/go/verify-install.sh"), `
set -eu
test -z "$(ls -A "$TMPDIR")"
touch "$TMPDIR/used"
printf '%s\\t%s\\n' "$TMPDIR" "$TZ" >> runs
`);
    const cells = [
      ["hooks", "determinism"], ["hooks", "bun-cutover"], ["hooks", "speed"],
      ["core", "determinism"], ["core", "bun-cutover"],
    ] as const;
    for (const [card, check] of cells) {
      assert.equal(sharedReplayEvidence(`bun jstack/harness/verify.ts ${card} ${check}`), "installed-replay");
      await verifyCard(repo, card, check);
    }
    const rows = fs.readFileSync(path.join(repo, "runs"), "utf8").trimEnd().split("\n").map(row => row.split("\t"));
    assert.deepEqual(rows.map(([dir, tz]) => [path.basename(dir), tz]), [["first", "UTC"], ["second-run", "Pacific/Auckland"]]);
    assert.equal(sharedReplayEvidence("bun jstack/harness/verify.ts core speed"), undefined);
    assert.equal(sharedReplayEvidence("bun jstack/harness/verify.ts hooks go-build"), undefined);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("shared replay reports a failed second run to both cards", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "red-shared-replay-"));
  try {
    fs.mkdirSync(path.join(repo, "jstack/harness/go"), { recursive: true });
    fs.writeFileSync(path.join(repo, "jstack/harness/go/verify-install.sh"), 'test "$TZ" = UTC || exit 17\n');
    await assert.rejects(verifyCard(repo, "core", "bun-cutover"), /installed-replay: second-run: exited 17/);
    await assert.rejects(verifyCard(repo, "hooks", "determinism"), /installed-replay: second-run: exited 17/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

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
