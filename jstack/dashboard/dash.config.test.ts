// This repo's own display, as it loads with no sample flag: the trail and fault log its root's kitchen.config
// names, and nothing on any page called sample. The root is a kitchen of the test's own, so the test holds
// however this repo's trail files are named, renamed or archived.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import type { ModuleDef, Ran } from "./core/contract";
import { readText } from "./core/sources/files";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "dash-54-"));
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
const put = (rel: string, lines: string[]) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), lines.join("\n") + "\n");
};

test("DASH-54 this repo's display reads this repo's trail and faults and never says sample", async () => {
  // Folders and an order file no code names: the display finds them only through kitchen.config.
  put("kitchen.config", ["[paths.shared]", 'trail = "records/decisions"', 'faults = "records/fault-log.tsv"']);
  put("records/decisions/any-order-name.tsv", ["ts\tphase\tdecision\twhy\tevidence\tresult\tslice", "2026-11-01T10:00:00+00:00\tlane\tships the page\tits check passed\tchecks/X1.sh exit 0\tPASS\tX1"]);
  put("records/fault-log.tsv", ["id\tdate\tsource\tcause\tstation\tfault\tchange", "F1\t2026-11-01\tlane\tskipped-check\tX1\ta check was skipped\t"]);
  vi.stubEnv("NEXT_PUBLIC_DASH_SAMPLE", undefined);
  vi.stubEnv("DASH_ROOT", root);
  // Imported here, not statically: the config reads DASH_ROOT and kitchen.config as it loads.
  const { default: config, commands, modules } = await import("./dash.config");

  const byId = new Map<string, ModuleDef<any, any>>(modules.map((m) => [m.id, m]));
  expect(config.kitchen).toBe("open-coding-tools");
  expect(config.modules.filter((id) => !byId.has(id))).toEqual([]);

  const run = (argv: readonly string[]): Ran => {
    const r = spawnSync(argv[0]!, argv.slice(1), { cwd: root, encoding: "utf8" });
    return { done: true, code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr, at: 1 };
  };
  const trail = byId.get("trail")!.derive({ trail: run(commands.trail!.argv), cards: run(commands.cards!.argv) });
  expect(trail).toMatchObject({ ok: true, dir: "records/decisions", problems: [] });
  expect(trail.orders).toMatchObject([{ order: "any-order-name", rows: [{ decision: "ships the page", result: "PASS", slice: "X1" }] }]);
  const log = byId.get("faults")!.sources.log as { path: string };
  const faults = byId.get("faults")!.derive({ log: readText(root, log.path) });
  expect(faults).toMatchObject({ ok: true, file: "records/fault-log.tsv" });
  expect(faults.causes.length).toBe(1);

  for (const [m, s] of [[byId.get("trail")!, trail], [byId.get("faults")!, faults]] as const) {
    // A record may quote the word (a trail row about the sample pages); the display's own words never say it.
    const recorded = new Set<string>();
    JSON.stringify(s, (_, v) => (typeof v === "string" && recorded.add(v), v));
    expect(m.text(s).flat().filter((cell: string) => /sample/i.test(cell) && !recorded.has(cell))).toEqual([]);
  }
  for (const m of modules) expect(`${m.title} ${m.summary}`).not.toMatch(/sample/i);
});
