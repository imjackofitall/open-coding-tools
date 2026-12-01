// This repo's own display, as it loads with no environment set: its trail and fault log from the root
// kitchen.config, and nothing on any page called sample.
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import type { ModuleDef, Ran } from "./core/contract";
import { readText } from "./core/sources/files";
import config, { commands, modules } from "./dash.config";

test("DASH-54 this repo's display reads this repo's trail and faults and never says sample", () => {
  const root = config.repo.root;
  const byId = new Map<string, ModuleDef<any, any>>(modules.map((m) => [m.id, m]));
  expect(config.kitchen).toBe("open-coding-tools");
  expect(config.modules.filter((id) => !byId.has(id))).toEqual([]);

  const argv = commands.trail!.argv;
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: root, encoding: "utf8" });
  const ran: Ran = { done: true, code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr, at: 1 };
  const trail = byId.get("trail")!.derive({ trail: ran });
  expect(trail).toMatchObject({ ok: true, dir: "work/trail" });
  expect(trail.orders.map((o: { order: string }) => o.order)).toContain("kitchen-and-team");
  const faults = byId.get("faults")!.derive({ log: readText(root, "work/faults.tsv") });
  expect(faults).toMatchObject({ ok: true, file: "work/faults.tsv" });
  expect(faults.causes.length).toBeGreaterThan(0);

  for (const [m, s] of [[byId.get("trail")!, trail], [byId.get("faults")!, faults]] as const) {
    // A record may quote the word (a trail row about the sample pages); the display's own words never say it.
    const recorded = new Set<string>();
    JSON.stringify(s, (_, v) => (typeof v === "string" && recorded.add(v), v));
    expect(m.text(s).flat().filter((cell: string) => /sample/i.test(cell) && !recorded.has(cell))).toEqual([]);
  }
  for (const m of modules) expect(`${m.title} ${m.summary}`).not.toMatch(/sample/i);
});
