import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type * as Playwright from "@playwright/test";
import expectedFrame from "../dashboard-run/first-frame.json" with { type: "json" };

const reference = "72547e3978c4c5bc1be4bb35b60c40028572f230";
const [candidate] = process.argv.slice(2);
assert.equal(process.versions.bun, "1.4.5");
assert(typeof candidate === "string" && path.isAbsolute(candidate), "expected an absolute path to the Go launcher");
const bun = process.execPath;
const root = path.resolve(import.meta.dirname, "../../../..");
const output = process.env.DASH_REPLAY_ARTIFACTS && path.resolve(process.env.DASH_REPLAY_ARTIFACTS);
const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "go-dashboard-run-"));
const repo = path.join(temp, "repo");
const app = path.join(repo, "jstack/dashboard");
const dash = path.join(app, "bin/dash");
const kitchen = path.join(app, "fixtures/kitchen");
const scratch = path.join(kitchen, ".scratch/dash");
const pidFile = path.join(scratch, "dash.pid");
const log = path.join(scratch, "dash.log");
const home = path.join(temp, "home");
const bin = path.join(temp, "bin");
const forbidden = path.join(temp, "forbidden");
const env: NodeJS.ProcessEnv = {
  PATH: `${bin}:${process.env.PATH}`, HOME: home, TZ: "UTC", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1",
  NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_DASH_SAMPLE: "1",
  DASH_FORBIDDEN: forbidden, DASH_NODETERM: path.join(bin, "nodeterm"), DASH_PORT: "",
};

type Result = { code: number; stdout: string; stderr: string };
function run(command: string, args: string[], cwd = app, timeout = 20_000, input?: string): Promise<Result> {
  const { promise, resolve, reject } = Promise.withResolvers<Result>();
  const child = execFile(command, args, { cwd, env, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err && typeof err.code !== "number") reject(err);
    else resolve({ code: typeof err?.code === "number" ? err.code : 0, stdout, stderr });
  });
  child.stdin!.end(input);
  return promise;
}

function exit(r: Result, code: number) {
  assert.equal(r.code, code, r.stdout + r.stderr);
  return r;
}

async function timed<T>(work: () => Promise<T>) {
  const start = performance.now();
  const value = await work();
  return { value, ms: performance.now() - start };
}

async function firstFrame(url: string) {
  const res = await fetch(`${url}api/stream?module=board&updates=patch`, { signal: AbortSignal.timeout(5_000) });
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

const launch = (verb: string) => run(dash, [verb]);
const variants = ["bun", "go"] as const;
type Variant = typeof variants[number];

try {
  for (const dir of [repo, home, bin]) fs.mkdirSync(dir);
  if (output) fs.mkdirSync(output, { recursive: true });
  for (const command of ["security", "launchctl", "open", "nodeterm"]) {
    fs.writeFileSync(path.join(bin, command), '#!/bin/sh\nprintf "%s\\n" "$0 $*" >> "$DASH_FORBIDDEN"\nexit 99\n', { mode: 0o755 });
  }
  fs.symlinkSync(bun, path.join(bin, "bun"));
  const occupied = http.createServer((_req, res) => { res.writeHead(503); res.end("fixture listener"); });
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  const { port } = occupied.address() as AddressInfo;
  assert.notEqual(port, 3335, "fixture must not use the live display port");
  env.DASH_PORT = String(port);
  const url = `http://127.0.0.1:${port}/`;
  const tar = path.join(temp, "input.tar");
  let buildMs: number;
  let choose: (variant: Variant) => void;
  const preBuildMs: Record<Variant, number[]> = { bun: [], go: [] };
  try {
    exit(await run("git", ["archive", "-o", tar, reference], root), 0);
    exit(await run("tar", ["-xf", tar], repo), 0);
    const results = path.join(kitchen, ".scratch/results");
    fs.mkdirSync(results, { recursive: true });
    fs.copyFileSync(path.join(import.meta.dirname, "../dashboard-run/results.jsonl"), path.join(results, "results.jsonl"));
    const bunSource = fs.readFileSync(dash);
    exit(await run("git", ["apply", path.join(import.meta.dirname, "cutover.patch")], repo), 0);
    const sources = { bun: bunSource, go: fs.readFileSync(dash) };
    fs.mkdirSync(path.join(app, "bin/go"), { recursive: true });
    fs.copyFileSync(candidate, path.join(app, "bin/go/dash-launcher"));
    choose = variant => fs.writeFileSync(dash, sources[variant]);
    const installCache = process.env.BUN_INSTALL_CACHE_DIR ?? path.join(os.homedir(), ".bun/install/cache");
    Object.assign(env, { BUN_INSTALL_CACHE_DIR: installCache });
    const installed = exit(await run(bun, ["run", "--no-env-file", "install:frozen"], repo, 120_000), 0);
    const refusal = { code: 2, stdout: "", stderr: `no build in ${app}/.next\n  fix: bin/dash install\n` };
    for (let i = 0; i < 10; i++) {
      for (const variant of i % 2 ? [...variants].reverse() : variants) {
        choose(variant);
        const { value, ms } = await timed(() => launch("start"));
        assert.deepEqual(value, refusal);
        assert(!fs.existsSync(scratch), "no-build refusal wrote launcher state");
        preBuildMs[variant].push(ms);
      }
    }
    console.log("parity: pre-build refusal (before checking occupied HTTP port); no state created");
    const build = await timed(() => run(bun, ["run", "--no-env-file", "build"], app, 120_000));
    buildMs = build.ms;
    exit(build.value, 0);
    assert(fs.existsSync(path.join(app, ".next/BUILD_ID")));
    if (output) fs.writeFileSync(path.join(output, "build.log"), installed.stdout + installed.stderr + build.value.stdout + build.value.stderr);
    for (const variant of variants) {
      choose(variant);
      assert.deepEqual(await launch("start"), { code: 2, stdout: "", stderr: `something else answers on ${url}\n  fix: lsof -nP -iTCP:${port} -sTCP:LISTEN\n` });
      assert.deepEqual(await launch("status"), { code: 1, stdout: `not ours, but something answers on ${url}\nlog: ${log}\nservice: none (dash service install)\n`, stderr: "" });
      assert.deepEqual(await launch("stop"), { code: 0, stdout: "not running\n", stderr: "" });
      assert(!fs.existsSync(scratch), "occupied-port refusal wrote launcher state");
    }
    assert.equal(await (await fetch(url, { signal: AbortSignal.timeout(1000) })).text(), "fixture listener");
    console.log("parity: occupied HTTP port (even HTTP 503), foreign process status and no-op stop");
  } finally {
    const closed = once(occupied, "close");
    occupied.close();
    occupied.closeAllConnections();
    await closed;
  }

  for (const [args, input, stderr] of [
    [["open"], "", /^usage: dash-launcher/],
    [["start"], "{", /^cannot read launcher settings:/],
    [["start"], JSON.stringify({ root: kitchen, port: 65536, bun, dash: "bin/dash" }), /^invalid launcher settings:/],
  ] as const) {
    const r = exit(await run(candidate, [...args], app, 2_000, input), 2);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, stderr);
    assert(!fs.existsSync(scratch), "invalid launcher input wrote state");
  }
  console.log("negative: native launcher rejects invalid verb, malformed JSON and invalid port without state writes");

  const { chromium, expect } = createRequire(path.join(app, "package.json"))("@playwright/test") as typeof Playwright;
  async function browserProof(variant: Variant) {
    const browser = await chromium.launch({ timeout: 10_000 });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "light", reducedMotion: "reduce", timezoneId: "UTC" });
      page.setDefaultTimeout(15_000);
      assert.equal((await page.goto(url))?.status(), 200);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Board (sample)");
      await expect(page.locator("header .live")).toHaveText("Live");
      await expect(page.locator('.board-lanes [data-id="PS-7"]')).toContainText("Patches load from a shared folder", { timeout: 15_000 });
      if (output) await page.screenshot({ path: path.join(output, `${variant}-board.png`) });
      assert.equal((await page.goto(`${url}results`))?.status(), 200);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Results, newest first");
      await expect(page.getByRole("heading", { level: 2 })).toHaveText("Build and launch proof");
      if (output) await page.screenshot({ path: path.join(output, `${variant}-results.png`) });
    } finally {
      await browser.close();
    }
  }

  type LaunchTiming = { startMs: number; firstFrameMs: number };
  async function cycle(variant: Variant, showBrowser = false): Promise<LaunchTiming> {
    choose(variant);
    fs.rmSync(log, { force: true });
    let pid = "";
    let startMs: number;
    let firstFrameMs: number;
    try {
      const start = await timed(() => launch("start"));
      startMs = start.ms;
      exit(start.value, 0);
      pid = fs.readFileSync(pidFile, "utf8");
      assert.match(pid, /^[1-9]\d*$/);
      const running = `running, pid ${pid}: ${url}\n`;
      assert.deepEqual(start.value, { code: 0, stdout: `${running}log: ${log}\n`, stderr: "" });
      const { value: frame, ms } = await timed(() => firstFrame(url));
      firstFrameMs = ms;
      const { at, ...board } = frame.sections.board;
      assert(Number.isFinite(at), "Board snapshot includes its sampling clock");
      assert.deepEqual({ ...frame, sections: { ...frame.sections, board } }, expectedFrame);
      assert.match(fs.readFileSync(log, "utf8"), /Ready in /);
      if (showBrowser) {
        if (output) fs.writeFileSync(path.join(output, `${variant}-frame.json`), JSON.stringify(frame, null, 2) + "\n");
        await browserProof(variant);
        assert.deepEqual(await launch("start"), { code: 0, stdout: running, stderr: "" });
        assert.equal(fs.readFileSync(pidFile, "utf8"), pid);
      }
      assert.deepEqual(await launch("status"), { code: 0, stdout: `${running}log: ${log}\nservice: none (dash service install)\n`, stderr: "" });
    } finally {
      const stopped = await launch("stop");
      if (pid) assert.deepEqual(stopped, { code: 0, stdout: `stopped pid ${pid}\n`, stderr: "" });
    }
    assert(!fs.existsSync(pidFile));
    assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
    assert.deepEqual(await launch("status"), { code: 1, stdout: `stopped\nlog: ${log}\nservice: none (dash service install)\n`, stderr: "" });
    assert(!fs.existsSync(forbidden), "launcher called a platform or canvas action");
    return { startMs, firstFrameMs };
  }

  for (const variant of variants) await cycle(variant, true);
  console.log("parity: full frame, browser Board and Results, idempotent start, live status, stopped process and stopped status; no canvas or Keychain calls");
  // Also exercise the existing launch-agent arguments and owner/canvas boundaries with their disposable stubs.
  const focused = exit(await run(bun, ["test", "jstack/dashboard/bin/dash.test.ts"], repo), 0);
  console.log(focused.stdout + focused.stderr);

  const launches: Record<Variant, LaunchTiming[]> = { bun: [], go: [] };
  for (let i = 0; i < 5; i++) {
    for (const variant of i % 2 ? [...variants].reverse() : variants) launches[variant].push(await cycle(variant));
  }
  const report = { reference, host: `${process.platform}-${process.arch}`, bun: process.versions.bun, buildMs, preBuildMs, launches };
  console.log(JSON.stringify(report));
  if (output) fs.writeFileSync(path.join(output, "timing.json"), JSON.stringify(report, null, 2) + "\n");
} finally {
  if (fs.existsSync(pidFile)) {
    const pid = fs.readFileSync(pidFile, "utf8");
    if (/^[1-9]\d*$/.test(pid)) {
      try { process.kill(-Number(pid), "SIGKILL"); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err; }
    }
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
