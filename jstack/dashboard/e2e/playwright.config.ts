import { defineConfig } from "@playwright/test";

// The built display (next start) with the sample kitchen (NEXT_PUBLIC_DASH_SAMPLE=1, for the build and the
// start), in Chromium. DASH_E2E_URL points at a display already running; otherwise this builds and starts one
// on DASH_E2E_PORT.
const PORT = Number(process.env.DASH_E2E_PORT ?? 3399);
const url = process.env.DASH_E2E_URL ?? `http://127.0.0.1:${PORT}/`;

export default defineConfig({
  testDir: ".",
  // Screenshots and traces go to the ignored scratch folder, never into the tree.
  outputDir: "../../../.scratch/test/dashboard-e2e",
  timeout: 60_000,
  reporter: [["list"]],
  // Reduced motion: screenshots show the settled page, not a sheet halfway through fading in.
  use: { baseURL: url, browserName: "chromium", contextOptions: { reducedMotion: "reduce" } },
  webServer: process.env.DASH_E2E_URL
    ? undefined
    : { command: "npm run build && npm start", cwd: "..", env: { DASH_PORT: String(PORT), NEXT_PUBLIC_DASH_SAMPLE: "1" }, url, timeout: 180_000, reuseExistingServer: false },
});
