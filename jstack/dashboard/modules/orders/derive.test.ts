// The orders module through the `.plans/<area>/` adapter: the real commands on the fixtures, then the
// cases that would hide work from the chef (a parked area raising items, a broken file shown as empty,
// a status no lane names).
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Ran } from "../../core/contract";
import type { Point } from "../../core/history";
import type { Orders } from "./index";
import orders from "./index";
import plansAreas from "./plans-areas";

const here = path.dirname(fileURLToPath(import.meta.url));
const ran = (stdout: string, code = 0, stderr = "") => ({ done: true as const, code, stdout, stderr, at: 1 });
const run = (argv: readonly string[]) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: here, encoding: "utf8" });
  return ran(r.stdout, r.status ?? 1, r.stderr);
};
/** grep -H --null output for one file. */
const out = (file: string, text: string) => text.split("\n").map((l) => `${file}\0${l}\n`).join("");
const readme = (status: string) => `---\ntitle: T\nprefix: X\nstatus: ${status}\n---\n# T`;
type Derives = { derive: (s: { areas: Ran; plans: Ran; history: Record<string, Point[]> }) => Orders };
const derive = (mod: Derives, areas: Ran, plans: Ran, history: Record<string, Point[]> = {}) => mod.derive({ areas, plans, history });

describe("orders derive, .plans/<area>/ adapter", () => {
  it("reads the real shape and puts what waits on the chef first, parked areas last", () => {
    const adapter = plansAreas({ dir: "fixtures/", waiting: /^gate\b|\bthe developer\b/i });
    const mod = orders(adapter);
    const s = derive(mod, run(adapter.commands["orders-areas"]!.argv), run(adapter.commands["orders-plans"]!.argv));
    if (!s.ok) throw new Error(s.why);
    expect(s.problems).toEqual([]);
    expect(s.first.map((i) => [i.id, i.needs])).toEqual([["STU019", "chef"], ["STU020", "chef"]]);
    expect(s.areas.map((a) => [a.title, a.prefix, a.parked, a.next])).toEqual([
      ["Studio", "STU", false, "Pick up STU002 Direct modulation assignment."],
      ["Rob suite", "ROB", true, "Parked."],
    ]);
    expect(s.areas[0]!.items.map((i) => `${i.id} ${i.status} ${i.lane}`)).toEqual(["STU019 gate gated", "STU020 open next", "STU002 queued backlog", "STU001 deferred backlog"]);
    expect(s.areas[0]!.items[0]!.note).toBe("Gate, needs a Windows machine and DAWs.");
    expect(mod.badge?.(s)).toBe(2);

    // Without the kitchen's own words, only a Gate waits on the chef.
    const plain = plansAreas({ dir: "fixtures" });
    const p = derive(orders(plain), run(plain.commands["orders-areas"]!.argv), run(plain.commands["orders-plans"]!.argv));
    expect(p.ok && p.first.map((i) => i.id)).toEqual(["STU019"]);
  });

  it("never raises a parked area's items; blocked comes after what waits on the chef", () => {
    const mod = orders(plansAreas({ dir: "p" }));
    const areas = out("p/a/README.md", readme("deferred")) + out("p/a/issues.md", "| Id | Issue | State |\n| --- | --- | --- |\n| A001 | x | Gate, hardware |") +
      out("p/b/README.md", readme("active")) + out("p/b/issues.md", "| Id | Issue | State |\n|---|---|---|\n| B003 | y | Gate. |");
    const plans = out("p/b/plans/B001 - z.md", "---\nid: B001\ntitle: z\nstatus: blocked\n---") + out("p/b/plans/B002 - gone.md", "---\nid: B002\nstatus: done\n---");
    const s = derive(mod, ran(areas), ran(plans));
    expect(s.ok && s.first.map((i) => i.id)).toEqual(["B003", "B001"]);
    expect(s.ok && s.areas.flatMap((a) => a.items.map((i) => i.id))).toEqual(["B003", "B001", "A001"]);
  });

  it("puts every live item in one lane, a status no lane names in Other, and counts only live items", () => {
    const mod = orders(plansAreas({ dir: "p" }), { lanes: [{ key: "doing", name: "Doing", statuses: ["in-progress"] }, { key: "todo", name: "To do", statuses: ["open"] }] });
    const areas = out("p/a/README.md", readme("active")) + out("p/a/issues.md", "| Id | Issue | State |\n|---|---|---|\n| A003 | x | Open |\n| A004 | y | Gate, the chef |") +
      out("p/z/README.md", readme("parked")) + out("p/z/issues.md", "| Id | Issue | State |\n|---|---|---|\n| Z001 | x | Odd |");
    const plans = out("p/a/plans/A001 - x.md", "---\nid: A001\nstatus: in progress\nupdated: 2026-11-29\n---") + out("p/a/plans/A002 - y.md", "---\nid: A002\nstatus: someday\n---");
    const history = { "orders.open": [{ t: 1, v: 3 }] };
    const s = derive(mod, ran(areas), ran(plans), history);
    if (!s.ok) throw new Error(s.why);
    expect(s.lanes.map((l) => l.key)).toEqual(["doing", "todo", "other"]);
    expect(s.areas[0]!.items.map((i) => `${i.id} ${i.lane}`).sort()).toEqual(["A001 doing", "A002 other", "A003 todo", "A004 other"]);
    expect(s.areas[0]!.items.find((i) => i.id === "A001")!.updated).toBe("2026-11-29");
    expect(mod.tile?.(s)).toMatchObject({ label: "Waiting on you", value: 1, metric: { value: 4, unit: "open", trend: history["orders.open"], good: "down" } });
    expect(mod.record?.(s)).toEqual({ "orders.open": 4, "orders.waiting": 1, "orders.inProgress": 1 });

    // With every status in a lane, no Other lane is drawn.
    const tidy = derive(mod, ran(out("p/a/README.md", readme("active"))), ran(out("p/a/plans/A001 - x.md", "---\nid: A001\nstatus: open\n---")));
    expect(tidy.ok && tidy.lanes.map((l) => l.key)).toEqual(["doing", "todo"]);
  });

  it("shows a missing folder or a broken file as Missing, naming it, never as an empty board", () => {
    const mod = orders(plansAreas({ dir: "p" }));
    const gone = derive(mod, ran("", 1, "find: p: No such file or directory\n"), ran("", 1, "find: p: No such file or directory\n"));
    expect(gone).toMatchObject({ ok: false, pending: false, file: "p/", why: expect.stringContaining("No such file") });
    expect(mod.badge?.(gone)).toBe("missing");
    expect(mod.record?.(gone)).toEqual({});

    const areas = out("p/a/README.md", "---\ntitle: A\nstatus: active\n---");
    const plans = out("p/a/plans/A001 - x.md", "---\nid: A001\nstatus: open") + out("p/c/plans/C001 - y.md", "---\nid: C001\nstatus: open\n---");
    const s = derive(mod, ran(areas), ran(plans));
    expect(s.ok && s.problems).toEqual([
      { file: "p/a/README.md", why: "the front matter has no prefix" },
      { file: "p/a/plans/A001 - x.md", why: "the front matter is not closed in the 3 lines read" },
      { file: "p/c/README.md", why: "missing" },
    ]);

    expect(mod.badge?.(derive(mod, { done: false }, ran("")))).toBeNull();
  });

  it("refuses a plans folder find could take as an option or that leaves the repo", () => {
    for (const dir of ["-delete", "/etc", "../x", ""]) expect(() => plansAreas({ dir })).toThrow();
  });
});
