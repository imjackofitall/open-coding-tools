import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { copyFixture, tmp } from "../../../prep/test/helpers.js";

const omp = spawnSync("omp", ["--version"], { encoding: "utf8" });
const needsOmp = { skip: (omp.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" && "omp is not installed" };
const phases = [{ name: "Ship", tasks: [{ content: "Read the checks", status: "in_progress" }] }];
let parent: string | undefined;
let copier: string | undefined;
after(() => { if (parent) rmSync(parent, { recursive: true, force: true }); });

function kitchen(t: TestContext) {
  const root = mkdtempSync(join(parent ??= tmp("kitchen-todos-"), "case-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "checkout");
  const dir = join(cwd, "state", "lists");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "kitchen.config"), '[paths.shared]\ntodos = "state/lists"\n');
  const result = spawnSync(copier ??= copyFixture(parent!), ["sync", "--from", fileURLToPath(new URL("../../", import.meta.url)),
    "--to", cwd, "--allow-uncommitted", "--json"], { encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return { cwd, dir, agentDir: join(root, "agent") };
}

function session({ cwd, agentDir }: { cwd: string; agentDir: string }, input: object[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, PI_CODING_AGENT_DIR: agentDir, OPENAI_API_KEY: "test-key" };
  for (const key of ["COOK_SLICE", "COOK_TODOS", "COOK_PLAYBOOK", "OMP_PROFILE", "NODETERM_NODE_ID"]) delete env[key];
  return spawnSync("omp", ["--mode", "rpc", "--no-ui", "--no-session", "--no-lsp", "--offline", "--model", "openai/gpt-5.4"], {
    cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 15_000,
    input: input.map((request) => JSON.stringify(request) + "\n").join(""),
  });
}

const snapshot = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));

test("TODO-PUBLISH-1 a synced coordinator publishes to its configured directory", needsOmp, (t) => {
  const k = kitchen(t);
  const result = session(k, [{ type: "set_todos", phases }]);
  assert.equal(result.status, 0, result.stderr);
  const file = snapshot(k.dir, "coordinator");
  assert.deepEqual({ name: file.name, phases: file.phases }, { name: "coordinator", phases });
});

test("TODO-PUBLISH-2 a cook publishes beside the coordinator, not in its station", needsOmp, (t) => {
  const k = kitchen(t);
  const cwd = join(k.cwd, ".stations", "Bread");
  mkdirSync(cwd, { recursive: true });
  symlinkSync(join(k.cwd, ".omp"), join(cwd, ".omp"), "dir");
  const result = session({ ...k, cwd }, [{ type: "set_todos", phases }], { COOK_SLICE: "Bread", COOK_TODOS: k.dir });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(snapshot(k.dir, "Bread").phases, phases);
  assert.equal(existsSync(join(cwd, "state")), false);
  assert.equal(existsSync(join(k.dir, "coordinator.json")), false);
});

test("TODO-PUBLISH-3 clearing the list replaces a prior snapshot", needsOmp, (t) => {
  const k = kitchen(t);
  const result = session(k, [{ type: "set_todos", phases }, { type: "set_todos", phases: [] }]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(snapshot(k.dir, "coordinator").phases, []);
});

test("TODO-PUBLISH-4 a publication failure refuses startup or a todo mutation", needsOmp, (t) => {
  const k = kitchen(t);
  mkdirSync(k.dir, { recursive: true });
  writeFileSync(join(k.cwd, ".omp/extensions/zz-break.ts"), `
    import { renameSync, writeFileSync } from "node:fs";
    export default function (pi) {
      pi.on("session_start", () => {
        renameSync(${JSON.stringify(k.dir)}, ${JSON.stringify(`${k.dir}-saved`)});
        writeFileSync(${JSON.stringify(k.dir)}, "not a directory");
      });
    }
  `);
  const input = [{ id: "mutate", type: "set_todos", phases }];
  const failed = session(k, input);
  assert.match(failed.stderr, /kitchen-todos:.*Fix/);
  assert.ok(!failed.stdout.split("\n").some((line) => line.includes('"id":"mutate"') && line.includes('"success":true')), failed.stdout);
  const startup = session(k, []);
  assert.equal(startup.status, 1, startup.stderr);
  assert.match(startup.stderr, /kitchen-todos:.*Fix/);
});

test("TODO-PUBLISH-5 a configured playbook publishes before the first call", needsOmp, (t) => {
  const k = kitchen(t);
  writeFileSync(join(k.cwd, "opening.md"), "# Open the kitchen\n\n1. Read the order.\n   More detail.\n2. Check the board.\n   1. Not a top-level step.\n");
  const result = session(k, [{ type: "get_state" }], { COOK_PLAYBOOK: "opening.md" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(snapshot(k.dir, "coordinator").phases, [
    { name: "Open the kitchen", tasks: [{ content: "Read the order.", status: "in_progress" }, { content: "Check the board.", status: "pending" }] },
  ]);
});
