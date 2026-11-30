// Test 6: a stub sync exiting 1, 2 or 3 with canned output (a refused envelope among them) stops prep at step 4,
// shows the fix, offers a retry, and runs nothing after it.
// Test 7: SIGINT during a long stub command ends its process group, marks the step stopped and writes the manifest.
// The plain face has no screen to restore; restoring the terminal is the show's, under a pty.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, kitchen, prep, tmp } from "./helpers.js";

// A jstack.py whose dry run is fine and whose real sync does what STUB says.
const STUB = String.raw`import json, os, subprocess, sys, time
a = sys.argv[1:]
if a[0] == "sync" and "--dry-run" in a:
    print(json.dumps({"verb": "sync", "exit": 0, "ok": True, "errors": [], "sources": [],
                      "data": {"version": "sha256:000000000000", "added": ["worker.md"], "changed": [], "removed": [], "dryRun": True}}))
    sys.exit(0)
how = os.environ.get("STUB", "")
if how == "refused":
    print(json.dumps({"verb": "sync", "exit": 3, "ok": False, "data": None, "sources": [],
                      "errors": [{"code": "edited-in-place", "message": "kitchen/worker.md differs from jstack.lock",
                                  "fix": "cp kitchen/worker.md ../open-coding-tools/jstack/worker.md"}]}))
    sys.exit(3)
if how == "two":
    print("no-kitchen: there is no kitchen\n  fix: mkdir -p plate", file=sys.stderr)
    sys.exit(2)
if how == "one":
    print("something broke")
    sys.exit(1)
if how == "long":
    child = subprocess.Popen(["sleep", "30"])
    open(os.environ["STUB_PID"], "w").write(str(child.pid))
    print("syncing", flush=True)
    child.wait()
sys.exit(0)
`;

const { parent, oct } = checkout(tmp(), { stub: STUB });

const cases = [
  { how: "refused", exit: 3, code: "edited-in-place", fix: "cp kitchen/worker.md ../open-coding-tools/jstack/worker.md" },
  { how: "two", exit: 2, fix: "mkdir -p plate" },
  { how: "one", exit: 1, fix: null },
];

for (const c of cases) {
  test(`sync exiting ${c.exit} stops the run at step 4 with its fix`, async () => {
    const dir = kitchen(parent, `fail-${c.how}`);
    const r = await prep(oct, ["--plain", "--yes"], { cwd: dir, env: { STUB: c.how } });
    assert.equal(r.exit, 1, r.out + r.err);
    assert.match(r.out, new RegExp(`Step 4: failed, exit ${c.exit}\\.`));
    if (c.fix) assert.ok(r.out.includes(`Fix: ${c.fix}`), r.out);
    else assert.doesNotMatch(r.out, /^Fix:/m);
    assert.match(r.out, /Run prep again to retry\./);
    assert.match(r.out, /Full log: .*\.scratch\/prep\/logs\/.*\/4-sync\.log/);
    // Nothing after it ran.
    const after = r.out.slice(r.out.indexOf("Step 4: failed"));
    assert.doesNotMatch(after, /^Step \d+ of|^Running/m);
    assert.doesNotMatch(r.out, /^Step ([5-9]|10) of/m);
    assert.equal(fs.existsSync(path.join(dir, "dashboard")), false);

    const json = await prep(oct, ["--plain", "--yes", "--json"], { cwd: dir, env: { STUB: c.how } });
    const env = JSON.parse(json.out);
    assert.equal(env.exit, 1);
    assert.equal(env.ok, false);
    assert.equal(env.data.steps.find((s) => s.n === 4).state, "failed");
    if (c.code) assert.equal(env.errors[0].code, c.code);
  });
}

test("SIGINT stops the running command's group, marks the step stopped and writes the manifest", async () => {
  const dir = kitchen(parent, "stop");
  const pidFile = path.join(parent, "sleep.pid");
  let sent = false;
  const r = await prep(oct, ["--plain", "--yes"], {
    cwd: dir,
    env: { STUB: "long", STUB_PID: pidFile },
    onOut: (out, child) => {
      if (!sent && out.includes("\nsyncing\n")) {
        sent = true;
        child.kill("SIGINT");
      }
    },
  });
  assert.ok(sent, r.out);
  assert.equal(r.exit, 1, r.out + r.err);
  assert.match(r.out, /Step 4: stopped by you at \d\d:\d\d\./);
  const sleep = Number(fs.readFileSync(pidFile, "utf8"));
  assert.throws(() => process.kill(sleep, 0), "the stub's own child went with its group");
  const runs = path.join(dir, ".scratch/prep/runs");
  const [file] = fs.readdirSync(runs);
  const m = JSON.parse(fs.readFileSync(path.join(runs, file), "utf8"));
  assert.equal(m.exit, 1);
  assert.equal(m.steps.at(-1).n, 4);
  assert.equal(m.steps.at(-1).state, "stopped");
});

test.after(() => fs.rmSync(parent, { recursive: true, force: true }));
