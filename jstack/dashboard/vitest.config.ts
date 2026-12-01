import { configDefaults, defineConfig } from "vitest/config";

// tsconfig keeps JSX for Next to compile; the tests compile it themselves.
// e2e/ is Playwright's: a real browser against a running display, not a Vitest suite.
// testTimeout: the card tests run git through its hooks and round-trip a thousand cards. With many cooks at work on
// one machine they take over vitest's 5 s default, though nothing hangs.
export default defineConfig({ oxc: { jsx: { runtime: "automatic" } }, test: { exclude: [...configDefaults.exclude, "e2e/**"], testTimeout: 60_000 } });
