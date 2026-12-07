// The faults module on the sample kitchen's fault log, read from disk as the sampler reads it, then the rows and
// files it must name rather than drop.
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { readShared, type SharedPaths } from "../../core/config";
import type { Read } from "../../core/contract";
import { readText } from "../../core/sources/files";
import { CAUSES, check, faults, read } from "./index";

const root = path.join(import.meta.dirname, "../../fixtures/kitchen");
const shared = (value: Record<string, string>) => ({ ok: true as const, file: "kitchen.config", value });
const HEADER = "id\tdate\tsource\tcause\tstation\tfault\tchange";
const log = (...rows: string[]) => ({ ok: true as const, file: "f.tsv", value: [HEADER, ...rows, ""].join("\n") });

test("FAULTS-1 groups faults by cause with each cause's count and change, open causes first", () => {
  const mod = faults(readShared(root));
  const s = mod.derive({ log: readText(root, ".plans/faults.tsv") });
  if (!s.ok) throw new Error(s.why);
  const change = "every lane runs on a clean worktree of main (test.sh --at)";
  // The cause no change has removed comes first; then by count.
  expect(s.causes.map((c) => [c.cause, c.faults.map((f) => f.id), c.open, c.changes])).toEqual([
    ["built-before-research", ["F2", "F4"], 2, []],
    ["verified-in-dirty-checkout", ["F1", "F3"], 0, [change]],
    ["gated-command-stalls-cook", ["F5"], 0, ["cooks never run a command on the sign-off list"]],
  ]);
  expect(s.problems).toEqual([]);
  expect(mod.badge?.(s)).toBe(1);
  expect(mod.tile?.(s)).toEqual({ label: "Causes not removed", value: 1, tone: "warn" });
  expect(mod.text(s)[1]).toEqual(["verified-in-dirty-checkout", "2 faults", "removed", change]);

  // A cause one change removed only some of is still open; a short row or one without a cause is named.
  const part = read(log("F10\td\tchef\tslow\tS1\tx\tcache it", "F9\td\tchef\tslow\tS2\ty\t", "F11\td\tchef\tslow\tS3", "F12\td\tchef\t\tS3\tz\t"));
  expect(part).toMatchObject({
    ok: true,
    causes: [{ cause: "slow", open: 1, changes: ["cache it"], faults: [{ id: "F9", line: 3 }, { id: "F10", line: 2 }] }],
    problems: [
      { file: "f.tsv:4", why: "has 5 columns, not 7" },
      { file: "f.tsv:5", why: "needs an id and a cause" },
    ],
  });
  expect(mod.text(part)[2]).toEqual(["slow", "2 faults", "1 open", "cache it"]);
  const calm = read(log("F1\td\tchef\tslow\tS1\tx\tcache it"));
  expect(mod.badge?.(calm)).toBeNull();
  expect(mod.tile?.(calm)).toMatchObject({ value: 0, tone: "ok" });
});

test("a quoted fault reads as written", () => {
  const s = read(log(
    'F1\td\tchef\tbuilt-before-research\tS1\t"a ""my job"" charter"\t',
    'F2\td\tchef\tbuilt-before-research\tS1\ta "my job" charter\t',
    'F3\td\tchef\tbuilt-before-research\tS1\t"""my job"""\t',
  ));
  if (!s.ok) throw new Error(s.why);
  expect(s.causes.flatMap((c) => c.faults.map((f) => f.fault))).toEqual(['a "my job" charter', 'a "my job" charter', '"my job"']);
});

test("FAULTS-2 a fault log it cannot read shows as missing, naming the file", () => {
  const at = (paths: Read<SharedPaths>, source?: Read<string>) => faults(paths).derive(source ? { log: source } : {});
  expect(at({ ok: false, file: "kitchen.config", why: "missing" })).toEqual({ ok: false, file: "kitchen.config", why: "missing" });
  expect(at(shared({ trail: ".plans/trail" }))).toEqual({ ok: false, file: "kitchen.config", why: "names no fault log in [paths.shared] (faults)" });
  for (const bad of ["../faults.tsv", "/etc/faults.tsv"]) {
    expect(faults(shared({ faults: bad })).sources).toEqual({});
    expect(at(shared({ faults: bad }))).toMatchObject({ why: `[paths.shared] faults must be a file inside the repo, not "${bad}"` });
  }
  const gone = at(shared({ faults: "work/none.tsv" }), readText(root, "work/none.tsv"));
  expect(gone).toEqual({ ok: false, file: "work/none.tsv", why: "missing" });
  expect(faults(shared({ faults: "x" })).badge?.(gone)).toBe("missing");
  expect(read({ ok: true, file: ".plans/trail/sample-order.tsv", value: "ts\tphase\n" })).toEqual({
    ok: false,
    file: ".plans/trail/sample-order.tsv",
    why: "has no fault log header (id, date, source, cause, station, fault, change)",
  });
});

test("FAULTS-4 a source or cause off its list, or a fault no trail row names, is a problem naming its line", () => {
  const s = read(log("F1\td\tchef\tbuilt-before-research\tS1\tx\t", "F2\td\tself\tmy-own-cause\tS2\ty\t", "F3\td\tlane\tcheck-missed-it\tS3\tz\t", "F3-correction\td\tcoordinator\tcook-unseen\tS3\tw\t"));
  if (!s.ok) throw new Error(s.why);
  // F3 is named only inside F30 and F3-correction's own name, which do not name F3.
  const trail = ["2026-12-01\treview\tfiled F1 and F2\t\t\tdone", "2026-12-01\treview\tF30 and F3-correction\t\t\tdone"];
  expect(check(s, trail)).toEqual([
    { file: "f.tsv:3", why: 'F2: source "self" is not one of chef, lane, rediscovered, coordinator' },
    { file: "f.tsv:3", why: `F2: cause "my-own-cause" is not one of ${Object.keys(CAUSES).join(", ")}` },
    { file: "f.tsv:4", why: "F3: no trail row names it" },
  ]);
  expect(Object.keys(CAUSES).length).toBeLessThanOrEqual(10);
});

test("FAULTS-4 a kitchen's fault log is checked against every trail row, both found through kitchen.config", () => {
  const paths = readShared(root);
  if (!paths.ok || !paths.value.faults || !paths.value.trail) throw new Error("kitchen.config [paths.shared] names no faults or trail");
  const s = read(readText(root, paths.value.faults));
  if (!s.ok) throw new Error(s.why);
  const dir = path.join(root, paths.value.trail);
  const trail = fs.readdirSync(dir).filter((f) => f.endsWith(".tsv")).flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n"));
  // The sample predates the lists: two of its causes are off them, and its trail names no fault.
  const off = (id: string, cause: string) => `${id}: cause "${cause}" is not one of ${Object.keys(CAUSES).join(", ")}`;
  const unnamed = (id: string) => `${id}: no trail row names it`;
  expect(check(s, trail).map((p) => `${p.file} ${p.why}`)).toEqual([
    `.plans/faults.tsv:2 ${off("F1", "verified-in-dirty-checkout")}`,
    `.plans/faults.tsv:2 ${unnamed("F1")}`,
    `.plans/faults.tsv:3 ${unnamed("F2")}`,
    `.plans/faults.tsv:4 ${off("F3", "verified-in-dirty-checkout")}`,
    `.plans/faults.tsv:4 ${unnamed("F3")}`,
    `.plans/faults.tsv:5 ${unnamed("F4")}`,
    `.plans/faults.tsv:6 ${off("F5", "gated-command-stalls-cook")}`,
    `.plans/faults.tsv:6 ${unnamed("F5")}`,
  ]);
});
