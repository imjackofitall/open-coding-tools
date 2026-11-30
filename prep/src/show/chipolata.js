// Chipolata, from jstack/mascot/term/*.ans: 32 columns by 9 rows of truecolour half-blocks. The art is parsed
// into pixels (two a cell, top and bottom), so a transparent pixel takes whatever paper is under it.
// The mascot README's rules hold: never recoloured, never mirrored, no words, one per view.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TERM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../jstack/mascot/term");
export const POSES = ["sitting", "trotting-1", "trotting-2", "sniffing", "ears-flat", "tail-going", "asleep"];
export const DOG_W = 32, DOG_H = 9;

/** Parses .ans text into { w, h, px }: px[y*2+half][x] is a colour or -1 for clear. */
export function parseAns(text) {
  const lines = text.replace(/\n$/, "").split("\n");
  const rows = [];
  let w = 0;
  for (const line of lines) {
    let fg = -1, bg = -1;
    const top = [], bot = [];
    const re = /\x1b\[([0-9;]*)m|([\s\S])/gu;
    for (let m; (m = re.exec(line));) {
      if (m[1] !== undefined) {
        const p = m[1] === "" ? [0] : m[1].split(";").map(Number);
        for (let i = 0; i < p.length; i++) {
          if (p[i] === 0) { fg = -1; bg = -1; }
          else if (p[i] === 38 && p[i + 1] === 2) { fg = (p[i + 2] << 16) | (p[i + 3] << 8) | p[i + 4]; i += 4; }
          else if (p[i] === 48 && p[i + 1] === 2) { bg = (p[i + 2] << 16) | (p[i + 3] << 8) | p[i + 4]; i += 4; }
          else if (p[i] === 39) fg = -1;
          else if (p[i] === 49) bg = -1;
        }
        continue;
      }
      const ch = m[2];
      if (ch === "▀") { top.push(fg); bot.push(bg); }
      else if (ch === "▄") { top.push(bg); bot.push(fg); }
      else if (ch === "█") { top.push(fg); bot.push(fg); }
      else { top.push(bg); bot.push(bg); }
    }
    rows.push(top, bot);
    w = Math.max(w, top.length);
  }
  return { w, h: lines.length, px: rows };
}

const cache = new Map();
export function loadPose(name) {
  if (!cache.has(name)) cache.set(name, parseAns(fs.readFileSync(path.join(TERM, `${name}.ans`), "utf8")));
  return cache.get(name);
}

/** Draws a pose with its top left at (x, y). Clear pixels show the ground already in the buffer. */
export function drawPose(cells, name, x, y) {
  const art = loadPose(name);
  for (let r = 0; r < art.h; r++) {
    const top = art.px[r * 2], bot = art.px[r * 2 + 1];
    for (let c = 0; c < art.w; c++) {
      const t = top[c] ?? -1, b = bot[c] ?? -1;
      if (t === -1 && b === -1) continue;
      const ground = cells.bgAt(x + c, y + r);
      if (t !== -1 && b !== -1) cells.put(x + c, y + r, 0x2580, t, b);
      else if (t !== -1) cells.put(x + c, y + r, 0x2580, t, ground);
      else cells.put(x + c, y + r, 0x2584, b, ground);
    }
  }
}

/**
 * The one true pose for what prep is doing now (plan §11). `phase` is the show's state:
 * running, needs-you, failed, done, nothing-to-do, idle-long, waiting.
 * Calm holds trotting-1 still while a command runs.
 */
export function poseFor(phase, { row = 0, calm = false } = {}) {
  switch (phase) {
    case "running": return calm ? "trotting-1" : Math.floor(row / 2) % 2 ? "trotting-2" : "trotting-1";
    case "needs-you": return "sniffing";
    case "failed": return "ears-flat";
    case "done": return "tail-going";
    case "nothing-to-do":
    case "idle-long": return "asleep";
    default: return "sitting";
  }
}
