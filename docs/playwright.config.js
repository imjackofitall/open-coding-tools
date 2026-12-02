import { defineConfig } from "@playwright/test";

// The site measured in WebKit (Safari's engine) and Chromium, against this checkout's own build,
// served by Eleventy on a port no other run holds.
const PORT = Number(process.env.DOCS_E2E_PORT ?? 8791);

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}/` },
  projects: [
    { name: "webkit", use: { browserName: "webkit" } },
    { name: "chromium", use: { browserName: "chromium" } },
  ],
  webServer: {
    // Its own output folder: `bun run serve` may be rebuilding _site/ at the same time.
    command: `bun ../node_modules/@11ty/eleventy/cmd.cjs --serve --port ${PORT} --output=_site-e2e`,
    url: `http://localhost:${PORT}/`,
    timeout: 60_000,
    reuseExistingServer: false,
  },
});
