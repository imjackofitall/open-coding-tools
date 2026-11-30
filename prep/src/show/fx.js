// Effects: functions over the cell buffer. Every one paints with cells.fx (never on a held cell), except boxes,
// which are drawn before any text and so hold nothing. Seeded, so the same frame number draws the same frame.
import { mix } from "./palette.js";

/** A small seeded hash: the same inputs give the same number in [0, 1). */
export function rnd(a, b = 0, c = 0) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The dot grid: a faint `·` every 4 columns and 2 rows. */
export function grid(cells, P, x0 = 0, y0 = 0, w = cells.w, h = cells.h) {
  for (let y = y0; y < y0 + h; y++) {
    if (y % 2) continue;
    for (let x = x0; x < x0 + w; x++) if (x % 4 === 2) cells.fx(x, y, 0xb7, P.gridDot, undefined);
  }
}

const CORNERS = { tl: "┌╭┏", tr: "┐╮┓", bl: "└╰┗", br: "┘╯┛" };

/**
 * A drawn box. `seed` picks the look; boil by changing it among 3 to 5 fixed seeds. Corners pick from look-alikes,
 * lines are mostly `─` with a rare `╌`. dashed: a failed panel. double: the install notes and the owner key.
 * shadow: the second pen pass one cell down and right in paper-deep.
 */
export function box(cells, x, y, w, h, colour, { seed = 0, dashed = false, double = false, shadow = false, ground, P } = {}) {
  if (w < 2 || h < 2) return;
  if (shadow && P) {
    for (let i = x + 1; i <= x + w; i++) cells.put(i, y + h, 32, P.paperDeep, P.paperDeep);
    for (let j = y + 1; j < y + h; j++) cells.put(x + w, j, 32, P.paperDeep, P.paperDeep);
  }
  if (ground !== undefined) cells.rect(x + 1, y + 1, w - 2, h - 2, ground);
  const corner = (k, i) => {
    if (double) return { tl: "╔", tr: "╗", bl: "╚", br: "╝" }[k];
    const set = CORNERS[k];
    return set[Math.floor(rnd(seed, i, 7) * 10) < 6 ? 1 : Math.floor(rnd(seed, i, 8) * 3)];
  };
  const hz = (i) => (double ? "═" : dashed ? (i % 2 ? "╌" : " ") : rnd(seed, i, 1) < 0.06 ? "╌" : "─");
  const vt = (i) => (double ? "║" : dashed ? (i % 2 ? "╎" : " ") : rnd(seed, i, 2) < 0.05 ? "╎" : "│");
  const bg = (cx, cy) => (ground !== undefined && cx > x && cx < x + w - 1 && cy > y && cy < y + h - 1 ? ground : undefined);
  for (let i = 1; i < w - 1; i++) {
    cells.put(x + i, y, hz(i).codePointAt(0), colour, bg(x + i, y));
    cells.put(x + i, y + h - 1, hz(i + 97).codePointAt(0), colour, bg(x + i, y + h - 1));
  }
  for (let j = 1; j < h - 1; j++) {
    cells.put(x, y + j, vt(j).codePointAt(0), colour, undefined);
    cells.put(x + w - 1, y + j, vt(j + 53).codePointAt(0), colour, undefined);
  }
  cells.put(x, y, corner("tl", 1).codePointAt(0), colour);
  cells.put(x + w - 1, y, corner("tr", 2).codePointAt(0), colour);
  cells.put(x, y + h - 1, corner("bl", 3).codePointAt(0), colour);
  cells.put(x + w - 1, y + h - 1, corner("br", 4).codePointAt(0), colour);
}

/** Which of a panel's fixed seeds is up: Live boils about 4 times a second (every 3rd frame at 12 fps), Calm every
 *  5 s, a failed panel every Live frame. */
export function boilSeed(id, { ms, calm = false, failed = false }) {
  const seeds = 3 + Math.floor(rnd(id, 99) * 3);
  const tick = calm ? Math.floor(ms / 5000) : failed ? Math.floor(ms / 83) : Math.floor(ms / 250);
  return id * 31 + (tick % seeds);
}

// Braille: each cell is 2 dots wide and 4 tall.
const DOT = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];

/** Plots dots (in braille space: x*2, y*4) as braille cells in one colour. */
export function brailleDots(cells, dots, colour) {
  const acc = new Map();
  for (const [dx, dy] of dots) {
    const cx = Math.floor(dx / 2), cy = Math.floor(dy / 4);
    if (!cells.inside(cx, cy)) continue;
    const k = cy * cells.w + cx;
    acc.set(k, (acc.get(k) ?? 0) | DOT[((dy % 4) + 4) % 4][((dx % 2) + 2) % 2]);
  }
  for (const [k, bits] of acc) cells.fx(k % cells.w, Math.floor(k / cells.w), 0x2800 + bits, colour, undefined);
}

/** A rough line in braille space, rough.js style: jittered ends, a bowed middle, drawn twice. `upTo` 0..1 draws it on. */
export function roughLine(x0, y0, x1, y1, seed, upTo = 1) {
  const dots = [];
  for (let pass = 0; pass < 2; pass++) {
    const j = (k) => (rnd(seed, pass, k) - 0.5) * 1.6;
    const ax = x0 + j(1), ay = y0 + j(2), bx = x1 + j(3), by = y1 + j(4);
    const len = Math.hypot(bx - ax, by - ay);
    const bow = (rnd(seed, pass, 5) - 0.5) * Math.min(3, len / 8);
    const mx = (ax + bx) / 2 - ((by - ay) / (len || 1)) * bow, my = (ay + by) / 2 + ((bx - ax) / (len || 1)) * bow;
    const steps = Math.max(2, Math.ceil(len * 1.2));
    for (let i = 0; i <= steps * upTo; i++) {
      const t = i / steps, u = 1 - t;
      dots.push([Math.round(u * u * ax + 2 * u * t * mx + t * t * bx), Math.round(u * u * ay + 2 * u * t * my + t * t * by)]);
    }
  }
  return dots;
}

/** A braille arrow from (x0, y0) to (x1, y1), in cells, with a head at the end. */
export function arrow(cells, x0, y0, x1, y1, colour, seed, upTo = 1) {
  const bx0 = x0 * 2 + 1, by0 = y0 * 4 + 2, bx1 = x1 * 2 + 1, by1 = y1 * 4 + 2;
  const dots = roughLine(bx0, by0, bx1, by1, seed, upTo);
  if (upTo >= 1) {
    const a = Math.atan2(by1 - by0, bx1 - bx0);
    for (const s of [-1, 1]) dots.push(...roughLine(bx1, by1, bx1 - Math.cos(a + s * 0.6) * 4, by1 - Math.sin(a + s * 0.6) * 4, seed + s));
  }
  brailleDots(cells, dots, colour);
}

/** Pipe shading for one ticket's colour on the rail: [top, bottom] pixels, lighter over darker. */
export function pipe(colour, P) {
  const lit = P.paperName === "day" ? mix(colour, 0xffffff, 0.35) : mix(colour, 0xffffff, 0.3);
  const shade = mix(colour, P.paperDeep, 0.35);
  return [lit, shade];
}

const STATE_COLOUR = { todo: "inkFaint", running: "sky", done: "mint", failed: "rose", stopped: "rose", skip: "inkFaint", update: "apricot" };
export const STATE_GLYPH = { todo: "·", running: "▸", done: "✓", failed: "✗", stopped: "✗", skip: "-", update: "↻" };

/**
 * The ticket rail: one half-block ticket per step, labelled, shaded like a pipe. Running bobs to the tune's row clock;
 * every other state holds still. Build's ticket splits into its three segments.
 */
export function ticketRail(cells, y, x0, w, steps, { P, tier, row = 0, calm = false }) {
  const count = steps.length;
  if (!count) return;
  steps.forEach((s, i) => {
    const bx = x0 + Math.floor((i * w) / count);
    const width = x0 + Math.floor(((i + 1) * w) / count) - bx;
    const colour = P[STATE_COLOUR[s.state] ?? "inkFaint"];
    // The step's short name, cut to fit. Narrow bars (80 columns) put the state glyph at the end instead of the
    // front, so it still fits: every state has a glyph.
    const name = s.name ?? s.title;
    const label = width >= 10 ? `${STATE_GLYPH[s.state] ?? "·"}${name.slice(0, width - 2)}` : name.slice(0, Math.max(1, width - 2));
    const lx = width >= 10 ? bx + Math.max(0, Math.floor((width - 1 - [...label].length) / 2)) : bx;
    for (let c = 0; c < width; c++) {
      const x = bx + c;
      let lit = colour;
      if (s.name === "build" && s.state === "running") lit = c < Math.ceil(((s.segments || 0) * width) / 3) ? P.sky : P.inkFaint;
      if (tier === "e") {
        const g = s.state === "done" ? "█" : s.state === "running" ? ((c + row) % 4 < 2 ? "▓" : "▒") : s.state === "failed" || s.state === "stopped" ? "▚" : s.state === "update" ? "▒" : s.state === "skip" ? (c % 2 ? "╌" : " ") : "░";
        cells.put(x, y, g.codePointAt(0), P.ink, P.paper);
        continue;
      }
      const [top, bottom] = pipe(lit, P);
      if (s.state === "skip") { cells.put(x, y, (c % 2 ? "╌" : " ").codePointAt(0), P.inkFaint, P.paper); continue; }
      // Running bobs on the tune's row clock: the lit half moves between the top and the bottom of the cell.
      const down = s.state === "running" && !calm && Math.sin((c + row) * 0.9) <= 0;
      cells.put(x, y, down ? 0x2584 : 0x2580, top, bottom);
      if (c === width - 1 && width > 1) cells.put(x, y, 32, P.paper, P.paper); // the gap between bars
    }
    // The label: dark ink on the pastel; on the to-do grey, the paper's ink.
    const onBar = s.state === "todo" || s.state === "skip" ? P.ink : P.onPastel;
    const ground = s.state === "skip" ? P.paper : mix(...pipe(colour, P), 0.5);
    if (tier === "e") cells.text(lx, y, label, P.ink, P.paper, s.state === "done" || s.state === "running" ? 16 : 0);
    else cells.text(lx, y, label, onBar, ground, s.state === "running" ? 1 : 0);
    if (width < 10) cells.put(bx + width - 2, y, (STATE_GLYPH[s.state] ?? "·").codePointAt(0), onBar, ground);
  });
}

/**
 * The ticker's wave: each letter lifted to the upper or lower row by its own sine. rows 1 makes it a flat ticker.
 * `colourAt(i)` colours letter i of the text.
 */
export function waveText(cells, y, x0, w, text, offset, phase, { rows = 2, colourAt, bg, held = false }) {
  const chars = [...text];
  for (let c = 0; c < w; c++) {
    const i = offset + c;
    const ch = chars[i] ?? " ";
    const yy = rows === 2 ? (Math.sin(phase + c * 0.12) > 0 ? y : y + 1) : y;
    if (ch === " ") continue;
    cells.put(x0 + c, yy, ch.codePointAt(0), colourAt(i), bg, 1, { fx: !held });
  }
}

/** Static: random shade glyphs in a colour near paper. */
export function staticNoise(cells, x0, y0, w, h, colour, frame) {
  const g = [0x2596, 0x2597, 0x2598, 0x259d, 0x259a, 0x259e, 0x2591];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    if (rnd(x, y, frame) < 0.5) cells.fx(x, y, g[Math.floor(rnd(y, x, frame + 1) * g.length)], colour, undefined);
  }
}

/** The owner key's field: shade glyphs that never encode anything. */
export function shimmer(cells, x, y, n, colour, frame) {
  const g = "▓▒░";
  for (let i = 0; i < n; i++) {
    const ch = (i + 1) % 5 === 0 ? "-" : g[Math.floor(rnd(i, frame, 3) * 3)];
    cells.fx(x + i, y, ch.codePointAt(0), colour, undefined);
  }
}

/** The 86 burst: braille scribble and crossings-out drifting over a panel's border, never its text. t is 0 to 1. */
export function eightySix(cells, x, y, w, h, t, P, seed) {
  if (t >= 1) return;
  const glyphs = "✗╳×";
  const fade = mix(P.neon.red, P.ink, t);
  const n = 2 * (w + h);
  for (let k = 0; k < n; k++) {
    if (rnd(seed, k, Math.floor(t * 12)) > 0.35) continue;
    const p = (k + Math.floor(t * 20)) % n;
    let cx, cy;
    if (p < w) { cx = x + p; cy = y; } else if (p < w + h) { cx = x + w - 1; cy = y + p - w; }
    else if (p < 2 * w + h) { cx = x + 2 * w + h - p - 1; cy = y + h - 1; } else { cx = x; cy = y + n - p - 1; }
    const drift = Math.round(t * 2 * (rnd(seed, k, 9) - 0.5) * 2);
    const ch = rnd(seed, k, 4) < 0.5 ? glyphs[k % glyphs.length].codePointAt(0) : 0x2800 + Math.floor(rnd(seed, k, 5) * 255) + 1;
    cells.fx(cx + drift, cy, ch, rnd(seed, k, 6) < 0.5 ? fade : mix(P.neon.purple, P.ink, t), undefined);
  }
}

/**
 * The diagonal wipe: behind the front, `cells` (the first screen, already painted); ahead of it, `old` (the intro's
 * last frame); on the front, a `▓▒░` band. p is 0 to 1.
 */
export function wipe(cells, old, p, P) {
  const front = p * (cells.w + cells.h * 2 + 6);
  for (let y = 0; y < cells.h; y++) for (let x = 0; x < cells.w; x++) {
    const d = front - (x + y * 2);
    if (d >= 3) continue;
    const i = y * cells.w + x;
    if (d >= 0) cells.put(x, y, "▓▒░"[2 - Math.floor(d)].codePointAt(0), P.inkFaint, P.paper);
    else if (old) cells.put(x, y, old.cp[i], old.fg[i], old.bg[i], old.at[i]);
  }
}
