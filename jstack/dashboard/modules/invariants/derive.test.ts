// The invariants module on invariants.ts's envelope: the fixture through a real command, then the cases
// that would hide what owes a test (output that is not the envelope, a check that could not run).
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type { Ran } from "../../core/contract";
import { invariants, read } from "./index";

const here = path.dirname(fileURLToPath(import.meta.url));
const ran = (stdout: string, code = 0, stderr = ""): Ran => ({ done: true, code, stdout, stderr, at: 1 });
const run = (argv: readonly string[]) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: here, encoding: "utf8" });
  return ran(r.stdout, r.status ?? 1, r.stderr);
};
const envelope = (requirements: unknown[]) => JSON.stringify({ verb: "invariants", exit: 0, ok: true, data: { requirements }, errors: [], sources: [] });
const req = { id: "A-1", name: "A thing holds", file: "a.ts", line: 3, status: "ok", tests: ["A-1 it holds"], proved: [] };

test("INV-1 counts every status, puts what owes a test first, and the tile counts those missing a test", () => {
  const { module: mod, commands } = invariants({ argv: ["cat", "fixtures/invariants.json"] });
  const trend = [{ t: 1, v: 3 }];
  const s = mod.derive({ check: run(commands.invariants!.argv), history: { "invariants.missing": trend } });
  if (!s.ok) throw new Error(s.why);
  // Proved counts LEASE-2 only: LEASE-3's law failed and CARD-10's is not checked.
  expect(s.counts).toEqual({ missing: 2, unmarked: 1, planned: 1, ok: 3, stated: 1, proved: 1 });
  // No test, not marked and a failing proof lead; then planned, tested and stated.
  expect(s.requirements.map((r) => r.id)).toEqual(["CARD-1", "HOOK-4", "SYNC-2", "LEASE-3", "CARD-10", "HOOK-1", "LEASE-2", "TRAIL-1"]);
  expect(s.requirements.find((r) => r.id === "LEASE-3")!.proved).toEqual([{ file: "proofs/lease.bend", law: "no_steal", result: "failed" }]);
  expect(mod.badge?.(s)).toBe(4);
  expect(mod.tile?.(s)).toEqual({ label: "Missing a test", value: 2, tone: "bad", metric: { value: 2, unit: "of 8", trend, good: "down" } });
  expect(mod.record?.(s)).toEqual({ "invariants.missing": 2, "invariants.unmarked": 1, "invariants.proved": 1 });
  expect(mod.text(s)[0]).toEqual(["missing", "CARD-1", "Only a human moves a card to ready or done", "jstack/dashboard/core/cards/rules.ts:12", ""]);

  // All covered: a calm tile and no badge. A test given as { name } reads as its name.
  const calm = read(ran(envelope([{ ...req, tests: [{ name: "A-1 it holds", file: "a.test.ts" }] }])), "check");
  expect(calm.ok && calm.requirements[0]!.tests).toEqual(["A-1 it holds"]);
  expect(mod.badge?.(calm)).toBeNull();
  expect(mod.tile?.(calm)).toMatchObject({ value: 0, tone: "ok" });
});

test("INV-3 a check that prints no envelope or no requirements shows as failed, naming the command", () => {
  const { module: mod } = invariants();
  const cmd = "node kitchen/invariants/invariants.ts --json";
  const at = (r: Ran) => mod.derive({ check: r, history: {} });

  expect(at({ done: false })).toMatchObject({ ok: false, pending: true });
  expect(mod.badge?.(at({ done: false }))).toBeNull();

  const crash = at(ran("", 1, "SyntaxError: invariants.ts line 9\n"));
  expect(crash).toEqual({ ok: false, pending: false, file: cmd, why: "printed no JSON (exit 1): SyntaxError: invariants.ts line 9" });
  expect(mod.badge?.(crash)).toBe("failed");
  expect(mod.tile?.(crash)).toMatchObject({ value: "failed", tone: "bad" });

  const refused = JSON.stringify({ verb: "invariants", exit: 2, ok: false, data: null, errors: [{ code: "no-repo", message: "Not in a git repo.", fix: "cd <kitchen>" }], sources: [] });
  expect(at(ran(refused, 2))).toMatchObject({ ok: false, pending: false, why: "Not in a git repo. Fix: cd <kitchen>" });

  const odd = at(ran(envelope([req, { ...req, id: "B-2", status: "maybe" }]), 0));
  expect(odd).toMatchObject({ ok: false, why: "requirement 2 (B-2) is not in the shape the display reads." });
});
