// Run: bun test ./packages/design/eleventy/serve.test.js. Builds a copy of the docs site with the same
// node_modules link shape as the repo, so a real `eleventy --serve` can watch it while the test edits the copy.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../../..");

// Polls until `done()` holds or `ms` pass; true if it held.
async function within(ms, done) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (done()) return true;
  return done();
}

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("DESIGN-2 a design css change reaches the served site without a restart", { timeout: 60_000 }, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "design-serve-")));
  const skip = new Set(["node_modules", "_site", "test-results", "playwright-report"]);
  fs.cpSync(path.join(root, "docs"), path.join(tmp, "docs"), { recursive: true, filter: (f) => !skip.has(path.basename(f)) });
  fs.cpSync(path.join(root, "packages/design"), path.join(tmp, "packages/design"), { recursive: true });
  fs.cpSync(path.join(root, "jstack/mascot/svg"), path.join(tmp, "jstack/mascot/svg"), { recursive: true });
  // Every dependency links to the repo's, but the design package is a workspace link to the copy, as a workspace install makes it.
  const nm = path.join(tmp, "node_modules");
  fs.mkdirSync(path.join(nm, "@open-coding-tools"), { recursive: true });
  for (const name of fs.readdirSync(path.join(root, "node_modules"))) {
    if (name !== "@open-coding-tools") fs.symlinkSync(path.join(root, "node_modules", name), path.join(nm, name));
  }
  fs.symlinkSync("../../packages/design", path.join(nm, "@open-coding-tools/design"));

  const css = "css/components.css";
  const served = path.join(tmp, "docs/_site/assets/design", css);
  const port = await freePort();
  const eleventy = spawn(process.execPath, [path.join(nm, "@11ty/eleventy/cmd.cjs"), "--serve", `--port=${port}`],
    { cwd: path.join(tmp, "docs"), stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  eleventy.stdout.on("data", (d) => (log += d));
  eleventy.stderr.on("data", (d) => (log += d));
  try {
    assert.ok(await within(30_000, () => log.includes("Watching")), `the first build never finished:\n${log}`);
    const mark = `/* changed ${port} */`;
    let seen = false;
    // Eleventy prints "Watching…" before its watcher is ready, so the edit is made again each second, for 10 seconds.
    for (let s = 0; s < 10 && !seen; s++) {
      fs.appendFileSync(path.join(tmp, "packages/design", css), `\n${mark}\n`);
      seen = await within(1000, () => fs.readFileSync(served, "utf8").includes(mark));
    }
    assert.ok(seen, `${css} was not recopied:\n${log}`);
  } finally {
    eleventy.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
