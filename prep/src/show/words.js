// What the scroller says: the scrolltext (plan §6.1), the greets (§6.2) and the run's news (§6.3).
import fs from "node:fs";
import path from "node:path";

/** The release name in scene form: `sha256:1a2b…` becomes `SHA256-1A2B…`. A missing version reads UNKNOWN. */
export function releaseName(version, platform = process.platform) {
  const v = version ? String(version).replace(/[:/ ]/g, "-").toUpperCase() : "UNKNOWN";
  return `JSTACK.${v}.${platform === "darwin" ? "MACOS" : platform.toUpperCase()}-JKC`;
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

export function greets({ chef, kitchen, others = [] }) {
  return [
    `${(chef ?? "the chef").toUpperCase()} AND ${(kitchen ?? "the kitchen").toUpperCase()}`,
    ...others.map((k) => k.toUpperCase()),
    "LAUREN TAN, FOR PSTACK AND THE KITCHEN IT'S MODELLED ON",
    "BIRGITTA BÖCKELER, FOR HARNESS ENGINEERING",
    "JAKE VAN CLIEF AND DAVID MCDERMOTT, FOR INTERPRETABLE CONTEXT",
    "THE SKETCHBOOK IN PACKAGES/DESIGN, FOR THE PAPER AND THE PEN",
    "CHIPOLATA, WHO LIVES UNDER THE PASS",
    "OPENMPT, WHOSE OPENMPT123 RENDERS THE TUNES",
    "DRPETTER, FOR SFXR, THE STINGS' RECIPE",
    "KARSTEN OBARSKI, FOR FOUR CHANNELS IN 1987",
    "RESEARCH ARTS, WHO DREW THE SCREENS IN HACKERS",
    "RESPECT TO THE CRACKERS AND CODERS: RAZOR 1911, FAIRLIGHT, PARADOX, KEFRENS, FUTURE CREW. AND TO THE ANSI ARTISTS: ACID, ICE",
  ];
}

/** The whole scrolltext. A slot with no value reads UNKNOWN, never 0. */
export function scrolltext({ version, kitchen, toGo, chef, others, size }) {
  const K = kitchen ? kitchen.toUpperCase() : "UNKNOWN";
  const nodeModules = size ? `NO GREETS TO NODE_MODULES, ${size} OF IT, YOU KNOW WHAT YOU DID` : "NO GREETS TO NODE_MODULES, YOU KNOW WHAT YOU DID";
  return [
    `YES CHEF! JKC BRINGS YOU JSTACK ${version ? String(version).toUpperCase() : "UNKNOWN"} FOR ${K}`,
    "NO CRACK NEEDED THIS TIME. JSTACK IS MADE TO BE COPIED. EVERY KITCHEN COPIES IT AND SENDS BACK WHAT IT SHARPENS",
    `${toGo ?? "UNKNOWN"} STEPS TO GO. EACH ONE IS A REAL COMMAND AND EVERY LINE IT PRINTS LANDS ON THIS SCREEN`,
    "THE ONLY TRAFFIC OFF THIS MACHINE IS GIT AND NPM DOING THEIR JOBS",
    `NO SUDO. NOTHING WRITTEN OUTSIDE ${K} BAR ONE LAUNCHAGENT, AND ONLY IF YOU SAY SO`,
    "CHIPOLATA IS UNDER THE PASS. MIND THE DOG",
    `GREETS FLY OUT TO ... ${greets({ chef, kitchen, others }).join(" ... ")}`,
    nodeModules,
    "PRESS ANY KEY, CHEF. JKC SIGNING OFF. HEARD?",
  ].join(" ... ");
}

/** Sentence case for Calm: the same words, not shouted. */
export function sentenceCase(s) {
  return s.toLowerCase().replace(/(^|[.!?·:] +|\.\.\. )([a-z])/g, (_, a, b) => a + b.toUpperCase())
    .replace(/\bjkc\b/g, "JKC").replace(/\bjstack\b/g, "jstack").replace(/\bnpm\b/g, "npm");
}

const SEP = "  ≈≈  ";

/**
 * The scroller's queue. Newest news first, a failure jumps the queue; with nothing new for 30 s it reads the
 * greets. The offset moves at 6 letters a second in Live, 4 in Calm, on the show's clock.
 */
export class Ticker {
  constructor() {
    this.text = "";
    this.seen = 0; // news items already queued
    this.lastNewsAt = -Infinity;
    this.signedOff = false;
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

  next(m, { greetsText, running }) {
    const fresh = m.news.slice(this.seen);
    if (fresh.length) {
      const urgent = fresh.filter((x) => x.urgent);
      const pick = (urgent.length ? urgent : fresh).at(-1);
      this.seen = m.news.length;
      this.lastNewsAt = m.now;
      return pick.text;
    }
    if (running && m.now - this.lastNewsAt < 30000) return running;
    this.signedOff = !this.signedOff;
    return this.signedOff ? greetsText : "JKC SIGNING OFF";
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
