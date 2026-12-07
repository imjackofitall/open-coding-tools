// The trail module on the sample kitchen's records, read through its own command, then the files and folders it
// must name rather than drop: no header, a short row, no trail in kitchen.config, a folder find cannot read.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "vitest";
import { readShared, type SharedPaths } from "../../core/config";
import type { Ran, Read } from "../../core/contract";
import { blocked, read, trail } from "./index";

const root = path.join(import.meta.dirname, "../../fixtures/kitchen");
const run = (argv: readonly string[]): Ran => {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: root, encoding: "utf8" });
  return { done: true, code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr, at: 1 };
};
const shared = (value: Record<string, string>) => ({ ok: true as const, file: "kitchen.config", value });

test("TRAILS-1 shows every row grouped by order, newest first, and names a file or row it cannot read", () => {
  const { module: mod, commands } = trail(readShared(root));
  const s = mod.derive({ trail: run(commands.trail!.argv), cards: run(commands.cards!.argv) });
  if (!s.ok) throw new Error(s.why);
  expect(s.problems).toEqual([]);
  // second-order's newest row is a day after sample-order's.
  expect(s.orders.map((o) => [o.order, o.file])).toEqual([
    ["second-order", ".plans/trail/second-order.tsv"],
    ["sample-order", ".plans/trail/sample-order.tsv"],
  ]);
  // Newest first; the two rows at 11:30 put the later line first.
  expect(s.orders[1]!.rows.map((r) => [r.line, r.result])).toEqual([[5, "PASS"], [4, "ISSUES"], [3, "PASS"], [2, "done"]]);
  // Escapes come undone, so a tab in a value is a tab again.
  expect(s.orders[0]!.rows[0]).toMatchObject({ result: "BLOCKED", evidence: "the hosted macOS run waits on the chef's approval\tnot approved yet" });
  expect(mod.tile?.(s)).toEqual({ label: "Decisions", value: 6, tone: "warn" });
  expect(mod.text(s)[0]).toEqual(["second-order", "2026-11-03T10:40:00+00:00", "lane", "BLOCKED", "S3 the install step: gates lane on clean main"]);

  const header = "ts\tphase\tdecision\twhy\tevidence\tresult";
  const out = [
    `t/a.tsv\0${header}`,
    "t/a.tsv\0" + "2026-11-01T00:00:00+00:00\tlane\tonly five\tfields\tPASS",
    "t/notes.tsv\0id\tnote",
    `t/sub/b.tsv\0${header}\tslice\toperation`,
    "t/sub/b.tsv\0" + "2026-11-01T00:00:00+00:00\tlane\ta plain sentence\tw\te\tPASS\tS9\top-1",
    "",
  ].join("\n");
  const odd = read("t", { done: true, code: 0, stdout: out, stderr: "", at: 1 });
  expect(odd).toEqual({
    ok: true,
    dir: "t",
    orders: [
      { order: "sub/b", file: "t/sub/b.tsv", rows: [{ ts: "2026-11-01T00:00:00+00:00", phase: "lane", decision: "a plain sentence", why: "w", evidence: "e", result: "PASS", slice: "S9", line: 2 }] },
      { order: "a", file: "t/a.tsv", rows: [] },
    ],
    problems: [
      { file: "t/a.tsv:2", why: "has 5 fields, not 6 to 9" },
      { file: "t/notes.tsv", why: "has no trail header (ts, phase, decision, why, evidence, result, slice, operation, request, or the first six to eight)" },
    ],
  });
  expect(mod.badge?.(odd)).toBe(2);
  expect(mod.tile?.(odd)).toMatchObject({ value: 1, tone: "warn" });
});

test("TRAILS-4 an order blocked at its newest decision waits on the chef", () => {
  const { module: mod, commands } = trail(readShared(root));
  const s = mod.derive({ trail: run(commands.trail!.argv), cards: run(commands.cards!.argv) });
  if (!s.ok) throw new Error(s.why);
  // second-order's newest row is BLOCKED, waiting on the chef's approval; sample-order's is PASS.
  expect(blocked(s).map((o) => o.order)).toEqual(["second-order"]);
  expect(mod.badge?.(s)).toBe(1);
  // An older BLOCKED row, since passed, waits on no one.
  const passed = { ...s, orders: s.orders.map((o) => ({ ...o, rows: o.rows.slice(1) })) };
  expect(mod.badge?.(passed)).toBeNull();
});

test("TRAILS-2 a trail it cannot read shows as missing, naming the file", () => {
  const missing = (paths: Read<SharedPaths>) => trail(paths).module.derive({});
  expect(missing({ ok: false, file: "kitchen.config", why: "missing" })).toEqual({ ok: false, pending: false, file: "kitchen.config", why: "missing" });
  expect(missing(shared({ faults: ".plans/faults.tsv" }))).toMatchObject({ file: "kitchen.config", why: "names no trail folder in [paths.shared]" });
  for (const bad of ["../elsewhere", "/tmp/trail", "-delete"]) {
    expect(trail(shared({ trail: bad })).commands).toEqual({});
    expect(missing(shared({ trail: bad }))).toMatchObject({ ok: false, why: `[paths.shared] trail must be a folder inside the repo, not "${bad}"` });
  }

  const { module: mod, commands } = trail(shared({ trail: "work/no-trail/" }));
  const gone = mod.derive({ trail: run(commands.trail!.argv), cards: { done: false } });
  expect(gone).toMatchObject({ ok: false, pending: false, file: "work/no-trail/", why: expect.stringContaining("No such file or directory") });
  expect(mod.badge?.(gone)).toBe("missing");
  expect(mod.tile?.(gone)).toMatchObject({ value: "missing", tone: "bad" });
  expect(mod.derive({ trail: { done: false } })).toMatchObject({ ok: false, pending: true });
});
