// What would point the executive chef at the wrong cook or the wrong files: a ps line misread, another slice's
// cook taken for this one, or an owned folder matching a path beside it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cookOf, overlaps, parsePs } from "./kitchen.ts";

const PS = `  501 Tue Dec  1 12:19:12 2026 omp --auto-approve --config .omp/cook.yml --max-cost 8 @/k/.scratch/orchestration/sent/L-NT2.md
  502 Tue Dec  1 12:25:49 2026 omp --auto-approve --config .omp/cook.yml --max-cost 15 @/k/.scratch/orchestration/sent/NT2.md
  503 Tue Dec  1 12:30:00 2026 less /k/.scratch/orchestration/sent/NT2.md
  504 Mon Nov 30 15:46:45 2026 omp
  505 Tue Dec  1 09:00:00 2026 omp @/k/.scratch/orchestration/slices/OLD1.md`;

test("a slice's cook is the oldest process on its brief, and L-NT2's cook is not NT2's", () => {
  const procs = parsePs(PS);
  assert.equal(procs.length, 5);
  assert.equal(procs[0].start, new Date(2026, 11, 1, 12, 19, 12).getTime());
  assert.equal(cookOf(procs, "NT2")?.pid, 502);
  assert.equal(cookOf(procs, "L-NT2")?.pid, 501);
  assert.equal(cookOf(procs, "OLD1")?.pid, 505);
  assert.equal(cookOf(procs, "NT")?.pid, undefined);
});

test("an owned folder holds what is under it, and nothing beside it", () => {
  const changed = ["jstack/cli/jstack.ts", "jstack/cli2/x.ts", "jstack/executive-chef/a.ts", ".omp/config.yml", "docs/a.md"];
  assert.deepEqual(overlaps(["jstack/executive-chef/", "jstack/cli", ".omp/"], changed), [".omp/config.yml", "jstack/cli/jstack.ts", "jstack/executive-chef/a.ts"]);
  assert.deepEqual(overlaps(["docs/a.md"], changed), ["docs/a.md"]);
  assert.deepEqual(overlaps(["docs/a"], changed), []);
});
