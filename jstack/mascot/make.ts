#!/usr/bin/env -S bun --no-install --no-env-file
// Chipolata's pixel art: writes term/*.ans (truecolor half-blocks) and svg/favicon-16.svg, svg/favicon-32.svg.
// Run from anywhere: bun --no-install --no-env-file jstack/mascot/make.ts. Bun 1.4.5, no build, no dependencies.
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { statusFont } from "./status-font.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const W = 30; // a pose's pixel map; the keyline adds one pixel round it, so 32 columns by 9 lines
const H = 16;

// The palette: Sketchbook's tokens. "o" is the keyline, added round the dog so it reads on a dark terminal.
const COLOURS: Record<string, string> = {
  k: "#26313D", // coat: ink
  t: "#FBD1A2", // tan points: apricot
  w: "#FBF9F1", // eye: paper
  q: "#76818D", // ear edge, haunch, wag and snores: ink-quiet
  p: "#F6B8C7", // tongue: rose
  s: "#E8D9BC", // basket: sand
  b: "#A6D3EF", // blanket: sky
  y: "#F0E49B", // favicon tile: lemon
  o: "#A6B0BA", // keyline: ink-faint, a thin light edge on a dark terminal
};

// The head, facing right: tan brow over the eye, a long snout with a tan muzzle, and an ink-quiet ear
// hanging behind the cheek. Rows 0 to 5; the neck and ear tip carry on in each pose.
const HEAD = [
  "......................kkk.....",
  ".....................kkkkk....",
  "....................qqkktkk...",
  "...................qqqkkwkkkkk",
  "...................qqqkkkktttk",
  "...................qqqkkkttt..",
];
const NECK = "...................qqkkkk.....";

// A long body on short legs, tan chest at the front. Rows 7 to 12.
const BODY = [
  "..kkkkkkkkkkkkkkkkkkkkkk......",
  "...kkkkkkkkkkkkkkkkkkkkt......",
  "...kkkkkkkkkkkkkkkkkkktt......",
  "...kkkkkkkkkkkkkkkkkkkkt......",
  "...kkkkkkkkkkkkkkkkkkkk.......",
  "....kkkkkkkkkkkkkkkkkk........",
];

const LEGS = [
  "....kkk...........kkk.........",
  "....kkk...........kkk.........",
  "....tttt..........tttt........",
];

/** Paints the tail: (row, first column, last column) runs of coat on the left of a pose. */
function tail(rows: string[], ...spots: [number, number, number][]): string[] {
  const out = [...rows];
  for (const [y, a, b] of spots) out[y] = out[y].slice(0, a) + "k".repeat(b - a + 1) + out[y].slice(b + 1);
  return out;
}

const STAND = tail([...HEAD, NECK, ...BODY, ...LEGS], [4, 0, 0], [5, 0, 1], [6, 1, 2]);

const POSES: Record<string, string[]> = {
  // Rump down at the back, the back sloping up to the shoulders, front legs straight under the chest.
  sitting: [
    ...HEAD,
    ".................kkqqkkkk.....",
    "..............kkkkkkkkkt......",
    "...........kkkkkkkkkkkkt......",
    ".........kkkkkkkkkkkkkkt......",
    ".......kkkkkkkkkkkkkkkk.......",
    "......kkkqqkkkkkkkkkkk........",
    ".....kkkkkkqkk.....kkk........",
    "....kkkkkkkkqk.....kkk........",
    "k...kkkkkkkkqk.....kkk........",
    "kkkkkkkkkkkttttt...tttt.......",
  ],
  "trotting-1": [
    ...STAND.slice(0, 13),
    "....kkk...........kkk.........",
    "...kkk.............kkk........",
    "..tttt.............tttt.......",
  ],
  "trotting-2": [
    ...tail([...HEAD, ...STAND.slice(6, 7), ...BODY], [5, 0, 0], [6, 1, 2]),
    ".....kkk........kkk...........",
    "......kkk......kkk............",
    "......tttt.....tttt...........",
  ],
  sniffing: tail(
    [
      "...........................kk.",
      "..........................kkk.",
      ".....................kkkkkkkt.",
      "....................kkktkkktt.",
      "...................qkkkwkktt..",
      "..................qqqkkkt.....",
      "..................qqqkkk......",
      "..kkkkkkkkkkkkkkkkqqkkkk......",
      ...BODY.slice(1),
      ...LEGS,
    ],
    [4, 0, 0],
    [5, 0, 1],
    [6, 1, 2],
  ),
  "tail-going": [
    "q...q.................kkk.....",
    "q...q................kkkkk....",
    "q.k.q...............qqkktkk...",
    "..kk...............qqqkkwkkkkk",
    "..kk...............qqqkkkktttk",
    "..kk...............qqqkkkttp..",
    "..kk...............qqkkkk.p...",
    ...BODY,
    ...LEGS,
  ],
  "ears-flat": [
    "..............................",
    "..............................",
    "......................kkk.....",
    "..................qqqqkkkk....",
    "....................qqkktkk...",
    ".....................kkkwkkkkk",
    "....................kkkkkktttk",
    "..kkkkkkkkkkkkkkkkkkkkkkkttt..",
    "..kkkkkkkkkkkkkkkkkkkkkt......",
    ".k.kkkkkkkkkkkkkkkkkkktt......",
    ".k.kkkkkkkkkkkkkkkkkkkkt......",
    "k..kkkkkkkkkkkkkkkkkkkk.......",
    "....kkkkkkkkkkkkkkkkkk........",
    ...LEGS,
  ],
  asleep: [
    ".........................qqqq.",
    "...........................q..",
    "..........................q...",
    ".....................qqq.qqqq.",
    "......................q.......",
    ".......kkkkkkk.......qqq......",
    ".....kkkkkkkkkkk..............",
    "....kkkkkkkkkkkkkk...kkkk.....",
    "...bkkkkkkkkkkkkkkk.kkkktkk...",
    "..bbkkkkkkkkkkkkkkkqqkkqqkkkk.",
    "ssssssssssssssssssqqqkkkttttk.",
    ".sssssssssssssssssqqqsssssss..",
    "..ssssssssssssssssqqssssss....",
    "...ssssssssssssssssssssss.....",
    ".....sssssssssssssssssss......",
    ".......sssssssssssssss........",
  ],
};

const FAVICON_16 = [
  "................",
  "................",
  "................",
  "................",
  "..........kkk...",
  ".k.......kkwkkk.",
  "..k......kkkttt.",
  "...kkkkkkkkk....",
  "..kkkkkkkkkkt...",
  "..kkkkkkkkkkk...",
  "...kkkkkkkkk....",
  "...k.......k....",
  "...tt......tt...",
  "................",
  "................",
  "................",
];

/** Pads the map by one pixel and paints the keyline round every dog and basket pixel (not the marks). */
function keyline(rows: string[]): string[] {
  const w = rows[0].length + 2;
  const grid = [[...".".repeat(w)], ...rows.map((r) => [".", ...r, "."]), [...".".repeat(w)]];
  const solid = (y: number, x: number) => y >= 0 && y < grid.length && x >= 0 && x < w && !".qo".includes(grid[y][x]);
  for (let y = 0; y < grid.length; y++)
    for (let x = 0; x < w; x++)
      if (grid[y][x] === "." && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dy, dx]) => solid(y + dy, x + dx))) grid[y][x] = "o";
  return grid.map((r) => r.join(""));
}

const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(COLOURS[c].slice(i, i + 2), 16)).join(";");

/** Two pixel rows per text line: the top pixel is the foreground of an upper half block, the bottom one its background. */
function halfblocks(pixels: string[]): string {
  const rows = pixels.length % 2 ? [...pixels, ".".repeat(pixels[0].length)] : pixels;
  const out: string[] = [];
  for (let y = 0; y < rows.length; y += 2) {
    let line = "";
    [...rows[y]].forEach((a, x) => {
      const b = rows[y + 1][x];
      if (a === "." && b === ".") line += "\x1b[0m ";
      else if (b === ".") line += `\x1b[0;38;2;${rgb(a)}m▀`;
      else if (a === ".") line += `\x1b[0;38;2;${rgb(b)}m▄`;
      else line += `\x1b[38;2;${rgb(a)};48;2;${rgb(b)}m▀`;
    });
    out.push(`${line.trimEnd()}\x1b[0m`);
  }
  return `${out.join("\n")}\n`;
}

/** A favicon: a lemon tile, then one path per colour of horizontal runs. */
function pixelSvg(rows: string[], size: number, title: string): string {
  const runs = new Map<string, string[]>();
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      const c = row[x];
      let n = 1;
      while (x + n < row.length && row[x + n] === c) n++;
      if (c !== ".") runs.set(c, [...(runs.get(c) ?? []), `M${x},${y}h${n}v1h-${n}z`]);
      x += n;
    }
  });
  const paths = [...runs].map(([c, d]) => `<path fill="${COLOURS[c]}" d="${d.join("")}"/>`).join("");
  const r = Math.floor(size / 8);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
    `<title>${title}</title>` +
    `<rect width="${size}" height="${size}" rx="${r}" fill="${COLOURS.y}" shape-rendering="auto"/>${paths}</svg>\n`
  );
}

for (const [name, rows] of Object.entries(POSES)) {
  assert.ok(rows.every((r) => r.length === W) && rows.length === H, name);
  fs.writeFileSync(`${HERE}term/${name}.ans`, halfblocks(keyline(rows)));
}
assert.ok(FAVICON_16.every((r) => r.length === 16) && FAVICON_16.length === 16);
fs.writeFileSync(`${HERE}svg/favicon-16.svg`, pixelSvg(FAVICON_16, 16, "Chipolata"));
// 32 px: the standing dog, one pixel each, centred on the tile.
const pad = Array<string>(8).fill(".".repeat(32));
fs.writeFileSync(`${HERE}svg/favicon-32.svg`, pixelSvg([...pad, ...STAND.map((r) => `.${r}.`), ...pad], 32, "Chipolata"));

// Fit the original pixels to glyphs that Nodeterm already draws. Bits are a 2×8 grid, row-major.
const tiles = [
  [" ", 0], ["▔", 0x0003], ["─", 0x0300], ["━", 0x03c0], ["▌", 0x5555], ["▐", 0xaaaa],
  ["▘", 0x0055], ["▝", 0x00aa], ["▖", 0x5500], ["▗", 0xaa00],
  ["▚", 0xaa55], ["▞", 0x55aa], ["▛", 0x55ff], ["▜", 0xaaff], ["▙", 0xff55], ["▟", 0xffaa],
  ...Array.from("▁▂▃▄▅▆▇█", (glyph, i) => [glyph, (0xffff << (14 - 2 * i)) & 0xffff] as const),
] as const;

// Sample each glyph at 4×16, twice the old fit in both directions.
const glyphs: Array<readonly [string, boolean[]]> = tiles.map(([glyph, mask]) => [glyph,
  Array.from({ length: 64 }, (_, i) => Boolean(mask & (1 << (2 * (i >> 3) + ((i & 3) >> 1))))),
]);
for (const [glyph, halfHeight] of [["·", 1], ["▪", 3]] as const) {
  glyphs.push([glyph, Array.from({ length: 64 }, (_, i) =>
    ((i & 3) === 1 || (i & 3) === 2) && Math.abs((i >> 2) - 7.5) < halfHeight)]);
}

function walking(phase: number) {
  // The far pair is painted first. Hind and fore paws reach, plant and lift on staggered beats.
  const stride = [-2, 0, 2, 0] as const;
  const legs = Array.from({ length: 3 }, () => Array<string>(W).fill("."));
  for (const [hip, offset, far] of [[6, 2, true], [20, 3, true], [4, 0, false], [18, 1, false]] as const) {
    const beat = (phase + offset) % stride.length;
    const step = stride[beat]!;
    const lift = beat === 3;
    legs[0]!.fill(far ? "q" : "k", hip, hip + 3);
    if (!lift) legs[1]!.fill(far ? "q" : "k", hip + Math.trunc(step / 2), hip + Math.trunc(step / 2) + 3);
    legs[lift ? 1 : 2]!.fill(far ? "q" : "t", hip + step, hip + step + 3);
  }
  const upper = POSES[phase < 2 ? "trotting-1" : "trotting-2"]!.slice(0, 13);
  return [...upper, ...legs.map(row => row.join(""))];
}

const palette = [".", ...Object.keys(COLOURS)];
const colourId = new Map(palette.map((colour, id) => [colour, id]));
const loss = palette.map(want => palette.map(drawn =>
  want === drawn ? 0 : want === "." || drawn === "." ? 10 : "wto".includes(want) ? 6 : 1));

function statusCell(pixels: readonly number[]) {
  const colours = new Set(pixels);
  const counts = new Uint8Array(palette.length * 2);
  let best = Infinity, shape = " ", ink = 0, fill = 0;
  for (const [glyph, pixelsOn] of glyphs) {
    counts.fill(0);
    for (let i = 0; i < pixels.length; i++) {
      const j = 2 * pixels[i]! + Number(pixelsOn[i]);
      counts[j] = counts[j]! + 1;
    }
    let fg = 0, bg = 0, fgLoss = Infinity, bgLoss = Infinity;
    // Once a glyph partitions the cell, ink and fill are independent fits.
    for (const id of colours) {
      let on = 0, off = 0;
      for (const target of colours) {
        const error = loss[target]![id]!;
        on += error * counts[2 * target + 1]!;
        off += error * counts[2 * target]!;
      }
      if (on < fgLoss) { fgLoss = on; fg = id; }
      if (off < bgLoss) { bgLoss = off; bg = id; }
    }
    if (fgLoss + bgLoss >= best) continue;
    best = fgLoss + bgLoss;
    shape = glyph;
    ink = fg;
    fill = bg;
  }
  return { shape, ink, fill };
}

const inks = palette.map((colour, id) => id === 0 ? "\x1b[39m" : `\x1b[38;2;${rgb(colour)}m`);
const fills = palette.map((colour, id) => id === 0 ? "\x1b[49m" : `\x1b[48;2;${rgb(colour)}m`);
const badgeWidth = 12;
const columns = Array.from({ length: 4 * badgeWidth }, (_, x) => Math.floor((x + 0.5) * (W + 2) / (4 * badgeWidth)));
const lines = Array.from({ length: 32 }, (_, y) => Math.floor((y + 0.5) * (H + 2) / 32));

function statusRow(matrix: readonly number[][]) {
  let line = "", ink = -1, fill = -1;
  for (let col = 0; col < columns.length; col += 4) {
    const cell = statusCell(matrix.flatMap(row => row.slice(col, col + 4)));
    if (cell.ink !== ink) line += inks[ink = cell.ink];
    if (cell.fill !== fill) line += fills[fill = cell.fill];
    line += cell.shape;
  }
  return line + "\x1b[0m";
}

const startled = POSES["ears-flat"]!;
const blink = POSES.sniffing!.map(row => row.replace("kkwkk", "qqqqk"));
const poses = [POSES.sitting!, ...Array.from({ length: 4 }, (_, phase) => walking(phase)), POSES.asleep!, startled, blink]
  .map(pose => keyline(pose).map(row => [...row].reverse().join("")));
const footer = poses.map(pixels => {
  const matrix = lines.map(y => columns.map(x => colourId.get(pixels[y]![x]!)!));
  return `${statusRow(matrix.slice(0, 16))}\n${statusRow(matrix.slice(16))}`;
});
fs.writeFileSync(`${HERE}term/status.ans`, `${footer.join("\n")}\n`);
if (process.argv[2]) {
  const { font, rows } = statusFont(await import(process.argv[2]), poses, COLOURS, badgeWidth);
  fs.writeFileSync(`${HERE}term/ChipolataPixels.otf`, font);
  fs.writeFileSync(`${HERE}term/status-pixels.ans`, rows);
}
