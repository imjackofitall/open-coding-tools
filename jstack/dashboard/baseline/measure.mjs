#!/usr/bin/env node
// Measures a source dashboard as it is today, for the budgets in docs/jstack/dashboard.md.
// It starts the dashboard's dev server, reads the page and the stream, then stops it.
// It never writes into the measured repo beyond the build folder it is given, and records
// `git status --short` before and after so a change shows.
//
//   node jstack/dashboard/baseline/measure.mjs --dir ~/src/makersketch/dashboard \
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
//   --out <file>        where to write the JSON (default: stdout)
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({
  options: {
    dir: { type: "string" }, port: { type: "string" }, dist: { type: "string", default: ".next-measure" },
    "port-env": { type: "string", default: "DASHBOARD_PORT" }, "dist-env": { type: "string", default: "DASHBOARD_DIST_DIR" },
    stream: { type: "string", default: "/api/stream" }, tabs: { type: "string" },
    warm: { type: "string", default: "45" }, cpu: { type: "string", default: "20" }, out: { type: "string" },
  },
});
if (!opt.dir) throw new Error("--dir is required");
const dir = path.resolve(opt.dir.replace(/^~(?=\/)/, os.homedir()));

// The sections each makersketch tab reads, from app/page.tsx at e7e1b3d5f. Every tab gets the
// whole frame today; this shows what a tab would cost if it got only its own sections.
const TABS = opt.tabs ? JSON.parse(fs.readFileSync(opt.tabs, "utf8")) : {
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const round = (n) => Math.round(n * 10) / 10;
const tilde = (p) => p.replace(os.homedir(), "~");

function freePort() {
  return new Promise((ok, fail) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
    s.on("error", fail);
  });
}

// CPU seconds a process has used so far (ps prints [[dd-]hh:]mm:ss.cc).
function cpuSeconds(pid) {
  const t = execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).trim();
  return t.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

function listener(port) {
  try { return Number(execFileSync("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split("\n")[0]) || null; }
  catch { return null; }
}

// Opens the stream and calls onEvent(kind, bytes, text, ms) per server-sent event: "data" for a
// frame or patch, "ping" for a comment line. Returns a function that closes it.
function openStream(url, onEvent) {
  const ac = new AbortController();
  const t0 = performance.now();
  (async () => {
    const res = await fetch(url, { signal: ac.signal });
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const event = buf.slice(0, i + 2);
        buf = buf.slice(i + 2);
        onEvent(event.startsWith(":") ? "ping" : "data", Buffer.byteLength(event), event, performance.now() - t0);
      }
    }
  })().catch((e) => { if (e.name !== "AbortError") onEvent("error", 0, String(e), performance.now() - t0); });
  return () => ac.abort();
}

function firstFrame(url) {
  return new Promise((ok, fail) => {
    const close = openStream(url, (kind, bytes, text, ms) => {
      if (kind === "ping") return;
      close();
      if (kind === "error") fail(new Error(text));
      else ok({ ms, bytes, text });
    });
  });
}

// Each section's bytes in a frame: `"key":value`, as the stream writes them.
function sections(text) {
  const json = JSON.parse(text.slice(text.indexOf("data: ") + 6));
  return Object.fromEntries(Object.entries(json).map(([k, v]) => [k, Buffer.byteLength(`${JSON.stringify(k)}:${JSON.stringify(v)}`)]));
}

async function main() {
  const startedAt = new Date();
  const statusBefore = git("status", "--short");
  const port = Number(opt.port) || (await freePort());
  const base = `http://127.0.0.1:${port}`;
  const log = [];
  const t0 = performance.now();
  const child = spawn("npm", ["run", "dev"], {
    cwd: dir, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, [opt["port-env"]]: String(port), [opt["dist-env"]]: opt.dist, NEXT_TELEMETRY_DISABLED: "1" },
  });
  let readyLine = null;
  const onOut = (d) => { const s = String(d); log.push(s); const m = s.match(/Ready in ([\d.]+)\s*(ms|s)/); if (m && !readyLine) readyLine = Number(m[1]) * (m[2] === "s" ? 1000 : 1); };
  child.stdout.on("data", onOut);
  child.stderr.on("data", onOut);
  let exited = null;
  child.on("exit", (code) => { exited = code; });
  const stop = async () => {
    if (exited !== null) return;
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    for (let i = 0; i < 50 && exited === null; i++) await sleep(100);
    if (exited === null) try { process.kill(-child.pid, "SIGKILL"); } catch {}
    for (let i = 0; i < 50 && listener(port); i++) await sleep(100);
  };
  process.on("SIGINT", () => stop().then(() => process.exit(130)));

  const result = { error: null };
  try {
    // Server start: spawn to the port accepting a connection.
    const accepts = () => new Promise((ok) => {
      const s = net.connect(port, "127.0.0.1", () => { s.destroy(); ok(true); });
      s.on("error", () => ok(false));
    });
    let listeningMs = null;
    for (let i = 0; i < 1200 && exited === null; i++) {
      if (await accepts()) { listeningMs = performance.now() - t0; break; }
      await sleep(50);
    }
    if (listeningMs === null) throw new Error(`server did not start (exit ${exited}): ${log.join("").slice(-2000)}`);
    const pid = listener(port);

    // Page HTML: the first request compiles the page in dev; then five warm reads.
    let t = performance.now();
    let html = await (await fetch(`${base}/`)).text();
    const firstPageMs = performance.now() - t;
    const pageMs = [];
    for (let i = 0; i < 5; i++) {
      t = performance.now();
      const res = await fetch(`${base}/`);
      html = await res.text();
      if (!res.ok) throw new Error(`GET / gave ${res.status}`);
      pageMs.push(performance.now() - t);
    }

    // Stream, cold: the first frame while read commands have not landed yet (compiles the route).
    const cold = await firstFrame(`${base}${opt.stream}`);

    // Warm up: one viewer while the read commands land, so caches hold what a running dashboard holds.
    let frames = 0;
    const closeWarm = openStream(`${base}${opt.stream}`, (kind) => { if (kind === "data") frames++; });
    await sleep(Number(opt.warm) * 1000);
    closeWarm();
    await sleep(1500); // the sampler goes idle and forgets its last frame

    // Stream, warm: a fresh viewer while no one else watches, so each one runs a whole tick.
    const warm = [];
    for (let i = 0; i < 5; i++) {
      warm.push(await firstFrame(`${base}${opt.stream}`));
      await sleep(1500);
    }
    const sizes = sections(warm.at(-1).text);
    const total = warm.at(-1).bytes;
    const perTab = Object.fromEntries(Object.entries(TABS).map(([tab, keys]) => [tab, {
      firstFrameBytes: total,
      ownSectionsBytes: keys.includes("*") ? total : keys.reduce((s, k) => s + (sizes[k] ?? 0), 0),
      sections: keys,
    }]));

    // Sampler CPU per tick: the server's CPU with one viewer, less its idle CPU, over the ticks seen.
    const idleStart = cpuSeconds(pid);
    await sleep(Number(opt.cpu) * 1000);
    const idleRate = (cpuSeconds(pid) - idleStart) / Number(opt.cpu);
    let ticks = 0;
    let started = false;
    let cpuStart = 0;
    let wallStart = 0;
    const closeCpu = openStream(`${base}${opt.stream}`, (kind) => { if (started && kind !== "error") ticks++; });
    await sleep(3000);
    started = true;
    cpuStart = cpuSeconds(pid);
    wallStart = performance.now();
    await sleep(Number(opt.cpu) * 1000);
    const cpuUsed = cpuSeconds(pid) - cpuStart;
    const wall = (performance.now() - wallStart) / 1000;
    closeCpu();

    Object.assign(result, {
      serverStart: { listeningMs: round(listeningMs), nextReadyMs: readyLine, mode: "next dev" },
      page: {
        firstRequestMs: round(firstPageMs),
        medianMs: round(median(pageMs)), runsMs: pageMs.map(round),
        bytes: Buffer.byteLength(html), gzipBytes: gzipSync(html).length,
      },
      stream: {
        cold: { ms: round(cold.ms), bytes: cold.bytes },
        warm: { medianMs: round(median(warm.map((w) => w.ms))), runsMs: warm.map((w) => round(w.ms)), medianBytes: median(warm.map((w) => w.bytes)), gzipBytes: gzipSync(warm.at(-1).text).length },
        framesDuringWarmUp: frames,
        sectionBytes: Object.fromEntries(Object.entries(sizes).sort((a, b) => b[1] - a[1])),
        perTab,
      },
      samplerCpu: {
        msPerTick: ticks ? round(((cpuUsed - idleRate * wall) * 1000) / ticks) : null,
        ticks, windowS: round(wall), cpuWithViewerS: round(cpuUsed * 100) / 100,
        idleCpuPerS: round(idleRate * 1000) / 1000,
      },
    });
  } catch (e) {
    result.error = String(e.stack || e);
  } finally {
    await stop();
  }

  const statusAfter = git("status", "--short");
  const report = {
    date: startedAt.toISOString(),
    source: {
      dir: tilde(dir),
      head: git("rev-parse", "--short=9", "HEAD").trim(),
      dirLastCommit: git("log", "-1", "--format=%h", "--", ".").trim(),
      buildFolder: opt.dist,
      port,
    },
    machine: {
      cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGB: Math.round(os.totalmem() / 2 ** 30),
      os: `${os.type()} ${os.release()}`, node: process.version,
      loadAverage: os.loadavg().map((n) => round(n)),
    },
    method: {
      serverStart: "spawn `npm run dev` to the port accepting a TCP connection; nextReadyMs is Next's own \"Ready in\" line",
      page: "GET / once (dev compiles it), then five warm reads; bytes are the HTML as sent, before compression",
      stream: `cold: the first frame of the first connection, read commands not yet landed. warm: after ${opt.warm} s with one viewer, five fresh connections while no one else watches, each running a whole tick; the time is request to the first frame`,
      perTab: "every tab gets the same whole first frame today; ownSectionsBytes is what the sections that tab reads would cost on their own",
      samplerCpu: `the server process's CPU (ps time) over ${opt.cpu} s with one viewer, less its idle CPU over ${opt.cpu} s with none, divided by the stream events seen (frames, patches and pings: one per tick, plus write ticks)`,
    },
    ...result,
    gitStatus: { before: statusBefore, after: statusAfter, unchanged: statusBefore === statusAfter },
  };
  const json = JSON.stringify(report, null, 2) + "\n";
  if (opt.out) fs.writeFileSync(opt.out, json);
  else process.stdout.write(json);
  if (result.error || !report.gitStatus.unchanged) process.exitCode = 1;
}

main();
