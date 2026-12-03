import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import cases from "./cases.json" with { type: "json" };

assert.equal(process.versions.bun, "1.4.5", "run replay with pinned Bun 1.4.5");
const cli = fileURLToPath(new URL("reference.mjs", import.meta.url));
const markdown = fileURLToPath(new URL("chefs.md", import.meta.url));
const capture = fileURLToPath(new URL("captures.json", import.meta.url));
const transcript = (lines: string[]) => lines.length ? `${lines.join("\n")}\n` : "";
const dir = mkdtempSync(join(tmpdir(), "docs-quotes-"));
try {
  const noFetch = join(dir, "no-fetch.js");
  writeFileSync(noFetch, 'globalThis.fetch = () => { console.error("replay attempted a network fetch"); process.exit(99); };\n');
  for (const fixture of cases) {
    let input = markdown;
    let captures = capture;
    if (fixture.replace) {
      const [original, changed] = fixture.replace;
      input = join(dir, "changed.md");
      writeFileSync(input, readFileSync(markdown, "utf8").replace(original, changed));
    }
    if (fixture.omit) {
      const sources = JSON.parse(readFileSync(capture, "utf8"));
      delete sources[fixture.omit];
      captures = join(dir, "missing.json");
      writeFileSync(captures, JSON.stringify(sources));
    }
    const result = spawnSync(process.execPath, [
      "run", "--no-env-file", "--no-install", "--preload", noFetch,
      cli, "--replay", captures, input,
    ], { cwd: dir, env: { PATH: "", HOME: dir, NODE_ENV: "test", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, encoding: "utf8" });
    const { stdout, stderr, status } = result;
    assert.deepEqual({ exit: status, stdout, stderr }, {
      exit: fixture.exit, stdout: transcript(fixture.stdout), stderr: transcript(fixture.stderr),
    }, fixture.name);
    console.log(`${fixture.name}: exit ${status}`);
    process.stdout.write(stdout || stderr);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
