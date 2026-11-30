// The show's face for prep (prep/SEAMS.md): attach(events, flags) takes the terminal, draws the run, answers asks,
// and gives the terminal back on every way out: close(), exit, an uncaught error, SIGINT, SIGTERM, Ctrl-Z and back.
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pickCut } from "./intro.js";
import { detectTier } from "./palette.js";
import { Show } from "./show.js";

const ENTER = "\x1b[?1049h\x1b[?25l\x1b[?1004h\x1b[?2031h";
const LEAVE = "\x1b[?2026l\x1b[?1004l\x1b[?2031l\x1b[0m\x1b[?25h\x1b[?1049l";
const PREP_JS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../prep.js");

export async function attach(events, flags = {}, io = {}) {
  const out = io.stdout ?? process.stdout, inp = io.stdin ?? process.stdin;
  const env = io.env ?? process.env;
  const ssh = !!(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY);
  const tier = detectTier(env, flags.tier);
  const motion = flags.motion ?? env.JSTACK_MOTION;

  // Ask the terminal for its paper (mode 2031) and the kitty keyboard protocol, with device attributes as the
  // sentinel, while macOS says whether reduced motion is on. Neither waits more than 80 ms.
  const [replies, reduced] = await Promise.all([query(out, inp), motion ? false : reducedMotion()]);
  const calm = motion === "calm" || (!motion && reduced);
  const paper = flags.paper === "day" || flags.paper === "night" ? flags.paper : replies.paper ?? "night";
  const firstRun = !fs.existsSync(path.join(flags.repo ?? process.cwd(), ".scratch", "prep", "state.json"));
  const cut = pickCut({ flag: flags.intro, ssh, calm, firstForVersion: firstRun });
  const quiet = env.JSTACK_SOUND === "off" || flags.sound === "off" || env.CI || ssh;
  const sound = quiet ? "off" : flags.sound ?? env.JSTACK_SOUND ?? (firstRun ? "all" : "events");

  const show = new Show({ w: out.columns || 80, h: out.rows || 24, tier, paper, calm, ssh, cut, sound, flags });
  const t0 = performance.now();
  const clock = () => performance.now() - t0;
  let live = true, kitty = replies.kitty, timer = null, kick = null, finish, after = null, escTimer = null, pending = "";
  const done = new Promise((resolve) => { finish = resolve; });

  const enter = () => {
    if (inp.isTTY) inp.setRawMode(true);
    out.write(ENTER + (kitty ? "\x1b[>1u" : ""));
    show.writer.invalidate();
  };
  const restore = () => {
    if (!live) return;
    live = false;
    try { out.write((kitty ? "\x1b[<u" : "") + LEAVE); } catch { /* the terminal is gone */ }
    try { if (inp.isTTY) inp.setRawMode(false); } catch { /* the terminal is gone */ }
  };

  const draw = () => {
    timer = null;
    if (!live) return;
    const start = performance.now();
    const bytes = show.frame(clock());
    let lagging = false;
    if (bytes) lagging = out.write(bytes) === false;
    const interval = 1000 / show.fps(clock());
    const took = performance.now() - start;
    // If a frame takes longer to write than one interval, the clock halves until writes catch up.
    if (lagging || took > interval) show.slow = Math.min(8, show.slow * 2);
    else if (show.slow > 1 && took < interval / 4) show.slow = Math.max(1, show.slow / 2);
    if (lagging) out.once("drain", () => schedule(0));
    else schedule(Math.max(1, interval - took));
  };
  const schedule = (ms) => {
    if (!live) return;
    clearTimeout(timer);
    timer = setTimeout(draw, ms);
  };
  // Keys and asks draw within a few ms; output lines wait for the next tick, so a burst lands in one frame.
  const soon = () => {
    if (kick || !live) return;
    kick = setTimeout(() => { kick = null; schedule(0); }, 4);
  };

  const off = events.on((ev) => {
    show.event(ev, clock());
    if (ev.type !== "line") soon();
  });

  const act = (a) => {
    if (!a) return;
    if (a.do === "reply") a.reply?.(a.value);
    else if (a.do === "interrupt") process.kill(process.pid, "SIGINT");
    else if (a.do === "finish") finish();
    else if (a.do === "undo") { after = "undo"; finish(); }
    else if (a.do === "suspend") suspend();
    else if (a.do === "log") pager(a.path);
    else if (a.do === "open") openDisplay();
    soon();
  };

  const onData = (chunk) => {
    pending += chunk;
    if (escTimer) { clearTimeout(escTimer); escTimer = null; }
    const { keys, rest, paper: p } = parseKeys(pending);
    pending = rest;
    if (p) show.setPaper(flags.paper ? show.P.paperName : p);
    for (const k of keys) act(show.key(k, clock()));
    // A lone Esc is Esc once 25 ms pass with no more bytes.
    if (pending === "\x1b") escTimer = setTimeout(() => { pending = ""; act(show.key("esc", clock())); }, 25);
  };

  let resizeTimer = null;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { show.resize(out.columns || 80, out.rows || 24); schedule(0); }, 60);
  };

  const suspend = () => {
    restore();
    process.once("SIGCONT", () => { live = true; enter(); schedule(0); });
    process.kill(process.pid, "SIGTSTP");
  };
  const pager = (file) => {
    restore();
    spawnSync(env.PAGER || "less", [file], { stdio: "inherit" });
    live = true;
    enter();
    schedule(0);
  };
  const openDisplay = () => {
    const dash = path.join(show.m.repo ?? process.cwd(), "dashboard", "bin", "dash");
    if (!fs.existsSync(dash)) return;
    spawn(dash, ["open"], { cwd: path.dirname(path.dirname(dash)), detached: true, stdio: "ignore" }).unref();
  };

  // Every way out gives the terminal back. A signal nobody else handles ends prep, as it would have.
  const onExit = () => restore();
  const onSignal = (sig) => () => {
    if (show.m.end) finish(); // the run is over: nothing left to stop, so the end screen goes
    if (process.listenerCount(sig) > 1) return; // the run handles it, and calls close()
    restore();
    process.exit(sig === "SIGINT" ? 130 : 143);
  };
  const sigint = onSignal("SIGINT"), sigterm = onSignal("SIGTERM");
  process.on("exit", onExit);
  process.on("SIGINT", sigint);
  process.on("SIGTERM", sigterm);
  inp.setEncoding?.("utf8");
  inp.on("data", onData);
  inp.resume?.();
  out.on("resize", onResize);
  enter();
  schedule(0);

  return {
    show,
    close: async () => {
      // The end stays up (the install notes, or the failure and its fix) until q.
      if (show.m.end) await done;
      off();
      clearTimeout(timer); clearTimeout(kick); clearTimeout(resizeTimer); clearTimeout(escTimer);
      restore();
      inp.off("data", onData);
      inp.pause?.();
      out.off("resize", onResize);
      process.off("exit", onExit);
      process.off("SIGINT", sigint);
      process.off("SIGTERM", sigterm);
      if (after === "undo" && fs.existsSync(PREP_JS)) {
        spawnSync(process.execPath, [PREP_JS, "undo"], { stdio: "inherit", cwd: show.m.repo ?? process.cwd() });
      }
    },
  };
}

/** Sends the startup queries and reads replies until device attributes come back, or 80 ms. */
function query(out, inp) {
  return new Promise((resolve) => {
    if (!inp.isTTY || !out.isTTY) return resolve({});
    let buf = "";
    const res = {};
    const finish = () => {
      clearTimeout(t);
      inp.off("data", on);
      inp.pause();
      resolve(res);
    };
    const on = (d) => {
      buf += d;
      const p = buf.match(/\x1b\[\?997;([12])n/);
      if (p) res.paper = p[1] === "1" ? "night" : "day";
      if (/\x1b\[\?\d+u/.test(buf)) res.kitty = true;
      if (/\x1b\[\?[\d;]*c/.test(buf)) finish();
    };
    const t = setTimeout(finish, 80);
    inp.setRawMode(true);
    inp.setEncoding("utf8");
    inp.on("data", on);
    inp.resume();
    out.write("\x1b[?996n\x1b[?u\x1b[c");
  });
}

/** macOS reduced motion, read with `defaults`. Anything else, or no answer in 80 ms: off. */
function reducedMotion() {
  if (process.platform !== "darwin") return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = execFile("defaults", ["read", "com.apple.universalaccess", "reduceMotion"], { timeout: 80 }, (err, stdout) => {
      resolve(!err && stdout.trim() === "1");
    });
    child.on("error", () => resolve(false));
  });
}

const CSI_U = { 27: "esc", 13: "enter", 127: "backspace", 9: "tab" };

/** Splits raw input into key names. Returns the keys, any unfinished tail, and a paper reply if one came. */
export function parseKeys(s) {
  const keys = [];
  let paper = null, i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "\x1b") {
      if (i + 1 >= s.length) break; // maybe the start of a sequence: wait
      if (s[i + 1] === "[" || s[i + 1] === "O") {
        const m = /^\x1b[[O]([?<>=]?)([\d;:]*)([ -/]*)([@-~])/.exec(s.slice(i));
        if (!m) { if (s.length - i < 16) break; keys.push("esc"); i++; continue; }
        const [all, priv, params, , fin] = m;
        i += all.length;
        if (priv === "?" && fin === "n") { const p = params.split(";"); if (p[0] === "997") paper = p[1] === "1" ? "night" : "day"; continue; }
        if (priv) continue; // replies to our queries
        if (fin === "I") { keys.push("focus-in"); continue; }
        if (fin === "O") { keys.push("focus-out"); continue; }
        if ("ABCD".includes(fin) && fin.length === 1) { keys.push({ A: "up", B: "down", C: "right", D: "left" }[fin]); continue; }
        if (fin === "u") {
          const [code, mods = "1"] = params.split(";");
          const n = Number(code.split(":")[0]);
          const ctrl = ((Number(mods.split(":")[0]) - 1) & 4) !== 0;
          const name = CSI_U[n] ?? String.fromCodePoint(n);
          keys.push(ctrl ? `ctrl-${name.toLowerCase()}` : name);
          continue;
        }
        continue;
      }
      keys.push("esc");
      i++;
      continue;
    }
    i += c.length;
    if (c === "\r" || c === "\n") keys.push("enter");
    else if (c === "\x7f" || c === "\b") keys.push("backspace");
    else if (c === "\x03") keys.push("ctrl-c");
    else if (c === "\x1a") keys.push("ctrl-z");
    else if (c === "\t") keys.push("tab");
    else if (c >= " ") {
      const cp = s.codePointAt(i - 1);
      const ch = String.fromCodePoint(cp);
      if (ch.length === 2) i++;
      keys.push(ch);
    }
  }
  return { keys, rest: s.slice(i), paper };
}
