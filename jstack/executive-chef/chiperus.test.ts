// The reads behind Chiperus's kitchen report. The routes themselves, through the installed broker, are tested in
// cli/chef.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { kitchenReport, plansPath, Refused, type Binding } from "./chiperus.ts";

function checkout(t: TestContext, config: string, grant = true) {
  const code = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chiperus-")));
  t.after(() => fs.rmSync(code, { recursive: true, force: true }));
  fs.mkdirSync(path.join(code, ".git/jstack"), { recursive: true });
  fs.writeFileSync(path.join(code, "kitchen.config"), config);
  if (grant) fs.writeFileSync(path.join(code, ".git/jstack/spec-card-checkout.json"), JSON.stringify({ payload: JSON.stringify({ project: "pilot" }), signature: "s" }));
  return code;
}
const bound = (code: string) => (project: string): Binding => ({ code, project, plans: "/plans" });
const CONFIG = '[paths.shared]\ntrail = ".plans/trail"\n\n[team]\ncook_limit = 2\npark_minutes = 10\ncook_model = "fast"\n';

test("a kitchen report names the bound kitchen, its settings and the trail inside its namespace, and counts no cooks", (t) => {
  const code = checkout(t, CONFIG);
  // A held, fresh station lease is not a cook at level 1: nothing is admitted, so kitchen_status reports none.
  const admin = path.join(code, ".git/worktrees/PIL-1-S1");
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(admin, "gitdir"), path.join(code, ".stations/PIL-1-S1/.git") + "\n");
  fs.writeFileSync(path.join(admin, "jstack-lease.json"), JSON.stringify({ holder: "omp-cook" }));
  assert.deepEqual(kitchenReport(code, bound(code)), {
    kitchen: "pilot", checkout: code, grant: "approved", plans: "/plans", trail: "/plans/.plans/pilot/trail",
    cookLimit: 2, parkMinutes: 10, cookModel: "fast", problems: [],
  });
});

test("a missing grant, cook limit or park time is each a problem with its next step", (t) => {
  const code = checkout(t, '[paths.shared]\ntrail = ".plans/trail"\n', false);
  const report = kitchenReport(code, bound(code));
  assert.deepEqual(report.problems.map((p) => p.code), ["no-cook-limit", "no-park-time", "no-grant"]);
  assert.ok(report.problems.every((p) => p.reason && p.next));
  assert.equal(report.grant, "missing");
  const unbound = kitchenReport(code, () => { throw new Error("the checkout grant's signature does not verify"); });
  assert.equal(unbound.problems.at(-1)!.code, "no-grant");
});

test("a plans path stays inside the bound namespace", () => {
  assert.equal(plansPath("trail", ".plans/trail/", "pilot"), ".plans/pilot/trail");
  for (const bad of ["/abs/trail", "trail", ".plans/../x", ".plans/a/../../b", ".plans/", ".plans/menus", ".plans/reports/x", 7])
    assert.throws(() => plansPath("trail", bad, "pilot"), (e: unknown) => e instanceof Refused && e.code === "bad-plans-path");
});
