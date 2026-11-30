// The orders module through the `.plans/<area>/` adapter: the real commands on the fixtures, then the
// cases that would hide work from the chef (a parked area raising items, a broken file shown as empty).
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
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

describe("orders derive, .plans/<area>/ adapter", () => {
  it("reads the real shape and puts what waits on the chef first, parked areas last", () => {
    const adapter = plansAreas({ dir: "fixtures/", waiting: /^gate\b|\bthe developer\b/i });
    const mod = orders(adapter);
    const s = mod.derive({ areas: run(adapter.commands["orders-areas"]!.argv), plans: run(adapter.commands["orders-plans"]!.argv) });
    if (!s.ok) throw new Error(s.why);
    expect(s.problems).toEqual([]);
    expect(s.first.map((i) => [i.id, i.needs])).toEqual([["STU019", "chef"], ["STU020", "chef"]]);
    expect(s.areas.map((a) => [a.title, a.prefix, a.parked, a.next])).toEqual([
      ["Studio", "STU", false, "Pick up STU002 Direct modulation assignment."],
      ["Rob suite", "ROB", true, "Parked."],
    ]);
    expect(s.areas[0]!.items.map((i) => `${i.id} ${i.status}`)).toEqual(["STU019 gate", "STU020 open", "STU002 queued", "STU001 deferred"]);
    expect(s.areas[0]!.items[0]!.note).toBe("Gate, needs a Windows machine and DAWs.");
    expect(mod.badge?.(s)).toBe(2);

    // Without the kitchen's own words, only a Gate waits on the chef.
    const plain = plansAreas({ dir: "fixtures" });
    const p = orders(plain).derive({ areas: run(plain.commands["orders-areas"]!.argv), plans: run(plain.commands["orders-plans"]!.argv) });
    expect(p.ok && p.first.map((i) => i.id)).toEqual(["STU019"]);
  });

  it("never raises a parked area's items; blocked comes after what waits on the chef", () => {
    const mod = orders(plansAreas({ dir: "p" }));
    const areas = out("p/a/README.md", readme("deferred")) + out("p/a/issues.md", "| Id | Issue | State |\n| --- | --- | --- |\n| A001 | x | Gate, hardware |") +
      out("p/b/README.md", readme("active")) + out("p/b/issues.md", "| Id | Issue | State |\n|---|---|---|\n| B003 | y | Gate. |");
    const plans = out("p/b/plans/B001 - z.md", "---\nid: B001\ntitle: z\nstatus: blocked\n---") + out("p/b/plans/B002 - gone.md", "---\nid: B002\nstatus: done\n---");
    const s = mod.derive({ areas: ran(areas), plans: ran(plans) });
    expect(s.ok && s.first.map((i) => i.id)).toEqual(["B003", "B001"]);
    expect(s.ok && s.areas.flatMap((a) => a.items.map((i) => i.id))).toEqual(["B003", "B001", "A001"]);
  });

  it("shows a missing folder or a broken file as Missing, naming it, never as an empty board", () => {
    const mod = orders(plansAreas({ dir: "p" }));
    const gone = mod.derive({ areas: ran("", 1, "find: p: No such file or directory\n"), plans: ran("", 1, "find: p: No such file or directory\n") });
    expect(gone).toMatchObject({ ok: false, pending: false, file: "p/", why: expect.stringContaining("No such file") });
    expect(mod.badge?.(gone)).toBe("missing");

    const areas = out("p/a/README.md", "---\ntitle: A\nstatus: active\n---");
    const plans = out("p/a/plans/A001 - x.md", "---\nid: A001\nstatus: open") + out("p/c/plans/C001 - y.md", "---\nid: C001\nstatus: open\n---");
    const s = mod.derive({ areas: ran(areas), plans: ran(plans) });
    expect(s.ok && s.problems).toEqual([
      { file: "p/a/README.md", why: "frontmatter has no prefix" },
      { file: "p/a/plans/A001 - x.md", why: "frontmatter is not closed in the 3 lines read" },
      { file: "p/c/README.md", why: "missing" },
    ]);

    expect(mod.badge?.(mod.derive({ areas: { done: false }, plans: ran("") }))).toBeNull();
  });

  it("refuses a plans folder find could take as an option or that leaves the repo", () => {
    for (const dir of ["-delete", "/etc", "../x", ""]) expect(() => plansAreas({ dir })).toThrow();
  });
});
