// From the repo root after `bun run install:frozen`:
// bun jstack/harness/fixtures/docs-build/replay.ts [new directory to keep the three site trees]
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import manifest from "../../../../package.json" with { type: "json" };

assert.equal(`bun@${process.versions.bun}`, manifest.packageManager);
const root = resolve(import.meta.dirname, "../../../..");
const tmp = mkdtempSync(join(tmpdir(), "docs-build-"));
const docs = join(tmp, "docs");
const site = join(docs, "_site");
const bin = join(tmp, "bin");
const env = { ...process.env, PATH: bin };
const bun = join(bin, "bun");
const output = process.argv[2] ? resolve(process.argv[2]) : join(tmp, "cases");
const valid = join(output, "valid");
const reference = join(import.meta.dirname, "reference.mjs");
const checker = process.argv[3] ? resolve(process.argv[3]) : null;

function run(args: string[], expected = 0) {
  const p = spawnSync(bun, args, { cwd: docs, env, encoding: "utf8", timeout: 30_000 });
  if (p.error) throw p.error;
  assert.equal(p.status, expected, `${args.join(" ")}\n${p.stdout}${p.stderr}`);
  return p;
}

try {
  mkdirSync(bin);
  symlinkSync(process.execPath, bun);
  symlinkSync("/bin/rm", join(bin, "rm"));
  const exclude = new Set(["node_modules", "_site", "_site-e2e", "test-results", "playwright-report"]);
  cpSync(join(root, "docs"), docs, { recursive: true, filter: (file) => !exclude.has(basename(file)) });
  cpSync(join(root, "jstack/mascot/svg"), join(tmp, "jstack/mascot/svg"), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(tmp, "node_modules"));
  run(["-e", 'if (Bun.which("node") || Bun.which("npm")) process.exit(1)']);

  if (checker) {
    const missing = run(["run", "--no-env-file", "check"], 2);
    assert.match(missing.stderr, /Run bun run build:native first/);
    assert.throws(() => readdirSync(site), { code: "ENOENT" });
    mkdirSync(join(tmp, ".scratch/native"), { recursive: true });
    symlinkSync(checker, join(tmp, ".scratch/native/docs-site"));
    const checked = run(["run", "--no-env-file", "check"]);
    assert.match(checked.stdout, /ok: [1-9]\d* pages, [1-9]\d* diagrams, every link resolves/);
  } else run(["run", "--no-env-file", "build"]);
  const { stdout } = run([reference, site]);
  assert.match(stdout, /ok: [1-9]\d* pages, [1-9]\d* diagrams, every link resolves/);
  mkdirSync(output);
  cpSync(site, valid, { recursive: true });
  run(["run", "--no-env-file", "build"]);
  const diff = spawnSync("diff", ["-qr", valid, site], { encoding: "utf8" });
  if (diff.error) throw diff.error;
  assert.equal(diff.status, 0, diff.stdout + diff.stderr);
  const files = readdirSync(site, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  console.log(`${files.length} generated files match byte for byte`);

  for (const entry of files) {
    if (!entry.name.endsWith(".html")) continue;
    const file = join(entry.parentPath, entry.name);
    const page = relative(site, file);
    const html = readFileSync(file, "utf8");
    const figures = new Set<string>();
    for (const [, id] of html.matchAll(/<figure class="diagram[^>]*\bdata-diagram="([^"]+)"/g)) {
      assert.ok(!figures.has(id), `${page}: duplicate figure ${id}`);
      figures.add(id);
    }
    const ids = new Set<string>();
    for (const [, id] of html.matchAll(/\sid="([^"]+)"/g)) {
      if (id.startsWith("d-")) assert.ok(!ids.has(id), `${page}: duplicate diagram ID ${id}`);
      ids.add(id);
    }
    for (const [svg] of html.matchAll(/<svg\b[\s\S]*?<\/svg>/g)) {
      for (const [, labels] of svg.matchAll(/\saria-labelledby="([^"]+)"/g))
        for (const id of labels.split(/\s+/)) assert.ok(ids.has(id), `${page}: missing SVG label ${id}`);
      for (const [, id] of svg.matchAll(/(?:\s(?:xlink:)?href="#|url\(#)([^\s")]+)/g))
        assert.ok(ids.has(id), `${page}: missing SVG reference ${id}`);
    }
  }
  console.log(stdout.trim().split("\n").at(-1));

  const page = "jstack/work-items/index.html";
  const html = readFileSync(join(site, page), "utf8");
  const link = "/__docs-build-missing__/";
  const cases = [
    ["broken-link", html.replace("</main>", `<a href="${link}">Broken fixture link</a></main>`),
      `${page}: broken a href="${link}"`],
    ["missing-drawing", html.replace(/(<figure class="diagram[^>]*>[\s\S]*?)<svg\b[\s\S]*?<\/svg>/, "$1"),
      `${page}: a diagram figure has no SVG\n${page}: a diagram has no accTitle`],
  ];
  for (const [name, changed, error] of cases) {
    assert.notEqual(changed, html, `${name}: fixture did not change the page`);
    const dir = join(output, name);
    cpSync(valid, dir, { recursive: true });
    writeFileSync(join(dir, page), changed);
    const p = run([reference, dir], 1);
    assert.equal(p.stderr.trim(), error);
    console.log(`${name}: exit 1\n${error}`);
  }

  const serve = spawn(bun, ["run", "serve", "--port=0"], { cwd: docs, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  serve.stdout.on("data", (chunk) => log += chunk);
  serve.stderr.on("data", (chunk) => log += chunk);
  async function until<T>(message: string, read: () => T | Promise<T>): Promise<NonNullable<T>> {
    for (const end = Date.now() + 5_000; Date.now() < end; await sleep(100)) {
      const result = await read();
      if (result) return result;
    }
    throw new Error(`${message}\n${log}`);
  }
  try {
    const port = await until("server did not start", () => log.match(/Server at http:\/\/localhost:(\d+)\//)?.[1]);
    const readPage = async () => (await fetch(`http://127.0.0.1:${port}/jstack/work-items/`)).text();
    const source = join(docs, "jstack/work-items.md");
    const markdown = readFileSync(source, "utf8");
    const before = await readPage();
    const mark = "BT-5 watch replay: this text only appears after an edit";
    writeFileSync(source, `${markdown}\n\n${mark}\n`);
    await until("edited Markdown was not served", async () => (await readPage()).includes(mark));
    writeFileSync(source, markdown);
    await until("reverting Markdown did not restore the exact page", async () => (await readPage()) === before);
    console.log("bun run serve: Markdown edit reached HTTP; undo restored the exact page");
  } finally {
    serve.kill();
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
