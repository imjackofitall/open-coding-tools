import { configDefaults, defineConfig } from "vitest/config";

// tsconfig keeps JSX for Next to compile; the tests compile it themselves.
// e2e/ is Playwright's: a real browser against a running display, not a Vitest suite. bin/ is plain Node's, run by
// node --test, as bin/dash runs before `dash install`.
// 60 s, not 5: several cooks run suites at once, and under that load the 5 s default failed tests that pass alone.
export default defineConfig({ oxc: { jsx: { runtime: "automatic" } }, test: { exclude: [...configDefaults.exclude, "e2e/**", "bin/**"], testTimeout: 60_000 } });
