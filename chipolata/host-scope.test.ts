import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openHost } from "./host.ts";

const mac = { skip: process.platform !== "darwin" || process.arch !== "arm64" };

function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync("/private/tmp/chipolata-scope-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("an exact file and a declared subtree accept writes without narrowing reads", mac, (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "src", "nested"), { recursive: true });
  writeFileSync(join(root, "notes.txt"), "before");
  writeFileSync(join(root, "outside.txt"), "visible");
  const host = openHost({ root, mode: "workspace-write", paths: ["notes.txt", "src/"] });
  host.write("notes.txt", "after", host.read("notes.txt").snapshot);
  host.write("src/nested/add.ts", "new", null);
  assert.equal(host.read("notes.txt").text, "after");
  assert.equal(host.read("src/nested/add.ts").text, "new");
  assert.equal(host.read("outside.txt").text, "visible");
});

test("scoped writes reject sibling prefixes, protected files and path aliases", mac, (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "src-backup"));
  writeFileSync(join(root, "src", "main.ts"), "unchanged");
  symlinkSync("../src-backup", join(root, "src", "alias"));
  const host = openHost({ root, mode: "workspace-write", paths: ["src/", "notes.txt"] });
  for (const path of ["src-backup/new.ts", "notes.txt.backup", "src/../other.ts", "src/./main.ts", "src//main.ts", "src/alias/new.ts", "src/AGENTS.md", "src/.env"]) {
    assert.throws(() => host.write(path, "not authorised", null), /outside the workspace write scope|protected or invalid|invalid or linked/i, path);
  }
  if (existsSync(join(root, "src", "MAIN.ts"))) {
    assert.throws(() => host.write("src/MAIN.ts", "not authorised", host.read("src/main.ts").snapshot), /aliased workspace path/i);
  }
  assert.equal(host.read("src/main.ts").text, "unchanged");
  assert.deepEqual(host.list("src-backup").entries, []);
});

test("grant admission refuses ambiguous, protected and linked write scopes", mac, (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "src"));
  symlinkSync("src", join(root, "alias"));
  for (const scope of ["", ".", "./", "src//", "src", "../src/", "alias/", "src/AGENTS.md", ".stations/slice/", root]) {
    assert.throws(() => openHost({ root, mode: "workspace-write", paths: [scope] }), /workspace-relative|protected or invalid|invalid or linked|trailing slash/i, scope);
  }
});

test("an empty write scope allows inspection but no writes", mac, (t) => {
  const root = fixture(t);
  writeFileSync(join(root, "visible"), "readable");
  const host = openHost({ root, mode: "workspace-write", paths: [] });
  assert.throws(() => host.write("visible", "blocked", host.read("visible").snapshot), /outside the workspace write scope/i);
});

test("check snapshots detect same-length content changes even with restored mtime", mac, (t) => {
  const root = fixture(t);
  const source = join(root, "source.ts");
  const time = new Date("2025-01-01T00:00:00Z");
  writeFileSync(source, "foo");
  utimesSync(source, time, time);
  const host = openHost({ root, mode: "read-only" });
  const before = host.checkSnapshot();
  writeFileSync(source, "bar");
  utimesSync(source, time, time);
  assert.equal(statSync(source).mtimeMs, time.getTime());
  assert.notEqual(host.checkSnapshot(), before);
});

test("declared snapshot roots detect additions and deletions without including siblings", mac, (t) => {
  const root = fixture(t);
  const source = join(root, "src", "add.ts");
  const extra = join(root, "extra.ts");
  mkdirSync(join(root, "src"));
  const host = openHost({ root, mode: "read-only" });
  const initial = host.checkSnapshot(["src", "extra.ts"]);
  writeFileSync(join(root, "sibling.ts"), "unrelated");
  assert.equal(host.checkSnapshot(["extra.ts", "src"]), initial);
  writeFileSync(source, "created inside declared directory");
  const added = host.checkSnapshot(["src", "extra.ts"]);
  assert.notEqual(added, initial);
  writeFileSync(extra, "created as a declared file");
  assert.notEqual(host.checkSnapshot(["src", "extra.ts"]), added);
  rmSync(extra);
  rmSync(source);
  assert.equal(host.checkSnapshot(["src", "extra.ts"]), initial);
});

test("an oversized default snapshot refuses instead of silently omitting source", mac, (t) => {
  const root = fixture(t);
  const large = join(root, "large");
  writeFileSync(large, "");
  truncateSync(large, 64 * 1024 * 1024 + 1);
  writeFileSync(join(root, "source"), "covered");
  const host = openHost({ root, mode: "read-only" });
  assert.throws(() => host.checkSnapshot(), /declare narrower check paths/i);
  const before = host.checkSnapshot(["source"]);
  writeFileSync(join(root, "source"), "changed");
  assert.notEqual(host.checkSnapshot(["source"]), before);
});
