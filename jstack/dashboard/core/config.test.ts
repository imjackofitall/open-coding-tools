// Read [paths.shared] alongside other tables, comments, multi-line arrays and inline tables.
// Then reject files that cannot be read in full.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { readShared, sharedPaths } from "./config";

const KITCHEN = `# A sample kitchen configuration.
[kitchen]
name = "psstack"   # [paths.shared] in a comment is not a table
jstack_version = "0.1.0"
started = 2026-12-01T09:00:00Z
max_cooks = 4

[harness.launch]
claude = 'claude --settings {settings}'
note = """
a [table] = "inside" a string"""

[paths.shared]                      # resolve from the main checkout
trail = ".plans/trail"
faults = ".plans/faults"
"odd key" = 'C:\\no\\escapes'
state = ".git/ps#locks"

[lanes.when]
validators = ["plugins/**", "common/**",
              "core/**"]            # a comment in an array

[budgets]
paid_routes_approved = [{ action = "workflow-run", cap_usd = 0 }]

[[releases]]
tag = "v1"
`;

test("DASH-53 reads [paths.shared] from a whole kitchen.config and fails one it cannot read", () => {
  expect(sharedPaths(KITCHEN)).toEqual({
    ok: true,
    file: "kitchen.config",
    value: { trail: ".plans/trail", faults: ".plans/faults", "odd key": "C:\\no\\escapes", state: ".git/ps#locks" },
  });
  // Dotted keys reach the same table.
  expect(sharedPaths('[paths]\nshared.trail = ".plans/t"\nshared.faults = ".plans/f.tsv"\n')).toMatchObject({ ok: true, value: { trail: ".plans/t", faults: ".plans/f.tsv" } });
  // No table is no shared paths, not a failure.
  expect(sharedPaths('[kitchen]\nname = "x"\n')).toEqual({ ok: true, file: "kitchen.config", value: {} });

  expect(sharedPaths('[paths.shared]\ntrail = "a"\ntrail = "b"\n')).toEqual({
    ok: false,
    file: "kitchen.config",
    why: "is not TOML the display can read (line 3: trail is set twice)",
  });
  expect(sharedPaths('[paths.shared]\ntrail = "work/trail\n')).toMatchObject({ ok: false, why: expect.stringContaining("line 2: a string that never ends") });
  expect(sharedPaths("[paths.shared]\ntrail = work/trail\n")).toMatchObject({ ok: false, why: expect.stringContaining("a value the reader does not know") });
  expect(sharedPaths('[paths.shared]\ntrail = ["work/trail"]\n')).toEqual({ ok: false, file: "kitchen.config", why: "[paths.shared] trail is not a string" });
  expect(sharedPaths('paths = "here"\n[paths.shared]\n')).toMatchObject({ ok: false, why: expect.stringContaining("paths is not a table") });

  // The sample kitchen's file, from disk; a folder with none says it is missing.
  const fixtures = path.join(import.meta.dirname, "../fixtures/kitchen");
  expect(readShared(fixtures)).toMatchObject({ ok: true, value: { trail: ".plans/trail", faults: ".plans/faults.tsv" } });
  expect(readShared(path.join(fixtures, "work"))).toEqual({ ok: false, file: "kitchen.config", why: "missing" });
});

test("R-PLANS-2 refuses a bad plans path in [paths.shared], naming the key and the fix", () => {
  for (const [key, bad, why] of [
    ["trail", "/tmp/trail", "is absolute"],
    ["trail", ".plans/../trail", "holds .."],
    ["trail", "work/trail", "leaves .plans/"],
    ["faults", "work/faults.tsv", "leaves .plans/"],
    ["faults", ".plans", "leaves .plans/"],
    ["faults", ".plans/./faults.tsv", "leaves .plans/"],
    ["trail", ".plans/menus/trail", "names the reserved path menus"],
    ["faults", ".plans/cutover.json", "names the reserved path cutover.json"],
  ]) {
    const read = sharedPaths(`[paths.shared]\n${key} = "${bad}"\n`);
    expect(read).toMatchObject({ ok: false, file: "kitchen.config", why: expect.stringContaining(`[paths.shared] ${key} = "${bad}" ${why}: `) });
  }
  // A good plans key and a key that is not a plans key read as written.
  expect(sharedPaths('[paths.shared]\ntrail = ".plans/trail/"\ntodos = "../todos"\n')).toMatchObject({ ok: true, value: { trail: ".plans/trail/", todos: "../todos" } });

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plans-"));
  fs.mkdirSync(path.join(root, ".plans"));
  fs.symlinkSync(os.tmpdir(), path.join(root, ".plans", "linked"));
  fs.writeFileSync(path.join(root, "kitchen.config"), '[paths.shared]\nfaults = ".plans/linked/faults.tsv"\n');
  expect(readShared(root)).toMatchObject({ ok: false, why: expect.stringContaining('faults = ".plans/linked/faults.tsv" passes through the symbolic link') });
  fs.rmSync(root, { recursive: true });
});
