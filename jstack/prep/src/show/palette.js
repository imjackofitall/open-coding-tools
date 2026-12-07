// Sketchbook's colours (packages/design/css/sketchbook.css and sketchbook-docs.css), the tiers, and the
// snap from RGB to 256 and 16 colours. Colours are 0xRRGGBB numbers everywhere in the show.

export const DAY = {
  paper: 0xfbf9f1, paperShade: 0xf1eddf, paperDeep: 0xe6e1cf, gridDot: 0xe9edf2,
  ink: 0x26313d, inkSoft: 0x616d7a, inkQuiet: 0x76818d, inkFaint: 0xa6b0ba,
};
export const NIGHT = {
  paper: 0x1c2430, paperShade: 0x323e41, paperDeep: 0x0a0e14, gridDot: 0x273140,
  ink: 0xfbf9f1, inkSoft: 0xc4cfd3, inkQuiet: 0xa6b0ba, inkFaint: 0x5a6672,
};
// Pastels carry dark ink on them, in either mode. Sand is the docs' own pastel.
export const PASTEL = {
  rose: 0xf6b8c7, apricot: 0xfbd1a2, lemon: 0xf0e49b, mint: 0xb4e2c5, sky: 0xa6d3ef, lilac: 0xcbbee8, sand: 0xe8d9bc,
  onPastel: 0x26313d,
};
// Neon, in motion only. It fades back to ink within a second of stopping.
export const NEON = { blue: 0x3da5ff, green: 0x5cff8a, red: 0xff3b5c, purple: 0x9b5cff, cyan: 0x3df5ff, white: 0xffffff };

/** The whole palette for one paper: night or day. */
export function palette(paper = "night") {
  return { paperName: paper, ...(paper === "day" ? DAY : NIGHT), ...PASTEL, neon: NEON };
}

/** Mixes two colours; t is 0 (a) to 1 (b). */
export function mix(a, b, t) {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  const ch = (s) => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** WCAG relative luminance, 0 to 1. */
export function luminance(c) {
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((c >> 16) & 255) + 0.7152 * lin((c >> 8) & 255) + 0.0722 * lin(c & 255);
}

export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// The hand-picked 256 table (kitchen plan §9): lemon 229, apricot 223, mint 151, sky 153, day paper-shade 255,
// day grid-dot 254, night paper 235. The rest picked by eye so no two roles on one paper share an index.
export const TABLE_256 = new Map([
  // day
  [DAY.paper, 231], [DAY.paperShade, 255], [DAY.paperDeep, 253], [DAY.gridDot, 254],
  [DAY.ink, 236], [DAY.inkSoft, 242], [DAY.inkQuiet, 245], [DAY.inkFaint, 248],
  // night (ink is day paper's colour, ink-quiet is day ink-faint's: same RGB, same index)
  [NIGHT.paper, 235], [NIGHT.paperShade, 238], [NIGHT.paperDeep, 233], [NIGHT.gridDot, 237],
  [NIGHT.inkSoft, 252], [NIGHT.inkFaint, 241],
  // pastels
  [PASTEL.rose, 218], [PASTEL.apricot, 223], [PASTEL.lemon, 229], [PASTEL.mint, 151], [PASTEL.sky, 153],
  [PASTEL.lilac, 183], [PASTEL.sand, 187],
  // neon
  [NEON.blue, 75], [NEON.green, 84], [NEON.red, 203], [NEON.purple, 99], [NEON.cyan, 87], [NEON.white, 231],
  // Chipolata's eyes and nose
  [0x0a0e14, 233],
]);

const CUBE = [0, 95, 135, 175, 215, 255];
function nearestCube(v) {
  let best = 0;
  for (let i = 1; i < 6; i++) if (Math.abs(CUBE[i] - v) < Math.abs(CUBE[best] - v)) best = i;
  return best;
}
const dist = (a, b) => {
  const dr = ((a >> 16) & 255) - ((b >> 16) & 255), dg = ((a >> 8) & 255) - ((b >> 8) & 255), db = (a & 255) - (b & 255);
  return dr * dr * 2 + dg * dg * 4 + db * db * 3;
};
const rgb256 = (i) => {
  if (i >= 232) { const v = 8 + (i - 232) * 10; return (v << 16) | (v << 8) | v; }
  const k = i - 16;
  return (CUBE[Math.floor(k / 36)] << 16) | (CUBE[Math.floor(k / 6) % 6] << 8) | CUBE[k % 6];
};

const cache256 = new Map();
/** The 256-colour index for an RGB colour: the table first, else the nearer of the cube and the grey ramp. */
export function to256(c) {
  const hit = TABLE_256.get(c) ?? cache256.get(c);
  if (hit !== undefined) return hit;
  const cube = 16 + 36 * nearestCube((c >> 16) & 255) + 6 * nearestCube((c >> 8) & 255) + nearestCube(c & 255);
  const avg = (((c >> 16) & 255) + ((c >> 8) & 255) + (c & 255)) / 3;
  const grey = 232 + Math.max(0, Math.min(23, Math.round((avg - 8) / 10)));
  const best = dist(c, rgb256(cube)) <= dist(c, rgb256(grey)) ? cube : grey;
  cache256.set(c, best);
  return best;
}

// Tier D: 16 colours. The paper roles take the terminal's own background (-1) and ink its own foreground (-1),
// so a light or dark terminal both read. Pastels take the ANSI colour nearest their meaning.
const TABLE_16 = new Map([
  [DAY.paper, -1], [DAY.paperShade, -1], [DAY.paperDeep, -1], [DAY.gridDot, -1],
  [NIGHT.paper, -1], [NIGHT.paperShade, -1], [NIGHT.paperDeep, -1], [NIGHT.gridDot, -1],
  [DAY.ink, -1], [NIGHT.ink, -1], [DAY.inkSoft, -1], [NIGHT.inkSoft, -1],
  [DAY.inkQuiet, 8], [NIGHT.inkQuiet, 8], [DAY.inkFaint, 8], [NIGHT.inkFaint, 8],
  [PASTEL.rose, 1], [PASTEL.apricot, 3], [PASTEL.lemon, 11], [PASTEL.mint, 2], [PASTEL.sky, 6], [PASTEL.lilac, 5],
  [PASTEL.sand, 3], [NEON.blue, 12], [NEON.green, 10], [NEON.red, 9], [NEON.purple, 13], [NEON.cyan, 14],
  [NEON.white, 15],
]);
const ANSI16 = [0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5,
  0x7f7f7f, 0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff];

/** The 16-colour index (0 to 15), or -1 for the terminal's default. */
export function to16(c) {
  const hit = TABLE_16.get(c);
  if (hit !== undefined) return hit;
  let best = 0;
  for (let i = 1; i < 16; i++) if (dist(c, ANSI16[i]) < dist(c, ANSI16[best])) best = i;
  return best;
}

/** The tier, in R3's order and never by terminal name: a forced --tier, NO_COLOR, then colour depth. */
export function detectTier(env = process.env, forced) {
  if (forced && /^[bcde]$/.test(forced)) return forced;
  if (env.NO_COLOR) return "e";
  if (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? "")) return "b";
  if (/256/.test(env.TERM ?? "")) return "c";
  return "d";
}

/** Chipolata shows in tiers B and C only (jstack/mascot/README.md: where colour is off, no dog). */
export const tierHasDog = (tier) => tier === "b" || tier === "c";
