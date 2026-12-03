import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const source = path.resolve(path.dirname(fs.realpathSync(process.argv[1])), "../../../..");
const gate = process.argv[2] ?? path.join(source, "jstack/test.sh");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "core-gate-"));
const cwd = (...parts: string[]) => path.join(root, ...parts);
const save = (rel: string, text: string) => {
  const dest = cwd(rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
};
const suite = "jstack/probe/core.test.ts";
const probe = (want: number) => `import { test } from "node:test";
import assert from "node:assert/strict";
test("replay arithmetic", () => assert.equal(2 + 2, ${want}, "seeded runtime regression"));
`;

try {
  fs.mkdirSync(cwd("jstack/invariants"), { recursive: true });
  fs.mkdirSync(cwd("jstack/dashboard"), { recursive: true });
  fs.copyFileSync(gate, cwd("jstack/test.sh"));
  for (const rel of ["jstack/invariants/invariants.ts", "jstack/invariants/invariants.test.ts", "jstack/invariants/package.json", "jstack/invariants-baseline.json"])
    fs.copyFileSync(path.join(source, rel), cwd(rel));
  for (const rel of ["node_modules", "jstack/dashboard/node_modules"])
    if (fs.existsSync(path.join(source, rel))) fs.symlinkSync(path.join(source, rel), cwd(rel));
  save("package.json", '{"type":"module"}\n');
  save("jstack/hooks/test/core.test.sh", 'test -f jstack/probe/core.test.ts && echo "shell fixture ran"\n');
  save(".omp/tests/private.test.ts", probe(4));

  for (const scenario of ["green", "runtime", "type"]) {
    save(suite, probe(scenario === "runtime" ? 5 : 4));
    if (scenario === "type") save("jstack/probe/type.ts", 'export const checked: number = "seeded type regression";\n');
    const start = performance.now();
    const run = spawnSync("bash", ["jstack/test.sh"], { cwd: root, encoding: "utf8", timeout: 15_000 });
    const ms = performance.now() - start;
    if (run.error) throw run.error;
    const output = run.stdout + run.stderr;
    assert.equal(run.status, scenario === "green" ? 0 : 1, output);
    assert.match(output, /^PASS hooks\/test\/core\.test\.sh: shell fixture ran$/m);
    assert.match(output, /^PASS invariants\/\*\.test\.ts:/m);
    assert.match(output, /^PASS \.omp\/tests\/\*\.test\.ts:/m);
    assert.match(output, /^PASS invariants --check:/m);
    assert.match(output, new RegExp(`^${scenario === "runtime" ? "FAIL" : "PASS"} probe/\\*\\.test\\.ts`, "m"));
    assert.match(output, new RegExp(`^${scenario === "type" ? "FAIL" : "PASS"} tsc --erasableSyntaxOnly`, "m"));
    console.log(`${scenario}: exit ${run.status}, ${ms.toFixed(1)} ms\n${output.trimEnd()}`);
    if (scenario !== "green") {
      const log = fs.readFileSync(cwd(".scratch/test/jstack", scenario === "runtime" ? "probe.log" : "tsc.log"), "utf8");
      const diagnostic = log.split("\n").find((line) => scenario === "runtime" ? /AssertionError.*seeded runtime regression/.test(line) : /type\.ts.*TS2322/.test(line));
      assert.ok(diagnostic, log);
      console.log(diagnostic.trim());
    }
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
