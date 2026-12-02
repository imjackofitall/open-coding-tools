// What would keep a result from the chef: an entry written where the display does not read, shown oldest first, its
// screenshot not served, or a bad screenshot half added. The CLI runs in a throwaway git checkout, and the page is
// read through the display's own handler.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { serveResults } from "../dashboard/core/results.ts";
import { nativeTool } from "./entry.ts";

const JSTACK = nativeTool("jstack", fileURLToPath(import.meta.url));
// A PNG's signature: enough for the bytes served to be told from any other file's.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function kitchen(run: (root: string, add: (...args: string[]) => number | null) => Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "results-")));
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  const add = (...args: string[]) => spawnSync(JSTACK, ["results", "add", ...args], { cwd: root, encoding: "utf8" }).status;
  return run(root, add).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

test("RESULTS-1 jstack results add writes an entry the display's Results page shows newest first, with its screenshot", () =>
  kitchen(async (root, add) => {
    fs.writeFileSync(path.join(root, "shot.png"), PNG);
    const codes = [add("--title", "First plate", "--text", "Landed `abc123`.", "--image", "shot.png"), add("--title", "Second plate", "--text", "No screenshot.")];
    const page = await (await serveResults(root, [])).text();
    const src = /<img src="\/results\/([^"]+)"/.exec(page)?.[1] ?? "";
    const shot = Buffer.from(await (await serveResults(root, [src])).arrayBuffer());
    assert.deepEqual([codes, page.indexOf("Second plate") < page.indexOf("First plate"), shot.equals(PNG)], [[0, 0], true, true]);
  }));

test("RESULTS-1 a screenshot that is not an image is refused, and nothing is added", () =>
  kitchen(async (root, add) => {
    fs.writeFileSync(path.join(root, "notes.txt"), "not a picture");
    const code = add("--title", "A plate", "--text", "Words.", "--image", "notes.txt");
    const page = await (await serveResults(root, [])).text();
    assert.deepEqual([code, page.includes("A plate")], [2, false]);
  }));
