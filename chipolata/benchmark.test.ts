import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./benchmark.ts", import.meta.url));
const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64" || !("bun" in process.versions) };

type OfflineRun = { verified: boolean; estimatedToolPayloadTokens: number; providerReportedTokens: number | null };
type OfflineReport = {
  mode: string;
  bounded: OfflineRun;
  compact: OfflineRun;
  estimatedToolPayloadTokensSaved: number | null;
  providerReportedTokensSaved: number | null;
};

function launch(...args: string[]) {
  return spawnSync(process.execPath, ["--config=/dev/null", "--no-env-file", "--no-install", script, ...args], { encoding: "utf8", timeout: 10_000 });
}

for (const [task, goal] of [["search", "find only exact enabled gates"], ["edit", "change only targeted retry settings and pass the check"]] as const) {
  test(`both offline toolsets ${goal}; smaller compact payloads are not provider savings`, mac, () => {
    const result = launch("--offline", task);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report: OfflineReport = JSON.parse(result.stdout);
    assert.deepEqual({
      mode: report.mode,
      success: [report.bounded.verified, report.compact.verified],
      observed: [report.bounded.providerReportedTokens, report.compact.providerReportedTokens, report.providerReportedTokensSaved],
      compactEstimateIsSmaller: report.compact.estimatedToolPayloadTokens < report.bounded.estimatedToolPayloadTokens &&
        report.estimatedToolPayloadTokensSaved !== null && report.estimatedToolPayloadTokensSaved > 0,
    }, { mode: "offline", success: [true, true], observed: [null, null, null], compactEstimateIsSmaller: true });
  });
}

test("a piped request for a live comparison cannot start provider work", mac, () => {
  const result = launch("--live", "search");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /require an interactive terminal and operator confirmation/);
});
