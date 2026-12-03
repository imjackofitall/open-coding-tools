import { gzipSync } from "node:zlib";
import { dataOf } from "../scripts/sse.mjs";

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];
const round = (n) => Math.round(n * 10) / 10;
const record = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const duration = (x) => Number.isFinite(x) && x >= 0;
const count = (x) => Number.isSafeInteger(x) && x >= 0;

// BSD ps can include hundredths, and long-running Linux processes can include days.
function cpuSeconds(raw) {
  const m = typeof raw === "string" && /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(raw.trim());
  if (!m) throw new Error("missing or invalid service CPU time");
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

function frameOf(frame) {
  if (!duration(frame?.ms) || typeof frame.text !== "string") throw new Error("missing or invalid stream frame");
  const data = dataOf(frame.text);
  if (data === undefined) throw new Error("missing stream frame data");
  let value;
  try { value = JSON.parse(data); }
  catch { throw new Error("invalid stream frame JSON"); }
  if (!record(value) || (("badges" in value || "sections" in value) && (!record(value.badges) || !record(value.sections)))) {
    throw new Error("invalid stream frame data");
  }
  // The source dashboard sent a flat frame; the kitchen display sends sections and badges.
  return "badges" in value ? value.sections : value;
}

/** No I/O: the same observations always produce the same report. */
export function buildReport(input) {
  const { date, source, machine, startup, page, stream, service, tabs, cpuS, warmS, gitStatus } = input;
  if (!record(source) || !record(machine) || !Number.isFinite(Date.parse(date)) ||
      typeof gitStatus?.before !== "string" || typeof gitStatus?.after !== "string") throw new Error("missing capture provenance");
  if (!duration(startup?.listeningMs) || !(startup.nextReadyMs === null || duration(startup.nextReadyMs))) throw new Error("missing or invalid startup observation");
  if (typeof page?.html !== "string" || !/<html(?:\s|>)/i.test(page.html) || !duration(page.firstPageMs) ||
      !Array.isArray(page.pageMs) || !page.pageMs.length || !page.pageMs.every(duration)) throw new Error("missing or invalid page observation");
  if (!duration(warmS) || !Array.isArray(stream?.warm) || stream.warm.length !== page.pageMs.length || !count(stream.frames)) throw new Error("missing or invalid stream observations");
  if (!duration(cpuS) || !cpuS || !duration(service?.wall) || !service.wall || !count(service.ticks)) throw new Error("missing or invalid service observation");
  if (!record(tabs) || !Object.values(tabs).every((keys) => Array.isArray(keys) && keys.every((key) => typeof key === "string"))) throw new Error("missing or invalid tab sections");

  const idleRate = (cpuSeconds(service.idleEnd) - cpuSeconds(service.idleStart)) / cpuS;
  const cpuUsed = cpuSeconds(service.cpuEnd) - cpuSeconds(service.cpuStart);
  if (idleRate < 0 || cpuUsed < 0) throw new Error("service CPU time went backwards");
  frameOf(stream.cold);
  const warm = stream.warm;
  let sections;
  for (const frame of warm) sections = frameOf(frame);
  const sizes = Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, Buffer.byteLength(`${JSON.stringify(k)}:${JSON.stringify(v)}`)]));
  const last = warm.at(-1).text;
  const total = Buffer.byteLength(last);

  return {
    date, source, machine,
    method: {
      serverStart: "spawn `bun --bun run dev` to the port accepting a TCP connection; nextReadyMs is Next's own \"Ready in\" line",
      page: `GET / once (dev compiles it), then ${page.pageMs.length} warm reads; bytes are the HTML as sent, before compression`,
      stream: `cold: the first frame of the first connection. warm: after ${warmS} s with one viewer, ${warm.length} fresh connections; the time is request to the first frame`,
      perTab: "firstFrameBytes is the full captured event; ownSectionsBytes is what the named sections would cost on their own",
      samplerCpu: `the server process's CPU (ps time) over ${cpuS} s with one viewer, less its idle CPU over ${cpuS} s with none, divided by stream events seen`,
    },
    error: null,
    serverStart: { listeningMs: round(startup.listeningMs), nextReadyMs: startup.nextReadyMs, mode: "next dev" },
    page: {
      firstRequestMs: round(page.firstPageMs), medianMs: round(median(page.pageMs)), runsMs: page.pageMs.map(round),
      bytes: Buffer.byteLength(page.html), gzipBytes: gzipSync(page.html).length,
    },
    stream: {
      cold: { ms: round(stream.cold.ms), bytes: Buffer.byteLength(stream.cold.text) },
      warm: { medianMs: round(median(warm.map((w) => w.ms))), runsMs: warm.map((w) => round(w.ms)), medianBytes: median(warm.map((w) => Buffer.byteLength(w.text))), gzipBytes: gzipSync(last).length },
      framesDuringWarmUp: stream.frames,
      sectionBytes: Object.fromEntries(Object.entries(sizes).sort((a, b) => b[1] - a[1])),
      perTab: Object.fromEntries(Object.entries(tabs).map(([tab, keys]) => [tab, {
        firstFrameBytes: total,
        ownSectionsBytes: keys.includes("*") ? total : keys.reduce((s, k) => s + (Object.hasOwn(sizes, k) ? sizes[k] : 0), 0),
        sections: keys,
      }])),
    },
    samplerCpu: {
      msPerTick: service.ticks ? round(((cpuUsed - idleRate * service.wall) * 1000) / service.ticks) : null,
      ticks: service.ticks, windowS: round(service.wall), cpuWithViewerS: round(cpuUsed * 100) / 100,
      idleCpuPerS: round(idleRate * 1000) / 1000,
    },
    gitStatus: { ...gitStatus, unchanged: gitStatus.before === gitStatus.after },
  };
}
