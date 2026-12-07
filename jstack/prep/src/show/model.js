// The show's picture of the run, folded from B2's events (jstack/prep/SEAMS.md). Pure: no terminal, no clock of its own.
import { stripEscapes } from "./cells.js";
import { LOT } from "./words.js";

export const KITCHEN_STEPS = ["checks", "checkout", "kitchen", "sync", "team", "board", "gates", "card", "build", "key", "login", "plate"];
const TITLES = { checks: "checks", checkout: "checkout", kitchen: "kitchen", sync: "sync", team: "team", board: "board", gates: "gates",
  card: "card", build: "build", key: "key", login: "login", plate: "plate", install: "install", docs: "docs", tests: "tests" };
const TAPE_KEEP = 2000;
// Step 9's three parts light on dash's own markers (plan §7.8).
const SEGMENTS = [/^\$ bun (?:install\b|run --no-env-file install:frozen\b)/, /^copied .* to /, /^\$ bun run --no-env-file build\b/];

export function createModel() {
  return {
    route: "kitchen", oct: null, dryRun: false, repo: null, version: null, kitchen: null, chef: null,
    steps: KITCHEN_STEPS.map((name, i) => step(i + 1, name)),
    current: 0, // the step whose tape is up
    tape: new Map(), // n -> { cmds: [{cmd, pid, exit, ms, lines}], lines: [{text, stream}], count }
    probes: [], // step 1's commands, a column each: { cmd, tool, exit, version, at }
    ask: null, sheet: null, failure: null, stopped: null, end: null, notes: [], news: [], answers: {},
    lines: 0, lastLineAt: 0, lastEventAt: 0, now: 0, began: false,
  };
}

function step(n, name, title = TITLES[name] ?? name) {
  return { n, name, title, state: "todo", cmds: [], writes: "", network: false, why: "", summary: "", ms: 0, segments: 0, dry: false };
}

const at = (m, n) => m.steps.find((s) => s.n === n);

function tapeFor(m, n) {
  if (!m.tape.has(n)) m.tape.set(n, { cmds: [], lines: [], count: 0 });
  return m.tape.get(n);
}

/** The tool a probe command is about: `git --version` is git, `sw_vers -productVersion` is macOS. */
export function toolOf(cmd) {
  const word = cmd.trim().split(/\s+/)[0].split("/").pop();
  if (word === "sw_vers") return "macos";
  if (word === "uname") return "system";
  if (word === "id") return "user";
  return word;
}

const VERSION = /(\d+\.\d+(?:\.\d+)?)/;

export function apply(m, ev) {
  m.lastEventAt = ev.at ?? m.lastEventAt;
  m.now = Math.max(m.now, ev.at ?? 0);
  switch (ev.type) {
    case "begin": {
      m.began = true;
      m.route = ev.route ?? m.route;
      m.oct = ev.oct ?? null;
      m.dryRun = !!ev.dryRun;
      if (ev.steps?.length) m.steps = ev.steps.map((s) => ({ ...step(s.n, s.name, s.title), ...pick(at(m, s.n)) }));
      break;
    }
    case "step": {
      const s = ensure(m, ev);
      s.state = "running";
      s.dry = !!ev.dry;
      s.started = ev.at;
      m.current = ev.n;
      m.failure = null;
      m.stopped = null;
      if (ev.n >= 4) news(m, `STEP ${ev.n} · ${s.title.toUpperCase()} IS RUNNING`, ev.at);
      break;
    }
    case "command": {
      const t = tapeFor(m, ev.n);
      t.cmds.push({ cmd: ev.cmd, pid: ev.pid, exit: undefined, ms: 0, lines: 0, at: ev.at });
      if (ev.n === 1) m.probes.push({ cmd: ev.cmd, tool: toolOf(ev.cmd), exit: undefined, version: "", at: ev.at });
      const s = at(m, ev.n);
      if (s && s.state !== "running" && s.state !== "failed") s.state = "running";
      if (ev.n && ev.n !== m.current && ev.n >= m.current) m.current = ev.n;
      break;
    }
    case "line": {
      const text = stripEscapes(ev.text ?? "");
      const t = tapeFor(m, ev.n);
      t.lines.push({ text, stream: ev.stream, at: ev.at });
      if (t.lines.length > TAPE_KEEP) t.lines.splice(0, t.lines.length - TAPE_KEEP);
      t.count++;
      const live = t.cmds.findLast?.((c) => c.exit === undefined) ?? t.cmds[t.cmds.length - 1];
      if (live) live.lines++;
      m.lines++;
      m.lastLineAt = ev.at;
      if (ev.n === 1) probeLine(m, ev, text);
      const s = at(m, ev.n);
      if (s && s.name === "build") SEGMENTS.forEach((re, i) => { if (re.test(text)) s.segments = Math.max(s.segments, i + 1); });
      break;
    }
    case "result": {
      const t = tapeFor(m, ev.n);
      const c = [...t.cmds].reverse().find((x) => x.cmd === ev.cmd && x.exit === undefined) ?? t.cmds.at(-1);
      if (c) { c.exit = ev.exit; c.ms = ev.ms; c.endAt = ev.at; }
      if (ev.n === 1) {
        const p = m.probes.find((x) => x.cmd === ev.cmd && x.exit === undefined);
        if (p) { p.exit = ev.exit; p.ms = ev.ms; p.doneAt = ev.at; }
      }
      break;
    }
    case "done": {
      const s = ensure(m, ev);
      s.state = "done";
      s.ms = ev.ms ?? 0;
      s.summary = ev.summary ?? "";
      if (s.name === "build") s.segments = 3;
      s.doneAt = ev.at;
      if (ev.n >= 4) news(m, `STEP ${ev.n} · ${s.title.toUpperCase()} LANDED${s.summary ? ` · ${s.summary.toUpperCase()}` : ""} · ${secs(s.ms)}`, ev.at);
      break;
    }
    case "failed": {
      const s = ensure(m, ev);
      s.state = "failed";
      s.exit = ev.exit;
      m.failure = { ...ev };
      m.current = ev.n;
      news(m, `86! STEP ${ev.n} · ${(ev.cmd ?? s.title).toUpperCase()} EXITED ${ev.exit ?? "ON A SIGNAL"} AT ${clock()} · THE TAPE SAYS WHY`, ev.at, true);
      break;
    }
    case "skipped": {
      const s = ensure(m, ev);
      s.state = "skip";
      s.why = ev.why ?? "";
      break;
    }
    case "stopped": {
      const s = ensure(m, ev);
      s.state = "stopped";
      m.stopped = { ...ev };
      break;
    }
    case "sheet": {
      m.repo = ev.repo ?? m.repo;
      m.version = ev.version ?? m.version;
      m.sheet = { ...ev };
      for (const r of ev.steps ?? []) {
        const s = ensure(m, r);
        Object.assign(s, { cmds: r.cmds ?? [], writes: r.writes ?? "", network: !!r.network, why: r.why ?? "" });
        if (s.state === "todo" || s.state === "update" || s.state === "skip" || s.state === "done") {
          s.state = r.state === "skip" ? "skip" : r.state ?? s.state;
        }
      }
      if (ev.kitchen) m.kitchen = ev.kitchen;
      if (ev.chef) m.chef = ev.chef;
      break;
    }
    case "ask": {
      m.ask = { ...ev, typed: "", pick: Math.max(0, (ev.choices ?? []).findIndex((c) => c.value === ev.default)) };
      break;
    }
    case "answer": {
      if (m.ask && m.ask.id === ev.id) m.ask = null;
      m.answers[ev.id] = ev.value;
      if (ev.id === "kitchen" || ev.id === "name") m.kitchen = String(ev.value);
      if (ev.id === "chef") m.chef = String(ev.value);
      if (ev.id === "repo" && typeof ev.value === "string") m.repo = ev.value;
      break;
    }
    case "note": {
      m.notes.push({ n: ev.n, level: ev.level ?? "info", text: ev.text, at: ev.at });
      if (m.notes.length > 50) m.notes.shift();
      if (ev.n === 1) probeNote(m, ev.text);
      break;
    }
    case "end": {
      m.end = { ...ev };
      if (ev.exit === 0) news(m, nothingRan(m) ? `ALREADY PLATED · JSTACK ${m.version ?? "UNKNOWN"} · NOTHING TO DO` : LOT, ev.at);
      break;
    }
  }
  return m;
}

function pick(s) {
  return s ? { state: s.state, summary: s.summary } : {};
}

function ensure(m, ev) {
  let s = at(m, ev.n);
  if (!s) {
    s = step(ev.n, ev.name ?? `step ${ev.n}`, ev.title);
    m.steps.push(s);
    m.steps.sort((a, b) => a.n - b.n);
  }
  if (ev.name && s.name !== ev.name) { s.name = ev.name; s.title = ev.title ?? TITLES[ev.name] ?? ev.name; }
  return s;
}

/** A probe's line: credited to the probe whose tool it names, else the oldest probe still without a version. */
function probeLine(m, ev, text) {
  let p = ev.cmd ? m.probes.find((x) => x.cmd === ev.cmd) : null;
  if (!p) p = m.probes.find((x) => !x.version && text.toLowerCase().includes(x.tool)) ?? m.probes.find((x) => !x.version);
  if (!p || p.version) return;
  const v = text.match(VERSION);
  p.version = p.tool === "system" || p.tool === "user" ? text.trim().split(/\s+/)[0] : v ? v[1] : text.trim().slice(0, 24);
}

function probeNote(m, text) {
  const p = m.probes.find((x) => text.toLowerCase().includes(x.tool === "macos" ? "macos" : x.tool));
  if (p && /too old/i.test(text)) p.old = text;
}

function news(m, text, at, urgent = false) {
  m.news.push({ text, at, urgent });
  if (m.news.length > 40) m.news.shift();
}

export function everythingDone(m) {
  return m.steps.filter((s) => s.n >= 4).every((s) => s.state === "done" || s.state === "skip");
}

/** Already plated: every step was done or skipped before this run, so none of them ran. */
export const nothingRan = (m) => everythingDone(m) && !m.steps.some((s) => s.n >= 4 && s.doneAt !== undefined);

export const secs = (ms) => (ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} S` : `${Math.floor(ms / 60000)} MIN ${Math.round((ms % 60000) / 1000)} S`);

function clock() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Counts of the plan's states for the static lines and the run sheet. */
export function tally(m) {
  const c = { done: 0, todo: 0, update: 0, skip: 0, failed: 0, running: 0 };
  for (const s of m.steps) c[s.state === "stopped" ? "failed" : s.state] = (c[s.state] ?? 0) + 1;
  return c;
}

/** What Chipolata should be doing (plan §11), as poseFor's phase. */
export function dogPhase(m, { now = m.now, lastKeyAt = 0 } = {}) {
  if (m.failure || m.stopped) return "failed";
  if (m.end) return m.end.exit === 0 ? (nothingRan(m) ? "nothing-to-do" : "done") : "failed";
  if (m.ask) {
    // Sniffing: prep needs you to do something yourself (a fix, a tool to install, a credential), not just choose.
    if (/\bfix\b|install|credential|password|unlock/i.test(`${m.ask.id} ${m.ask.text}`)) return "needs-you";
    return now - Math.max(lastKeyAt, m.ask.at ?? 0) > 120000 ? "idle-long" : "waiting";
  }
  if (m.steps.some((s) => s.state === "running")) return "running";
  return "waiting";
}
