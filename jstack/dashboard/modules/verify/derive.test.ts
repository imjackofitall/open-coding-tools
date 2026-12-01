// The verify list: what waits on the chef comes first, then newest claim first; a pass leaves the list; a
// look item on a card in review waits on the chef with no claim, and a claimed command item waits on its command
// (`jstack card verify`, VERIFY-3), not on him; idea cards stay out unless an agent claimed one of their items. The
// tile, badge and record count only what waits on the chef.
import { describe, expect, it } from "vitest";
import type { Card, Item } from "../../core/cards";
import verify, { queue, type Verify } from "./index";

const item = (id: string, more: Partial<Item> = {}): Item => ({ id, text: `criterion ${id}`, how: "command", command: "npm test", claim: null, verified: null, ...more });
const claim = (at: string, result: "pass" | "fail" = "pass") => ({ result, evidence: "logs/test.txt", by: "cook-1", at, note: null });
const card = (id: string, status: Card["status"], acceptance: Item[]): Card => ({
  id, title: `Card ${id}`, area: "studio", status, owner: "Ben", agent: "cook-1", estimate: null, priority: null,
  created: "2026-11-30T00:00:00Z", updated: "2026-11-30T01:00:00Z", archived: null, acceptance, suggestions: [], log: [], body: "", file: `.plans/studio/cards/${id}.md`,
});

describe("queue", () => {
  const rows = queue([
    card("PS-1", "review", [
      item("a1", { claim: claim("2026-11-30T10:00:00Z") }),
      item("a2", { claim: claim("2026-11-30T09:00:00Z"), verified: { result: "pass", by: "Ben", at: "2026-11-30T09:30:00Z", note: null } }),
      item("a3", { how: "look", command: null }),
    ]),
    card("PS-2", "doing", [
      item("a1", { claim: claim("2026-11-30T11:00:00Z", "fail") }),
      item("a2"),
      item("a3", { verified: { result: "fail", by: "Ben", at: "2026-11-30T08:00:00Z", note: "still slow" } }),
    ]),
    card("PS-3", "idea", [item("a1")]),
    card("PS-4", "idea", [item("a1", { claim: claim("2026-11-30T12:00:00Z") })]),
  ]);
  const keys = rows.map((r) => `${r.card}/${r.item}${r.yours ? " yours" : ""}`);

  it("puts the chef's items first, newest claim first, and leaves passes and idea cards out", () => {
    expect(keys).toEqual(["PS-1/a3 yours", "PS-4/a1", "PS-2/a1", "PS-1/a1", "PS-2/a2", "PS-2/a3"]);
  });

  it("keeps a fail verdict so the chef sees why it went back", () => {
    expect(rows.find((r) => r.card === "PS-2" && r.item === "a3")?.failed?.note).toBe("still slow");
    expect(rows.find((r) => r.card === "PS-2" && r.item === "a1")?.claim?.result).toBe("fail");
  });

  it("carries the card's updated as the verdict's stale check", () => {
    expect(rows.every((r) => r.seen === "2026-11-30T01:00:00Z")).toBe(true);
  });

  it("counts only what waits on the chef in the tile, badge and record", () => {
    const { module } = verify({ chef: "Ben" });
    const s: Verify = { ok: true, rows, problems: [], trend: [] };
    expect(module.tile!(s)).toMatchObject({ label: "Waiting for your verdict", value: 1, tone: "warn", metric: { value: 1, good: "down" } });
    expect(module.badge!(s)).toBe(1);
    expect(module.record!(s)).toEqual({ "verify.waiting": 1 });
    const calm: Verify = { ok: true, rows: [], problems: [], trend: [] };
    expect(module.tile!(calm)).toMatchObject({ value: 0, tone: "ok" });
    expect(module.badge!(calm)).toBeNull();
  });
});
