import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const app = path.resolve(import.meta.dirname, "..");
const port = Number(process.env.DASH_E2E_PORT ?? 3399);
const sampleUrl = process.env.DASH_E2E_URL ?? `http://127.0.0.1:${port}/`;
const healthUrl = `http://127.0.0.1:${port + 1}/`;
const healthSpec = "**/health.spec.ts";
const command = "bun run --no-env-file build && bun run --no-env-file start";

// In a detached test checkout, the linked workspace dependencies live outside that checkout.
const buildRoot = path.dirname(fs.realpathSync(path.resolve(app, "../../node_modules")));
const server = (url: string, port: number, env: Record<string, string>) => ({
  command, cwd: app, url, timeout: 180_000, reuseExistingServer: false,
  env: { DASH_E2E_BUILD_ROOT: buildRoot, DASH_PORT: String(port), ...env },
});

export default defineConfig({
  testDir: import.meta.dirname,
  // Screenshots and traces go to the ignored scratch folder, never into the tree.
  outputDir: path.resolve(app, "../../.scratch/test/dashboard-e2e"),
  timeout: 60_000,
  reporter: [["list"]],
  // Reduced motion: screenshots show the settled page, not a sheet halfway through fading in.
  use: { browserName: "chromium", contextOptions: { reducedMotion: "reduce" } },
  projects: [
    { name: "sample", testIgnore: healthSpec, use: { baseURL: sampleUrl } },
    { name: "health", testMatch: healthSpec, use: { baseURL: healthUrl } },
  ],
  webServer: [
    ...(process.env.DASH_E2E_URL ? [] : [server(sampleUrl, port, { NEXT_PUBLIC_DASH_SAMPLE: "1" })]),
    {
      ...server(healthUrl, port + 1, { NEXT_PUBLIC_DASH_SAMPLE: "0", DASH_E2E_HEALTH: "1", COOK_ORCH: "" }),
      command: [
        "set -e",
        'DASH_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/health-e2e.XXXXXX")',
        "export DASH_ROOT",
        `trap 'rm -rf "$DASH_ROOT"' EXIT`,
        "trap 'exit 143' TERM",
        `bun run --no-install --no-env-file e2e/health-kitchen.ts && ${command}`,
      ].join("\n"),
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});
