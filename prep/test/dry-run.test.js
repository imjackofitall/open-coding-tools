// Test 3: prep --plain --yes --dry-run in a temp kitchen with HOME in a temp dir writes nothing: both trees, and
// what git says, are the same before and after.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, gitState, kitchen, prep, tmp, tree } from "./helpers.js";

test("a dry run writes nothing, not even .scratch/prep/", async () => {
  const { parent, oct } = checkout();
  const home = tmp("prep-home-");
  const dir = kitchen(parent, "plate");
  const before = { repo: tree(dir), git: gitState(dir), home: tree(home), oct: gitState(oct) };
  const r = await prep(oct, ["--plain", "--yes", "--dry-run"], { cwd: dir, env: { HOME: home } });
  assert.equal(r.exit, 0, r.out + r.err);
  assert.match(r.out, /would add \d+, change 0, remove 0/);
  assert.match(r.out, /Done\. dry run: nothing written/);
  assert.deepEqual(tree(dir), before.repo);
  assert.equal(gitState(dir), before.git);
  assert.deepEqual(tree(home), before.home);
  assert.equal(gitState(oct), before.oct);
  assert.equal(fs.existsSync(path.join(dir, ".scratch")), false);
  fs.rmSync(parent, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});
