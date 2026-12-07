import { expect, it } from "vitest";
import type { Card, Item } from "../../core/cards";
import verify, { cardVerifications } from "./index";

const proof = { result: "pass" as const, by: "Independent crew", at: "2026-12-06T10:00:00Z", note: "Ran at pinned revision" };
const item = (id: string, more: Partial<Item> = {}): Item => ({ id, text: `Criterion ${id}`, how: "command", command: "bun test", claim: null, verified: null, ...more });
const card = (id: string, status: Card["status"], acceptance: Item[]): Card => ({
  id, title: `Card ${id}`, area: "studio", status, owner: "Ben", agent: "Cook", estimate: null, priority: null,
  created: "2026-12-06T00:00:00Z", updated: "2026-12-06T10:01:00Z", archived: null, acceptance, suggestions: [], log: [], body: "", file: `.plans/studio/cards/${id}.md`,
});

it("keeps completed cards visible without passing a claim or an empty Done card", () => {
  const rows = cardVerifications([
    card("PS-1", "done", [item("a1", { verified: proof })]),
    card("PS-2", "review", [item("a1", { claim: { ...proof, by: "Cook", evidence: "logs/test.txt" } })]),
    card("PS-3", "done", []),
    card("PS-4", "idea", [item("a1")]),
  ]);
  expect(rows.map(row => [row.id, row.state, row.passed])).toEqual([["PS-1", "verified", 1], ["PS-2", "unverified", 0], ["PS-3", "unverified", 0]]);
  expect(rows[0]!.checks[0]!.verified).toEqual(proof);
});

it("shows only matching run evidence and does not count a run pass as a recorded verdict", () => {
  const rows = cardVerifications([
    card("PS-1", "review", [item("a1"), item("a2"), item("a3", { how: "look", command: null })]),
    card("PS-2", "review", [item("a1")]),
  ], {
    "PS-1": { card: "PS-1", slice: "S1", commit: "a".repeat(40), checks: {
      a1: { command: "bun test", state: "passed", detail: "Exit 0" }, a2: { command: "old check", state: "failed" },
    } },
    "PS-2": { card: "PS-9", slice: "S9", commit: "9".repeat(40), checks: { a1: { command: "bun test", state: "failed" } } },
  });
  expect(rows.map(row => row.state)).toEqual(["unverified", "unverified"]);
  expect(rows[0]!.checks.map(check => check.automatic?.state)).toEqual(["passed", undefined, undefined]);
  expect(rows[0]!.run?.commit).toBe("a".repeat(40));
  expect(rows[1]!.run).toBeUndefined();
});

it("keeps a failed verdict and a running check distinct", () => {
  const rows = cardVerifications([card("PS-1", "review", [item("a1", { verified: { ...proof, result: "fail", note: "Output differs" } })]),
    card("PS-2", "review", [item("a1")])], {
    "PS-2": { card: "PS-2", slice: "S2", commit: "b".repeat(40), checks: { a1: { command: "bun test", state: "running" } } },
  });
  expect(rows.map(row => row.state)).toEqual(["failed", "running"]);
  expect(rows[0]!.checks[0]!.verified?.note).toBe("Output differs");
  const completed = cardVerifications([card("PS-3", "done", [item("a1", { verified: proof })]), card("PS-4", "done", [])]);
  expect(verify().module.tile!({ ok: true, cards: [...rows, ...completed], problems: [] })).toMatchObject({ label: "Completed cards verified", value: "1 of 2" });
});
