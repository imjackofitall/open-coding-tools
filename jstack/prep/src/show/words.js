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
 * The finish's ticker. The newest news first (a failure jumps the queue), then the closing run-down and the lot in
 * turn. The offset moves at 6 letters a second in Live, 4 in Calm, on the show's clock.
 */
export class Ticker {
  constructor() {
    this.text = "";
    this.seen = 0; // news items already queued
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

  next(m, { rundownText }) {
    const fresh = m.news.slice(this.seen);
    if (fresh.length) {
      const urgent = fresh.filter((x) => x.urgent);
      const pick = (urgent.length ? urgent : fresh).at(-1);
      this.seen = m.news.length;
      return pick.text;
    }
    this.between = !this.between;
    return this.between ? rundownText : LOT;
  }
}

/** The finish's run-down, in capitals: what's ready and who it stands on. */
export function closing({ kitchen, version }) {
  const K = kitchen ? kitchen.toUpperCase() : "THE KITCHEN";
  return [
    `${K} IS READY FOR SERVICE WITH JSTACK ${version ? String(version).toUpperCase() : "UNKNOWN"}`,
    "JSTACK IS MADE TO BE COPIED. EVERY KITCHEN TAKES A COPY AND SENDS BACK WHAT IT SHARPENS",
    `BUILT ON WORK BY ${THANKS.map((t) => t.toUpperCase()).join(" ... ")}`,
    "CHIPOLATA IS UNDER THE PASS. MIND THE DOG",
  ].join(" ... ");
}

/** A message as a sentence: a capital, and a full stop unless it already ends in one or in a path. */
export function sentence(s) {
  const t = String(s ?? "").trim();
  if (!t) return t;
  const up = t[0].toUpperCase() + t.slice(1);
  return /[.!?:]$/.test(up) || /\/\S*$/.test(up) ? up : `${up}.`;
}

// What each step is doing, in one plain sentence.
const DOING = {
  checks: () => "Looking for the tools prep needs.",
  checkout: () => "Checking the jstack checkout prep runs from.",
  kitchen: () => "Finding the kitchen.",
  sync: (k) => `Copying jstack into ${k}.`,
  team: () => "Writing the kitchen's team into kitchen.config.",
  board: () => "Putting the first card on the board.",
  gates: () => "Wiring jstack's gates into Claude Code.",
  card: () => "Writing the display's settings.",
  build: (_, s) => `Building the display: ${["installing frozen dependencies", "installing frozen dependencies", "copying the design files", "building with Bun"][s.segments ?? 0]}.`,
  key: () => "Starting the display, which seals the owner key to this Mac's Secure Enclave.",
  login: () => "Setting the display to start when you log in.",
  plate: () => "Committing the kitchen.",
  install: () => "Installing the workshop's packages.",
  docs: () => "Checking the docs site.",
  tests: () => "Running jstack's tests.",
};

/** The one sentence a step's screen says: what it's doing, or how it ended. */
export function stepSentence(s, kitchen) {
  if (s.state === "done") return s.summary ? sentence(s.summary) : "Done.";
  if (s.state === "skip") return sentence(`skipped: ${s.why || "not needed"}`);
  if (s.state === "todo" || s.state === "update") return "Waiting for its turn.";
  return (DOING[s.name] ?? (() => sentence(`running ${s.title}`)))(kitchen ?? "the kitchen", s);
}

/** The finish's summary of the run: what ran, what was skipped, how long it took. */
export function finishedLine(ran, skipped, ms) {
  const time = ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${Math.round(ms / 1000)} s`;
  const list = (a) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a.at(-1)}` : a[0]);
  return `Ran ${ran.length ? list(ran) : "nothing"} in ${time}.${skipped.length ? ` Skipped ${list(skipped)}.` : ""}`;
}
