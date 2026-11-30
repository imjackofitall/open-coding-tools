// What the ticker says: the run-down (plan §6.1), the thanks (§6.2) and the run's news (§6.3).
import fs from "node:fs";
import path from "node:path";

/** The version as sync reports it, and the system: `jstack sha256:1a2b… on macOS`. A missing version reads unknown. */
export function versionLabel(version, platform = process.platform) {
  const os = platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : platform;
  return `jstack ${version ? String(version) : "unknown"} on ${os}`;
}

/** Sibling folders of the checkout that hold kitchen/jstack.lock: read, never written. */
export function otherKitchens(oct, repo) {
  if (!oct) return [];
  const parent = path.dirname(path.resolve(oct));
  try {
    return fs.readdirSync(parent, { withFileTypes: true })
      .filter((d) => d.isDirectory() && path.join(parent, d.name) !== path.resolve(repo ?? "") &&
        fs.existsSync(path.join(parent, d.name, "kitchen", "jstack.lock")))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/** The people and tools prep stands on. */
export const THANKS = [
  "Lauren Tan, for pstack and the kitchen it's modelled on",
  "Birgitta Böckeler, for Harness Engineering",
  "Jake Van Clief and David McDermott, for Interpretable Context",
  "The Sketchbook in packages/design, for the paper and the pen",
  "OpenMPT, whose openmpt123 renders the tunes",
  "DrPetter, for sfxr, which the stings are made from",
];

/** The whole run-down, in capitals. A slot with no value reads UNKNOWN, never 0. */
export function rundown({ version, kitchen, toGo, others = [], size }) {
  const K = kitchen ? kitchen.toUpperCase() : "UNKNOWN";
  return [
    `PREP IS SETTING UP JSTACK ${version ? String(version).toUpperCase() : "UNKNOWN"} IN ${K}`,
    "JSTACK IS MADE TO BE COPIED. EVERY KITCHEN TAKES A COPY AND SENDS BACK WHAT IT SHARPENS",
    `${toGo ?? "UNKNOWN"} STEPS TO GO. EACH ONE IS A REAL COMMAND, AND EVERY LINE IT PRINTS ENDS UP ON THIS SCREEN`,
    "THE ONLY TRAFFIC OFF THIS MACHINE IS GIT AND NPM DOING THEIR JOBS",
    `NO SUDO. NOTHING WRITTEN OUTSIDE ${K} BAR ONE LAUNCHAGENT, AND ONLY IF YOU SAY SO`,
    ...(others.length ? [`OTHER KITCHENS ON THIS MACHINE: ${others.map((k) => k.toUpperCase()).join(", ")}`] : []),
    "CHIPOLATA IS UNDER THE PASS. MIND THE DOG",
    `BUILT ON WORK BY ${THANKS.map((t) => t.toUpperCase()).join(" ... ")}`,
    size ? `NODE_MODULES CAME TO ${size}. BLAME NPM` : "NODE_MODULES WILL BE BIG. BLAME NPM",
    "ANY KEY WHEN YOU'RE READY, CHEF",
  ].join(" ... ");
}

/** Sentence case for Calm: the same words, not shouted. */
export function sentenceCase(s) {
  return s.toLowerCase().replace(/(^|[.!?·:] +|\.\.\. )([a-z])/g, (_, a, b) => a + b.toUpperCase())
    .replace(/\bjstack\b/g, "jstack").replace(/\bnpm\b/g, "npm");
}

/** The line between loops of the run-down, and the news when a run ends well. */
export const LOT = "THAT'S THE LOT";

const SEP = "  ≈≈  ";

/**
 * The ticker's queue. Newest news first, a failure jumps the queue; with nothing new for 30 s it reads the
 * run-down. The offset moves at 6 letters a second in Live, 4 in Calm, on the show's clock.
 */
export class Ticker {
  constructor() {
    this.text = "";
    this.seen = 0; // news items already queued
    this.lastNewsAt = -Infinity;
    this.between = false;
    this.base = 0; // letters dropped off the front
  }

  /** The letters on screen at scroll position pos (letters moved so far, which the show's clock advances):
   *  { text, first } where first is the absolute index of text's first letter. */
  window(m, pos, width, { calm, extras }) {
    let start = Math.floor(pos) - this.base;
    if (start > 4000) { this.text = [...this.text].slice(start - 200).join(""); this.base += start - 200; start = 200; }
    let guard = 0;
    while ([...this.text].length - start < width + 4 && guard++ < 8) {
      const next = this.next(m, extras);
      this.text += (this.text ? SEP : " ".repeat(width)) + (calm ? sentenceCase(next) : next);
    }
    return { text: [...this.text].slice(start, start + width).join(""), first: start + this.base };
  }

  next(m, { rundownText, running }) {
    const fresh = m.news.slice(this.seen);
    if (fresh.length) {
      const urgent = fresh.filter((x) => x.urgent);
      const pick = (urgent.length ? urgent : fresh).at(-1);
      this.seen = m.news.length;
      this.lastNewsAt = m.now;
      return pick.text;
    }
    if (running && m.now - this.lastNewsAt < 30000) return running;
    this.between = !this.between;
    return this.between ? rundownText : LOT;
  }
}

/** The running step's line: `STEP 7 · DASH INSTALL IS ON NPM RUN BUILD · 1,204 LINES SO FAR`. */
export function runningLine(m) {
  const s = m.steps.find((x) => x.state === "running");
  if (!s) return "";
  const t = m.tape.get(s.n);
  const cmd = t?.cmds.at(-1)?.cmd ?? s.title;
  const marker = t ? [...t.lines].reverse().find((l) => /^\$ /.test(l.text)) : null;
  const short = cmd.split(/\s+/).slice(0, 2).map((w) => w.split("/").pop()).join(" ").toUpperCase();
  const on = marker ? ` IS ON ${marker.text.slice(2).toUpperCase()}` : " IS RUNNING";
  return `STEP ${s.n} · ${short}${on} · ${(t?.count ?? 0).toLocaleString("en-AU")} LINES SO FAR`;
}
