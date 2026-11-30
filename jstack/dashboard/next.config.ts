import type { NextConfig } from "next";

export default {
  // No Next badge in the corner while developing: the display is the whole page.
  devIndicators: false,
  // The browser never parses YAML (see app/browser-yaml.ts); the server uses the real package.
  turbopack: { resolveAlias: { yaml: { browser: "./app/browser-yaml.ts" } } },
} satisfies NextConfig;
