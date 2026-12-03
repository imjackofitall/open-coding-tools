import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileViews } from "./files.ts";
import { openHost } from "./host.ts";
import { Refusal } from "./refusal.ts";

const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64" };

function workspace(t: TestContext) {
  const root = mkdtempSync("/private/tmp/chipolata-source-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "workspace");
  mkdirSync(dir);
  return { root, dir };
}

test("literal search exposes exact editable anchors only when sent, including after a multi-range save", mac, t => {
  const { dir } = workspace(t);
  const path = "source.txt";
  writeFileSync(join(dir, path), "\uFEFFNeed.le first\r\nneed.le case\r\nNeedXle wildcard\r\nNeed.le last");
  const files = fileViews(openHost({ root: dir, mode: "workspace-write" }));
  const [page] = files.search("Need.le").matches;
  assert.ok(page);
  assert.deepEqual(page.lines.map(line => line.line), [1, 4]);
  const ranges = page.lines.map(line => ({
    first: line.line, last: line.line, firstHash: line.anchor, lines: [line.line === 1 ? "first" : "last"],
  })).reverse();
  assert.throws(() => files.editRanges(path, page.tag, ranges), { code: "anchors-unseen" });
  files.expose(page);
  const change = files.editRanges(path, page.tag, ranges);
  assert.equal(files.readText(path), "\uFEFFfirst\r\nneed.le case\r\nNeedXle wildcard\r\nlast");
  const fresh = change.excerpts.find(excerpt => excerpt.lines.some(line => line.line === 4));
  assert.ok(fresh);
  const update = [{ first: 4, last: 4, firstHash: fresh.lines[0]!.anchor, lines: ["done"] }];
  assert.throws(() => files.editRanges(path, fresh.tag, update), { code: "anchors-unseen" });
  files.expose(fresh);
  files.editRanges(path, fresh.tag, update);
  assert.equal(files.readText(path), "\uFEFFfirst\r\nneed.le case\r\nNeedXle wildcard\r\ndone");
});

test("discovery filters links, private paths, ignored files, build trees and oversized lines", mac, t => {
  const { root, dir } = workspace(t);
  writeFileSync(join(root, "outside.txt"), "needle outside\n");
  symlinkSync(join(root, "outside.txt"), join(dir, "alias.txt"));
  symlinkSync(root, join(dir, "linked-dir"));
  writeFileSync(join(dir, ".ENV.local"), "needle secret\n");
  writeFileSync(join(dir, ".gitignore"), "*.ignored\n!keep.ignored\n");
  writeFileSync(join(dir, "hidden.ignored"), "needle ignored\n");
  writeFileSync(join(dir, "keep.ignored"), "needle public\n");
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "node_modules", "dependency.txt"), "needle dependency\n");
  writeFileSync(join(dir, "source.txt"), `needle ${"x".repeat(3000)}\nneedle visible\n`);
  const files = fileViews(openHost({ root: dir, mode: "read-only" }));
  assert.deepEqual(files.list().entries.map(entry => entry.path), [".gitignore", "keep.ignored", "source.txt"]);
  assert.deepEqual(files.search("needle").matches.map(({ path, lines }) => [path, lines.map(line => line.text)]), [
    ["keep.ignored", ["needle public\n"]], ["source.txt", ["needle visible\n"]],
  ]);
  for (const path of ["../outside.txt", "alias.txt", "linked-dir", ".ENV.local"]) {
    assert.throws(() => files.list(path), Refusal);
    assert.throws(() => files.search("needle", path), Refusal);
  }
});

test("an unseen second range returns current evidence and leaves the first range untouched", mac, t => {
  const { dir } = workspace(t);
  const path = "source.txt";
  writeFileSync(join(dir, path), "first\nunchanged\nlast\n");
  const files = fileViews(openHost({ root: dir, mode: "workspace-write" }));
  const page = files.read(path, 1, 1);
  files.expose(page);
  const ranges = [{ first: 1, last: 1, lines: ["new first"] }, { first: 3, last: 3, lines: ["new last"] }];
  assert.throws(() => files.editRanges(path, page.tag, ranges), (error: unknown) => {
    assert.ok(error instanceof Refusal);
    assert.equal(error.code, "anchors-unseen");
    assert.equal(error.evidence?.tag, page.tag);
    assert.deepEqual(error.evidence?.lines.map(line => [line.line, line.text]), [[3, "last\n"]]);
    return true;
  });
  assert.equal(files.readText(path), "first\nunchanged\nlast\n");
});
