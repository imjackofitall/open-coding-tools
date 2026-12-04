import type { NextConfig } from "next";

export default {
  // No Next badge in the corner while developing: the display is the whole page.
  devIndicators: false,
  transpilePackages: ["@open-coding-tools/design"],
  // Sample mode is inlined into the client bundle, so the two browser fixtures need separate builds.
  ...(process.env.DASH_E2E_HEALTH === "1" ? { distDir: ".next-health" } : {}),
  // The browser never parses YAML (see app/browser-yaml.ts); the server uses the real package.
  turbopack: { root: process.env.DASH_E2E_BUILD_ROOT, resolveAlias: { yaml: { browser: "./app/browser-yaml.ts" } } },
} satisfies NextConfig;
