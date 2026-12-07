// Prep runs a failure's fix only when its code is in FIXES (steps.js) and the fix line has that code's shape, and
// only on a yes. Every other fix line is printed and never run.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkout, commit, kitchen, scripted, tmp } from "./helpers.js";

// A jstack.ts whose dry run is fine and whose real sync refuses with the fix the kitchen's name picks.
const STUB = String.raw`import path from "node:path";
const a = process.argv.slice(2);
const say = (env) => console.log(JSON.stringify(env));
const q = (s) => (!s ? "''" : /[^\w@%+=:,./-]/.test(s) ? "'" + s.replaceAll("'", "'\"'\"'") + "'" : s);
if (a.includes("--dry-run")) {
  say({ verb: "sync", exit: 0, ok: true, errors: [], sources: [],
    data: { version: "sha256:000000000000", added: ["worker.md"], changed: [], removed: [], dryRun: true } });
  process.exit(0);
}
const f = path.join(process.cwd(), "kitchen", "worker.md");
const name = path.basename(process.cwd());
const error = name.startsWith("other")
  ? { code: "edited-in-place", message: "kitchen/worker.md differs", fix: "rm -f " + q(f) }
  : { code: "kitchen-file-in-the-way", message: "kitchen/worker.md is the kitchen's own file",
      fix: name.startsWith("out") ? "mv /etc/hosts /etc/hosts.kitchen" : "mv " + q(f) + " " + q(f + ".kitchen") };
say({ verb: "sync", exit: 3, ok: false, data: null, sources: [], errors: [error] });
process.exit(3);
`;

const { parent, oct } = checkout(tmp(), { stub: STUB, approved: true });
const { Run } = await import(path.join(oct, "jstack/prep/src/flow.js"));

/** A kitchen holding its own kitchen/worker.md, run in process with the given answers. */
async function run(name, answers) {
  const dir = kitchen(parent, name);
  fs.mkdirSync(path.join(dir, "kitchen"));
  fs.writeFileSync(path.join(dir, "kitchen", "worker.md"), "# ours\n");
  commit(dir);
  const { events, seen } = scripted(answers);
  const r = new Run({}, events, { oct, cwd: dir });
  r.mac = false;
  const exit = await r.go();
  const asked = seen.some((e) => e.type === "ask" && e.id === "fix");
  return { dir, exit, asked, seen, has: (rel) => fs.existsSync(path.join(dir, rel)) };
}

test("a known fix runs on a yes, quoted path and all", async () => {
  const r = await run("way it's in", { fix: true });
  assert.equal(r.exit, 1);
  assert.ok(r.asked);
  assert.deepEqual([r.has("kitchen/worker.md"), r.has("kitchen/worker.md.kitchen")], [false, true]);
  assert.ok(r.seen.some((e) => e.type === "note" && /the fix ran/.test(e.text)), JSON.stringify(r.seen.filter((e) => e.type === "note")));
});

test("a known fix waits for a yes", async () => {
  const r = await run("way-no", { fix: false });
  assert.ok(r.asked);
  assert.deepEqual([r.has("kitchen/worker.md"), r.has("kitchen/worker.md.kitchen")], [true, false]);
});

test("a known code whose fix writes outside the repo is printed, never offered", async () => {
  const r = await run("out", { fix: true });
  assert.equal(r.seen.find((e) => e.type === "failed").fix, "mv /etc/hosts /etc/hosts.kitchen");
  assert.equal(r.asked, false);
});

test("a fix with a code prep doesn't know is printed, never offered", async () => {
  const r = await run("other", { fix: true });
  assert.match(r.seen.find((e) => e.type === "failed").fix, /^rm -f /);
  assert.equal(r.asked, false);
  assert.ok(r.has("kitchen/worker.md"));
});

test.after(() => fs.rmSync(parent, { recursive: true, force: true }));
