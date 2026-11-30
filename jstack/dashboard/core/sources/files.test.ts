import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { readJson, readLines, readText } from "./files";

const scratch = path.resolve(import.meta.dirname, "../../../../.scratch/test/d2");
let root: string;
beforeEach(() => {
  fs.mkdirSync(scratch, { recursive: true });
  root = fs.mkdtempSync(path.join(scratch, "files-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

// Ported from makersketch (GLOSSBOUND-1).
test("bounded text reads accept the byte boundary and refuse larger current data", () => {
  const file = path.join(root, "glossary.md");
  const before = "é".repeat(32768);
  fs.writeFileSync(file, before);
  expect(readText(root, "glossary.md", 65536)).toMatchObject({ ok: true, value: before });
  fs.appendFileSync(file, "x");
  expect(readText(root, "glossary.md", 65536)).toMatchObject({ ok: false, why: "unreadable: larger than 65536 bytes" });
  fs.writeFileSync(file, "restored");
  expect(readText(root, "glossary.md", 65536)).toMatchObject({ ok: true, value: "restored" });
  expect(readText(root, ".", 65536).ok).toBe(false);
});

const Runs = z.object({ failed: z.array(z.string()) });

test("a missing file is named, relative to the root, never read as empty", () => {
  expect(readJson(root, "ci/runs.json", Runs)).toEqual({ ok: false, file: "ci/runs.json", why: "missing" });
});

test("a half-written JSON file keeps the last good value; a bad schema is named", () => {
  const file = path.join(root, "runs.json");
  fs.writeFileSync(file, JSON.stringify({ failed: ["lint"] }));
  expect(readJson(root, "runs.json", Runs)).toEqual({ ok: true, file: "runs.json", value: { failed: ["lint"] } });
  fs.writeFileSync(file, '{"failed": ["li');
  expect(readJson(root, "runs.json", Runs)).toEqual({ ok: true, file: "runs.json", value: { failed: ["lint"] } });
  // Read through a schema it never passed: no good value to keep, so the reason shows.
  const Other = z.object({ passed: z.number() });
  fs.writeFileSync(file, JSON.stringify({ failed: [] }));
  expect(readJson(root, "runs.json", Other)).toMatchObject({ ok: false, file: "runs.json", why: expect.stringMatching(/^fails its schema \(passed: /) });
});

test("JSON lines count schema failures as rejected and skip lines that are not JSON", () => {
  fs.writeFileSync(path.join(root, "log.jsonl"), ['{"n":1}', "> npm banner", '{"n":"two"}', '{"n":3}', '{"n":'].join("\n"));
  expect(readLines(root, "log.jsonl", z.object({ n: z.number() }))).toEqual({ ok: true, file: "log.jsonl", value: { rows: [{ n: 1 }, { n: 3 }], rejected: 1 } });
});
