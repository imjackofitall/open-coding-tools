import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import expectedFrame from "./first-frame.json" with { type: "json" };

const baseline = "2305dbe3c21fce255c50af27c2a4658507ac046b"; // Reviewed install and invariants, before dashboard changes.
const [mode = "bun", output, ...extra] = process.argv.slice(2);
assert((mode === "node" || mode === "bun") && !extra.length, "Usage: bun replay.ts [node|bun] [artifact-directory]");
assert.equal(process.versions.bun, "1.4.5");
const artifacts = output && path.resolve(output);
if (artifacts) fs.mkdirSync(artifacts, { recursive: true });

function run(cmd: string, args: string[], cwd: string, env = process.env, status = 0) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 120_000 });
  if (r.error) throw r.error;
  assert.equal(r.status, status, `${cmd} ${args.join(" ")}\n${r.stdout}${r.stderr}`);
  return r.stdout + r.stderr;
}

const root = path.resolve(import.meta.dirname, "../../../..");
const sha = run("git", ["rev-parse", mode === "node" ? baseline : "HEAD"], root).trim();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-run-"));
const repo = path.join(temp, "repo");
const app = path.join(repo, "jstack/dashboard");
const kitchen = path.join(app, "fixtures/kitchen");
const home = path.join(temp, "home");
const bin = path.join(temp, "bin");
const dash = path.join(app, "bin/dash");
const timings: Record<string, number> = {};
function timed<T>(name: string, fn: () => T): T {
  const start = performance.now();
  const result = fn();
  timings[name] = performance.now() - start;
  return result;
}

async function firstFrame(url: string) {
  const res = await fetch(new URL("/api/stream?module=board&updates=patch", url), { signal: AbortSignal.timeout(5_000) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream\b/);
  assert(res.body);
  const reader = res.body.getReader();
  try {
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      assert(!done, "stream ended before its first frame");
      text += decoder.decode(value, { stream: true });
    }
    const frame = text.slice(0, text.indexOf("\n\n"));
    assert.match(frame, /^data: [^\n]+$/, "first frame must be a full snapshot, not a patch or ping");
    return JSON.parse(frame.slice(6));
  } finally {
    await reader.cancel();
  }
}

try {
  fs.mkdirSync(repo);
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  for (const command of ["security", "launchctl", "open", "nodeterm"]) {
    fs.writeFileSync(path.join(bin, command), '#!/bin/sh\nprintf "%s\\n" "$0 $*" >> "$DASH_FORBIDDEN"\nexit 99\n', { mode: 0o755 });
  }
  fs.symlinkSync(process.execPath, path.join(bin, "bun"));
  if (mode === "node") fs.symlinkSync(run("node", ["-p", "process.execPath"], root).trim(), path.join(bin, "node"));
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address() as net.AddressInfo;
  socket.close();
  await once(socket, "close");
  const url = `http://127.0.0.1:${port}`;
  const env = {
    PATH: `${bin}:${mode === "node" ? process.env.PATH : "/usr/bin:/bin:/usr/sbin:/sbin"}`, HOME: home, TZ: "UTC", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1",
    NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_DASH_SAMPLE: "1", DASH_PORT: String(port),
    DASH_FORBIDDEN: path.join(temp, "forbidden"), DASH_NODETERM: path.join(bin, "nodeterm"),
  };
  if (mode === "bun") run("/bin/sh", ["-c", "! command -v node && ! command -v npm"], root, env);
  const tar = path.join(temp, "input.tar");
  run("git", ["archive", "-o", tar, sha], root);
  run("tar", ["-xf", tar], repo);
  const results = path.join(kitchen, ".scratch/results");
  fs.mkdirSync(results, { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, "results.jsonl"), path.join(results, "results.jsonl"));
  // Both sides use the same accepted dependency graph. Preserve the caller's download cache, not installed files.
  const installEnv = { ...env, BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR ?? path.join(os.homedir(), ".bun/install/cache") };
  const install = run("bun", ["run", "--no-env-file", "install:frozen"], repo, installEnv);
  assert.match(run(dash, ["start"], app, env, 2), /no build in /);
  const build = timed("buildMs", () => run(mode === "node" ? process.env.DASH_REPLAY_NPM ?? "npm" : "bun", ["run", "build"], app, env));
  if (artifacts) fs.writeFileSync(path.join(artifacts, "build.log"), install + build);
  assert(fs.existsSync(path.join(app, ".next/BUILD_ID")), "build did not leave a Next build ID");
  try {
    const launch = timed("startMs", () => run(dash, ["start"], app, env));
    assert.match(launch, /running, pid \d+/);
    const start = performance.now();
    const frame = await firstFrame(url);
    timings.firstFrameMs = performance.now() - start;
    assert.deepEqual(Object.keys(frame).sort(), ["badges", "sections"]);
    assert.deepEqual(Object.keys(frame.sections), ["board"]);
    assert.equal(frame.sections.board.chef, "the chef");
    const { at, ...board } = frame.sections.board;
    assert(Number.isFinite(at), "Board snapshot includes its sampling clock");
    const reference = mode === "bun" ? { ...expectedFrame, sections: { board: { ...expectedFrame.sections.board, menus: [], menuProblems: [] } } } : expectedFrame;
    assert.deepEqual({ ...frame, sections: { board } }, reference);
    if (artifacts) fs.writeFileSync(path.join(artifacts, "frame.json"), JSON.stringify(frame, null, 2) + "\n");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "light", reducedMotion: "reduce", timezoneId: "UTC" });
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Board (sample)");
      await expect(page.locator("header .live")).toHaveText("Live");
      await expect(page.locator('.board-lanes [data-id="PS-7"]')).toContainText("Patches load from a shared folder", { timeout: 15_000 });
      if (artifacts) {
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.screenshot({ path: path.join(artifacts, "board.png") });
      }
      assert.equal((await page.goto(`${url}/results`))?.status(), 200);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Results, newest first");
      await expect(page.getByRole("heading", { level: 2 })).toHaveText("Build and launch proof");
      if (artifacts) await page.screenshot({ path: path.join(artifacts, "results.png") });
    } finally {
      await browser.close();
    }
    assert.match(run(dash, ["status"], app, env), /running, pid \d+/);
    if (artifacts) fs.writeFileSync(path.join(artifacts, "start.log"), launch + fs.readFileSync(path.join(kitchen, ".scratch/dash/dash.log"), "utf8"));
  } finally {
    run(dash, ["stop"], app, env);
    assert.match(run(dash, ["status"], app, env, 1), /^stopped/m);
    assert(!fs.existsSync(env.DASH_FORBIDDEN), "launcher touched a platform or canvas action");
  }
  const report = { mode, sha, platform: `${process.platform}-${process.arch}`, node: mode === "node" ? run("node", ["--version"], app, env).trim() : undefined, bun: process.versions.bun, timings };
  console.log(JSON.stringify(report));
  if (artifacts) fs.writeFileSync(path.join(artifacts, "timing.json"), JSON.stringify(report, null, 2) + "\n");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
