// `jstack results add`: one entry on the kitchen's Results page (dashboard/core/results.ts), which the display serves
// at /results and `dash open --canvas` puts in Your view before the board.
//
// Requirement: RESULTS-1 A result added is on the display's Results page, newest first
// `jstack results add --title T --text W [--image path]` SHALL append one entry to the kitchen's private records,
// <main checkout>/.scratch/results/, from the main checkout or any station of it, copying the screenshot beside it.
// The display's Results page SHALL show every entry newest first, each its title, words and screenshot, and refresh
// itself. A screenshot that is missing or not an image MUST be refused, naming it, and nothing added.
// Scenario: WHEN two results are added, the first with a screenshot THEN the page shows the second above the first, and serves the first's screenshot.
// Scenario: WHEN the screenshot named is a text file THEN the add is refused naming it, and the page shows nothing.
// Relied on: RESULTS-1 jstack results add writes an entry the display's Results page shows newest first, with its screenshot
// Relied on: RESULTS-1 a screenshot that is not an image is refused, and nothing is added
import fs from "node:fs";
import path from "node:path";
import type { Result } from "../dashboard/core/results.ts";

/** Appends a result to the kitchen at `root`, added at `at`, its screenshot copied in under a name `at` makes unique. */
export function addResult(root: string, add: { title: string; text: string; image?: string }, at: string): { entry: Result; log: string } | { refused: string } {
  if (!add.title.trim() || !add.text.trim()) return { refused: "a result needs a title and words" };
  if (add.image !== undefined && !(/\.(png|jpe?g|gif|webp)$/i.test(add.image) && fs.statSync(add.image, { throwIfNoEntry: false })?.isFile()))
    return { refused: `${add.image} is not a png, jpg, gif or webp file` };
  const dir = path.join(root, ".scratch", "results");
  fs.mkdirSync(dir, { recursive: true });
  const image = add.image === undefined ? null : `${at.replace(/\D/g, "")}-${path.basename(add.image).replace(/[^\w.-]/g, "-")}`;
  if (image) fs.copyFileSync(add.image as string, path.join(dir, image));
  const entry = { at, title: add.title, text: add.text, image };
  const log = path.join(dir, "results.jsonl");
  fs.appendFileSync(log, `${JSON.stringify(entry)}\n`);
  return { entry, log };
}
