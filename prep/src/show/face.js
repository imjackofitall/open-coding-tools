// The display face: a 5x5 pixel font drawn in half-blocks, for JKC, PREP, screen titles and the kitchen's name.
// Never for output. Scale 1 is 3 rows tall, scale 2 is 5 rows (each pixel two half-rows, chrome per half-row).
import { mix } from "./palette.js";

const G = {
  A: [".###.", "#...#", "#####", "#...#", "#...#"], B: ["####.", "#...#", "####.", "#...#", "####."],
  C: [".####", "#....", "#....", "#....", ".####"], D: ["####.", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "####.", "#....", "#####"], F: ["#####", "#....", "####.", "#....", "#...."],
  G: [".####", "#....", "#..##", "#...#", ".###."], H: ["#...#", "#...#", "#####", "#...#", "#...#"],
  I: ["###", ".#.", ".#.", ".#.", "###"], J: ["..###", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "###..", "#..#.", "#...#"], L: ["#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"], N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", ".###."], P: ["####.", "#...#", "####.", "#....", "#...."],
  Q: [".###.", "#...#", "#.#.#", "#..#.", ".##.#"], R: ["####.", "#...#", "####.", "#..#.", "#...#"],
  S: [".####", "#....", ".###.", "....#", "####."], T: ["#####", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", ".###."], V: ["#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"], X: ["#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
  Y: ["#...#", ".#.#.", "..#..", "..#..", "..#.."], Z: ["#####", "...#.", "..#..", ".#...", "#####"],
  0: [".###.", "#..##", "#.#.#", "##..#", ".###."], 1: [".#.", "##.", ".#.", ".#.", "###"],
  2: ["####.", "....#", ".###.", "#....", "#####"], 3: ["####.", "....#", ".###.", "....#", "####."],
  4: ["#..#.", "#..#.", "#####", "...#.", "...#."], 5: ["#####", "#....", "####.", "....#", "####."],
  6: [".###.", "#....", "####.", "#...#", ".###."], 7: ["#####", "...#.", "..#..", ".#...", ".#..."],
  8: [".###.", "#...#", ".###.", "#...#", ".###."], 9: [".###.", "#...#", ".####", "....#", ".###."],
  " ": ["..", "..", "..", "..", ".."], "-": ["...", "...", "###", "...", "..."], ".": [".", ".", ".", ".", "#"],
  "·": [".", ".", "#", ".", "."], "!": ["#", "#", "#", ".", "#"], "?": ["###.", "...#", ".##.", "....", ".#.."],
  "/": ["....#", "...#.", "..#..", ".#...", "#...."], ":": [".", "#", ".", "#", "."], "'": ["#", "#", ".", ".", "."],
};

const glyph = (ch) => G[ch] ?? G[ch.toUpperCase()] ?? G["?"];

/** Width in columns of a word in the face (one pixel between letters). */
export function faceWidth(word, wide = 1) {
  let w = 0;
  for (const ch of word) w += glyph(ch)[0].length + 1;
  return Math.max(0, w - 1) * wide;
}

/** The face's pixels for a word: rows of booleans, 5 tall. */
export function facePixels(word) {
  const rows = [[], [], [], [], []];
  let first = true;
  for (const ch of word) {
    if (!first) for (const r of rows) r.push(false);
    first = false;
    const g = glyph(ch);
    for (let y = 0; y < 5; y++) for (const c of g[y]) rows[y].push(c === "#");
  }
  return rows;
}

/** Chrome: a vertical metal gradient per pixel row, sky over a dark horizon over warm sand, from the tokens. */
export function chrome(P, rows) {
  const night = P.paperName !== "day";
  const stops = night
    ? [[0, P.ink], [0.4, P.sky], [0.5, P.paperShade], [0.55, P.apricot], [1, P.inkQuiet]]
    : [[0, P.ink], [0.45, mix(P.ink, P.sky, 0.55)], [0.5, P.inkQuiet], [0.55, mix(P.apricot, P.ink, 0.45)], [1, P.inkSoft]];
  const out = [];
  for (let r = 0; r < rows; r++) {
    const t = rows === 1 ? 0 : r / (rows - 1);
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, c0] = stops[k], [t1, c1] = stops[k + 1];
    out.push(mix(c0, c1, (t - t0) / (t1 - t0 || 1)));
  }
  return out;
}

/**
 * Draws a word in the face at (x, y). scale 1 or 2; wide 2 draws each pixel two columns wide, so pixels come out
 * square. `colours[halfRow]` colours a pixel row (chrome by default); `reveal(px, py)` false hides a pixel (for
 * draw-ons); `shift(row)` moves a cell row sideways (the wave). Returns the width drawn.
 */
export function drawFace(cells, word, x, y, { scale = 2, wide = 1, colours, reveal, shift, foot = 0 } = {}) {
  const px = facePixels(word);
  const h = 5 * scale;
  const ramp = colours ?? [];
  const at = (cx, py) => {
    const sy = Math.floor(py / scale);
    if (sy < 0 || sy >= 5 || !px[sy][cx]) return -1;
    if (reveal && !reveal(cx, sy)) return -1;
    return ramp[py] ?? ramp[ramp.length - 1];
  };
  const w = px[0].length * wide;
  const rows = Math.ceil(h / 2);
  for (let row = 0; row < rows; row++) {
    const dx = shift ? shift(row) : 0;
    for (let ox = 0; ox < w; ox++) {
      const cx = Math.floor(ox / wide);
      const t = at(cx, row * 2), b = at(cx, row * 2 + 1);
      if (t === -1 && b === -1) continue;
      const X = x + ox + dx, ground = cells.bgAt(X, y + row);
      // The halftone at the foot: the last cell row in dots instead of a solid.
      if (foot && row === rows - 1 && t !== -1) cells.put(X, y + row, (ox + row) % 2 ? 0x259a : 0x259e, foot, ground);
      else if (t !== -1 && b !== -1) cells.put(X, y + row, 0x2580, t, b);
      else if (t !== -1) cells.put(X, y + row, 0x2580, t, ground);
      else cells.put(X, y + row, 0x2584, b, ground);
    }
  }
  return w;
}

/** Rows the face takes at a scale. */
export const faceRows = (scale) => Math.ceil((5 * scale) / 2);
