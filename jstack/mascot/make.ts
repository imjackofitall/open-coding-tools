#!/usr/bin/env -S bun --no-install --no-env-file
// Chipolata's pixel art: writes term/*.ans (truecolor half-blocks) and svg/favicon-16.svg, svg/favicon-32.svg.
// Run from anywhere: bun --no-install --no-env-file jstack/mascot/make.ts. Bun 1.4.5, no build, no dependencies.
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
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

function walking(phase: number) {
  // The far pair is painted first. Hind and fore paws reach, plant and lift on staggered beats.
  const stride = [-2, 0, 2, 0] as const;
  const legs = Array.from({ length: 3 }, () => Array<string>(W).fill("."));
  for (const [hip, offset, far] of [[6, 2, true], [20, 3, true], [4, 0, false], [18, 1, false]] as const) {
    const beat = (phase + offset) % stride.length;
    const left = Math.floor(beat);
    const step = stride[left]! + (stride[(left + 1) % stride.length]! - stride[left]!) * (beat - left);
    const lift = beat >= 2.5 && beat < 3.5;
    legs[0]!.fill(far ? "q" : "k", hip, hip + 3);
    if (!lift) legs[1]!.fill(far ? "q" : "k", hip + Math.trunc(step / 2), hip + Math.trunc(step / 2) + 3);
    legs[lift ? 1 : 2]!.fill(far ? "q" : "t", hip + step, hip + step + 3);
  }
  const upper = POSES[phase < 2 ? "trotting-1" : "trotting-2"]!.slice(0, 13);
  return [...upper, ...legs.map(row => row.join(""))];
}

const badgeWidth = 12;
const startled = POSES["ears-flat"]!;
const blink = POSES.sniffing!.map(row => row.replace("kkwkk", "qqqqk"));
const poses = [POSES.sitting!, ...Array.from({ length: 8 }, (_, phase) => walking(phase / 2)), POSES.asleep!, startled, blink];
const inward = poses.map(pose => keyline(pose).map(row => [...row].reverse().join("")));
// Append raster-only frames, keeping the atlas unchanged. In the top six rows
// of this pose, the quiet pixels are the two Zs; the dog and basket stay still.
const snore = [0, 1, 2].map(mask => POSES.asleep!.map((row, y) => y > 5 ? row
  : row.replace(/q/g, (ink, x: number) => (mask & (x < 25 ? 1 : 2)) ? ink : ".")));

// Ghostty rasterises this font's colour outlines as monochrome. Use the same pixels as a sprite.
const scale = 8, rasterWidth = (W + 2) * scale, rasterHeight = (H + 2) * scale;
const rgba = new Map(Object.entries(COLOURS).map(([ink, hex]) => [ink, parseInt(hex.slice(1) + "ff", 16)]));
const raster = Buffer.alloc(rasterWidth * rasterHeight * 4);
const packets = [...inward, ...snore.map(pose => keyline(pose).map(row => [...row].reverse().join("")))].map(pose => {
  for (let y = 0; y < rasterHeight; y++)
    for (let x = 0; x < rasterWidth; x++)
      raster.writeUInt32BE(rgba.get(pose[Math.floor(y / scale)]![Math.floor(x / scale)]!) ?? 0, 4 * (y * rasterWidth + x));
  const packet = deflateSync(raster).toString("base64");
  assert.ok(packet.length <= 4096, "The sprite must fit in one terminal graphics packet");
  return packet;
});
fs.writeFileSync(`${HERE}term/status-pixels.kitty`, `${packets.join("\n")}\n`);
if (process.argv[2]) {
  const { font, rows } = statusFont(await import(process.argv[2]), inward, COLOURS, badgeWidth);
  fs.writeFileSync(`${HERE}term/ChipolataPixels.otf`, font);
  fs.writeFileSync(`${HERE}term/status-pixels.ans`, rows);
}
