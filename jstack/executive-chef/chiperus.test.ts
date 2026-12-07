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

test("a kitchen report names the bound kitchen, its settings, the trail inside its namespace and level 1's defaults", (t) => {
  const code = checkout(t, CONFIG);
  const report = kitchenReport(code, bound(code));
  assert.deepEqual({ ...report, defaults: report.defaults.map((d) => d.split(":")[0]) }, {
    kitchen: "pilot", checkout: code, grant: "approved", plans: "/plans", trail: "/plans/.plans/pilot/trail", on: true,
    cookLimit: 2, parkMinutes: 10, cookModel: "fast", cooks: { working: 0, parked: 0 }, defaults: ["on", "parked"], problems: [],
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

test("a cook counts as working while its station's lease is held and fresh", (t) => {
  const code = checkout(t, CONFIG);
  const station = (name: string, holder: string, age: number) => {
    const admin = path.join(code, ".git/worktrees", name);
    fs.mkdirSync(admin, { recursive: true });
    fs.writeFileSync(path.join(admin, "gitdir"), path.join(code, ".stations", name, ".git") + "\n");
    fs.writeFileSync(path.join(admin, "jstack-lease.json"), JSON.stringify({ holder }));
    const when = new Date(Date.now() - age);
    fs.utimesSync(path.join(admin, "jstack-lease.json"), when, when);
  };
  station("PIL-1-S1", "omp-cook", 60_000);
  station("PIL-1-S2", "omp-cook", 2 * 60 * 60_000);
  station("PIL-1-S3", "", 60_000);
  assert.deepEqual(kitchenReport(code, bound(code)).cooks, { working: 1, parked: 0 });
});

test("a plans path stays inside the bound namespace", () => {
  assert.equal(plansPath("trail", ".plans/trail/", "pilot"), ".plans/pilot/trail");
  for (const bad of ["/abs/trail", "trail", ".plans/../x", ".plans/a/../../b", ".plans/", ".plans/menus", ".plans/reports/x", 7])
    assert.throws(() => plansPath("trail", bad, "pilot"), (e: unknown) => e instanceof Refused && e.code === "bad-plans-path");
});
