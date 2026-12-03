#!/usr/bin/env bun
// Measures a source dashboard as it is today, for the budgets in docs/jstack/dashboard.md.
// It starts the dashboard's dev server, reads the page and the stream, then stops it.
// It never writes into the measured repo beyond the build folder it is given, and records
// `git status --short` before and after so a change shows.
//
//   bun --no-env-file --no-install jstack/dashboard/baseline/measure.mjs --dir ~/src/makersketch/dashboard \
//     --dist .next-e2e --out jstack/dashboard/baseline/baseline.json
//
// Options (defaults suit makersketch's dashboard at e7e1b3d5f):
//   --dir <path>        the dashboard folder (required)
//   --port <n>          port to serve on (default: a free one)
//   --dist <folder>     build folder, passed as --dist-env (default .next-measure)
//   --port-env <name>   env var the dev script reads its port from (default DASHBOARD_PORT)
//   --dist-env <name>   env var the Next config reads its build folder from (default DASHBOARD_DIST_DIR)
//   --stream <path>     the stream route (default /api/stream)
//   --tabs <file.json>  { tab: [section, ...] }: the sections each tab reads (default: makersketch's)
//   --warm <s>          seconds to let read commands land before timing (default 45)
//   --cpu <s>           seconds per CPU window (default 20)
//   --samples <n>      warm page and stream reads (default 5)
//   --capture <file>   save the raw observations for offline replay
//   --replay <file>    rebuild a report from saved observations without starting Next
//   --timings          print startup, collection and report times separately to stderr
//   --out <file>        where to write the JSON (default: stdout)
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { buildReport } from "./report.mjs";
import { requirePinnedBun } from "../scripts/runtime.mjs";
import { dataOf, events } from "../scripts/sse.mjs";

requirePinnedBun();

const { values: opt } = parseArgs({
  options: {
    dir: { type: "string" }, port: { type: "string" }, dist: { type: "string", default: ".next-measure" },
    "port-env": { type: "string", default: "DASHBOARD_PORT" }, "dist-env": { type: "string", default: "DASHBOARD_DIST_DIR" },
    stream: { type: "string", default: "/api/stream" }, tabs: { type: "string" },
    warm: { type: "string", default: "45" }, cpu: { type: "string", default: "20" }, out: { type: "string" }, replay: { type: "string" },
    samples: { type: "string" }, capture: { type: "string" }, timings: { type: "boolean" },
  },
});

// The sections each makersketch tab reads, from app/page.tsx at e7e1b3d5f. Every tab gets the
// whole frame today; this shows what a tab would cost if it got only its own sections.
const DEFAULT_TABS = {
  overview: ["*"],
  board: ["board", "invariants", "buildServer", "macs"],
  spikes: ["spikes"],
  tests: ["tests", "heavy", "buildServer", "locks", "simulators", "macs"],
  ask: ["relay"],
  thinking: ["relay"],
  invariants: ["invariants"],
  engineering: [],
  agents: ["agents", "board", "simulators", "heavy"],
  quality: ["quality"],
  git: ["git", "upstream", "board"],
  glossary: ["glossaryFile"],
};

const tilde = (p) => p.replace(os.homedir(), "~");
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });

function freePort() {
  return new Promise((ok, fail) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
    s.on("error", fail);
  });
}

const cpuTime = (pid) => execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" });

function listener(port) {
  try { return Number(execFileSync("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split("\n")[0]) || null; }
  catch { return null; }
}

async function firstFrame(url) {
  const at = performance.now();
  const signal = AbortSignal.timeout(30_000);
  for await (const text of events(url, signal)) {
    if (dataOf(text) !== undefined) return { ms: performance.now() - at, text };
  }
  throw new Error(`${url} ended before its first frame`);
}

async function watch(url, ms, count) {
  const stop = new AbortController();
  const done = (async () => {
    for await (const text of events(url, stop.signal)) count(text);
    if (!stop.signal.aborted) throw new Error(`${url} ended while watching`);
  })();
  try {
    await Promise.race([sleep(ms, undefined, { ref: false }), done]);
  } finally {
    stop.abort();
    await done;
  }
}

async function collect() {
  if (!opt.dir) throw new Error("--dir is required");
  const dir = path.resolve(opt.dir.replace(/^~(?=\/)/, os.homedir()));
  const samples = Number(opt.samples ?? 5);
  const warmS = Number(opt.warm);
  const cpuS = Number(opt.cpu);
  if (!Number.isSafeInteger(samples) || samples < 1 || !Number.isFinite(warmS) || warmS < 0 || !Number.isFinite(cpuS) || cpuS <= 0) {
    throw new Error("--samples must be a positive integer, --warm non-negative and --cpu positive");
  }
  const tabs = opt.tabs ? JSON.parse(fs.readFileSync(opt.tabs, "utf8")) : DEFAULT_TABS;
  const date = new Date().toISOString();
  const before = git(dir, "status", "--short");
  const port = Number(opt.port) || (await freePort());
  const base = `http://127.0.0.1:${port}`;
  const stream = `${base}${opt.stream}`;
  const log = [];
  const t0 = performance.now();
  const child = spawn(process.execPath, ["--no-env-file", "--no-install", "--bun", "run", "dev"], {
    cwd: dir, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, [opt["port-env"]]: String(port), [opt["dist-env"]]: opt.dist, NEXT_TELEMETRY_DISABLED: "1" },
  });
  let readyLine = null;
  const onOut = (d) => { const s = String(d); log.push(s); const m = s.match(/Ready in ([\d.]+)\s*(ms|s)/); if (m && !readyLine) readyLine = Number(m[1]) * (m[2] === "s" ? 1000 : 1); };
  child.stdout.on("data", onOut);
  child.stderr.on("data", onOut);
  let exited = false;
  let failure;
  child.once("error", (error) => { failure = error; exited = true; });
  child.once("exit", (code, signal) => { failure = code ?? signal; exited = true; });
  const stop = async () => {
    if (!child.pid) return;
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    for (let i = 0; i < 50 && !exited; i++) await sleep(100);
    if (listener(port)) try { process.kill(-child.pid, "SIGKILL"); } catch {}
    for (let i = 0; i < 50 && listener(port); i++) await sleep(100);
  };
  const interrupt = () => stop().then(() => process.exit(130));
  process.once("SIGINT", interrupt);
  let observation;
  try {
    // Server start: spawn to the port accepting a connection.
    const accepts = () => new Promise((ok) => {
      const s = net.connect(port, "127.0.0.1", () => { s.destroy(); ok(true); });
      s.on("error", () => ok(false));
    });
    let listeningMs = null;
    for (let i = 0; i < 1200 && !exited; i++) {
      if (await accepts()) { listeningMs = performance.now() - t0; break; }
      await sleep(50);
    }
    if (listeningMs === null) throw new Error(`server did not start (${failure ?? "timed out"}): ${log.join("").slice(-2000)}`);
    const pid = listener(port);
    if (!pid) throw new Error(`no listener PID for ${port}`);
    const collectionStart = performance.now();

    const readPage = async () => {
      const t = performance.now();
      const res = await fetch(`${base}/`, { signal: AbortSignal.timeout(30_000) });
      const html = await res.text();
      if (!res.ok || !html) throw new Error(`GET / gave ${res.status} (${Buffer.byteLength(html)} bytes)`);
      return { ms: performance.now() - t, html };
    };
    const firstPageMs = (await readPage()).ms;
    const pageMs = [];
    let html;
    for (let i = 0; i < samples; i++) {
      const page = await readPage();
      html = page.html;
      pageMs.push(page.ms);
    }

    const cold = await firstFrame(stream);
    let frames = 0;
    if (warmS) await watch(stream, warmS * 1000, (text) => { if (!text.startsWith(":")) frames++; });
    await sleep(1500); // the sampler goes idle and forgets its last frame
    const warm = [];
    for (let i = 0; i < samples; i++) {
      warm.push(await firstFrame(stream));
      await sleep(1500);
    }

    const idleStart = cpuTime(pid);
    await sleep(cpuS * 1000);
    const idleEnd = cpuTime(pid);
    let ticks = 0;
    let started = false;
    const stopCpu = new AbortController();
    const viewer = (async () => {
      for await (const _ of events(stream, stopCpu.signal)) if (started) ticks++;
      if (!stopCpu.signal.aborted) throw new Error(`${stream} ended during the CPU window`);
    })();
    let service;
    try {
      await Promise.race([sleep(3000, undefined, { ref: false }), viewer]);
      const cpuStart = cpuTime(pid);
      const wallStart = performance.now();
      started = true;
      await Promise.race([sleep(cpuS * 1000, undefined, { ref: false }), viewer]);
      started = false;
      const cpuEnd = cpuTime(pid);
      service = { idleStart, idleEnd, cpuStart, cpuEnd, wall: (performance.now() - wallStart) / 1000, ticks };
    } finally {
      stopCpu.abort();
      await viewer;
    }

    observation = {
      startup: { listeningMs, nextReadyMs: readyLine },
      collectionMs: performance.now() - collectionStart,
      page: { firstPageMs, pageMs, html },
      stream: { cold, warm, frames },
      service,
    };
  } finally {
    await stop();
    process.removeListener("SIGINT", interrupt);
  }

  const after = git(dir, "status", "--short");
  return {
    date, warmS, cpuS, tabs,
    source: {
      dir: tilde(dir),
      head: git(dir, "rev-parse", "--short=9", "HEAD").trim(),
      dirLastCommit: git(dir, "log", "-1", "--format=%h", "--", ".").trim(),
      buildFolder: opt.dist,
      port,
    },
    machine: {
      cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGB: Math.round(os.totalmem() / 2 ** 30),
      os: `${os.type()} ${os.release()}`, bun: process.versions.bun,
      loadAverage: os.loadavg().map((n) => Math.round(n * 10) / 10),
    },
    ...observation,
    gitStatus: { before, after },
  };
}

try {
  const input = opt.replay ? JSON.parse(fs.readFileSync(opt.replay, "utf8")) : await collect();
  const started = performance.now();
  const report = buildReport(input);
  const json = JSON.stringify(report, null, 2) + "\n";
  if (opt.timings) console.error(JSON.stringify({
    ...(!opt.replay && { startupMs: input.startup.listeningMs, collectionMs: input.collectionMs }),
    reportMs: performance.now() - started,
  }));
  if (opt.capture) fs.writeFileSync(opt.capture, JSON.stringify(input, null, 2) + "\n");
  if (opt.out) fs.writeFileSync(opt.out, json);
  else process.stdout.write(json);
  if (!report.gitStatus.unchanged) process.exitCode = 1;
} catch (error) {
  console.error(`measure: ${error.message}`);
  process.exitCode = 1;
}
