// The cell buffer: packed typed arrays (codepoint, fg, bg, attributes per cell), so a frame makes no garbage.
// A cell holding output, a command line, a path or a choice is "held": effects paint round it (rule 1).

export const BOLD = 1, DIM = 2, ITALIC = 4, UNDERLINE = 8, REVERSE = 16;
export const WIDE_TAIL = 0; // the second cell of a wide character

/** Columns a codepoint takes: 0 for marks and controls, 2 for wide East Asian and emoji, else 1. */
export function cpWidth(cp) {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || cp === 0x200b || cp === 0x200c || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if (cp < 0x1100) return 1;
  if ((cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
  return 1;
}

/** Display width of a string, as the buffer will lay it out. */
export function strWidth(s) {
  let w = 0;
  for (const ch of s) w += ch === "\t" ? 8 - (w % 8) : cpWidth(ch.codePointAt(0));
  return w;
}

// Terminal escapes in a command's output: CSI, OSC, and lone two-byte escapes. The tape shows the text.
const ESC_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
export const stripEscapes = (s) => s.replace(ESC_RE, "");

export class Cells {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    const n = w * h;
    this.cp = new Uint32Array(n);
    this.fg = new Uint32Array(n);
    this.bg = new Uint32Array(n);
    this.at = new Uint8Array(n);
    this.held = new Uint8Array(n);
  }

  clear(bg, fg = bg) {
    this.cp.fill(32);
    this.fg.fill(fg);
    this.bg.fill(bg);
    this.at.fill(0);
    this.held.fill(0);
  }

  inside(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; }

  /** Puts one cell. bg undefined keeps the cell's ground. Held cells refuse effects (fx true). */
  put(x, y, cp, fg, bg, at = 0, { hold = false, fx = false } = {}) {
    if (!this.inside(x, y)) return;
    const i = y * this.w + x;
    if (fx && this.held[i]) return;
    this.cp[i] = cp;
    this.fg[i] = fg;
    if (bg !== undefined) this.bg[i] = bg;
    this.at[i] = at;
    if (hold) this.held[i] = 1;
  }

  /** An effect's cell: never lands on a held cell. */
  fx(x, y, cp, fg, bg, at = 0) { this.put(x, y, cp, fg, bg, at, { fx: true }); }

  bgAt(x, y) { return this.inside(x, y) ? this.bg[y * this.w + x] : 0; }

  /** Writes text from x, clipped at maxX (exclusive). Returns the column after it. */
  text(x, y, s, fg, bg, at = 0, { hold = false, maxX = this.w, fx = false } = {}) {
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (ch === "\t") {
        const to = Math.min(maxX, x + 8 - (x % 8));
        while (x < to) this.put(x++, y, 32, fg, bg, at, { hold, fx });
        continue;
      }
      const cw = cpWidth(cp);
      if (cw === 0) continue;
      if (x + cw > maxX) break;
      this.put(x, y, cp, fg, bg, at, { hold, fx });
      if (cw === 2) this.put(x + 1, y, WIDE_TAIL, fg, bg, at, { hold, fx });
      x += cw;
    }
    return x;
  }

  /** Fills a rectangle's ground. */
  rect(x, y, w, h, bg, cp = 32, fg = bg) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.put(i, j, cp, fg, bg);
  }

  /** The buffer as plain text, one line per row (for tests and saved looks). */
  toText() {
    const rows = [];
    for (let y = 0; y < this.h; y++) {
      let s = "";
      for (let x = 0; x < this.w; x++) {
        const cp = this.cp[y * this.w + x];
        if (cp !== WIDE_TAIL) s += String.fromCodePoint(cp);
      }
      rows.push(s.replace(/\s+$/, ""));
    }
    return rows.join("\n");
  }
}
