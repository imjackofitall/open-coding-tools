import assert from "node:assert/strict";
import { test } from "node:test";
import { lintTypeScript } from "./typescript-lint.ts";

const directive = (name: string) => `// @${name}`;

test("TypeScript suppression diagnostics identify the directive and its location", () => {
  const source = [
    directive("ts-nocheck"),
    `const sample = "${directive("ts-ignore")}";`,
    "/*",
    directive("ts-ignore"),
    "*/",
    `  ${directive("ts-expect-error")}`,
    'const first: number = "one";',
    directive("ts-ignore"),
    'const second: number = "two";',
    `${directive("ts-expect-error")}: intentional fixture mismatch`,
    'const third: number = "three";',
    `${directive("ts-ignore-next-line")} is not a TypeScript directive`,
    "",
  ].join("\r\n");
  assert.deepEqual(lintTypeScript("sample.mts", source)?.map(({ rule, line, column }) => [rule, line, column]), [
    ["ts-nocheck", 1, 4], ["ts-expect-error", 6, 6], ["ts-ignore", 8, 4],
  ]);
});

test("directive-like text inside a template or JSX is not linted", () => {
  assert.deepEqual(lintTypeScript("sample.cts", "const template = `\n" + directive("ts-ignore") + "\n`;\n"), []);
  assert.deepEqual(lintTypeScript("sample.tsx", `export const view = <p>${directive("ts-nocheck")}</p>;\n`), []);
});

test("non-TypeScript saves are not parsed as TypeScript", () => {
  assert.equal(lintTypeScript("guide.md", `# Example\n\n${directive("ts-nocheck")}\n`), undefined);
});
