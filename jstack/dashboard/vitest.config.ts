import { configDefaults, defineConfig } from "vitest/config";

// tsconfig keeps JSX for Next to compile; the tests compile it themselves.
// e2e/ is Playwright's: a real browser against a running display, not a Vitest suite.
export default defineConfig({ oxc: { jsx: { runtime: "automatic" } }, test: { exclude: [...configDefaults.exclude, "e2e/**"] } });
