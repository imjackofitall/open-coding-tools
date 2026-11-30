// The diff writer: compares a frame with the last one written and emits only the cells that changed, as one
// string wrapped in synchronised output (?2026), so the terminal paints it in one go.
import { BOLD, DIM, ITALIC, REVERSE, UNDERLINE, WIDE_TAIL } from "./cells.js";
import { to16, to256 } from "./palette.js";

export const SYNC_ON = "\x1b[?2026h", SYNC_OFF = "\x1b[?2026l";

function colour(c, ground, tier, againstBg) {
  if (tier === "b") return `${ground ? 48 : 38};2;${(c >> 16) & 255};${(c >> 8) & 255};${c & 255}`;
  if (tier === "c") return `${ground ? 48 : 38};5;${to256(c)}`;
  // Tier D. Ink on a coloured ground takes black, so it reads on any pastel.
  let i = to16(c);
  if (!ground && i === -1 && againstBg !== -1) i = 0;
  if (i === -1) return ground ? "49" : "39";
  if (i < 8) return String((ground ? 40 : 30) + i);
  return String((ground ? 100 : 90) + i - 8);
}

function attrs(at) {
  let s = "";
  if (at & BOLD) s += ";1";
  if (at & DIM) s += ";2";
  if (at & ITALIC) s += ";3";
  if (at & UNDERLINE) s += ";4";
  if (at & REVERSE) s += ";7";
  return s;
}

export class Writer {
  constructor(tier) {
    this.tier = tier;
    this.prev = null;
  }

  /** Forgets the screen, so the next frame paints in full (after a resize, a resume, a tier change). */
  invalidate() { this.prev = null; }

  /** The bytes that turn the last frame into this one; "" when nothing changed. */
  frame(next) {
    const { tier } = this;
    const prev = this.prev && this.prev.w === next.w && this.prev.h === next.h ? this.prev : null;
    const parts = [];
    if (!prev) parts.push("\x1b[0m\x1b[2J");
    let cx = -1, cy = -1, pfg = -1, pbg = -1, pat = -1;
    const { w, h } = next;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let cp = next.cp[i];
        let lead = i;
        if (cp === WIDE_TAIL) {
          // A changed tail repaints its lead cell.
          if (x === 0) continue;
          lead = i - 1;
          cp = next.cp[lead];
          if (prev && sameCell(prev, next, i) && sameCell(prev, next, lead)) continue;
          if (cx === x + 1 && cy === y) continue; // the lead was just written
          x -= 1;
        } else if (prev && sameCell(prev, next, i)) {
          const tail = x + 1 < w && next.cp[i + 1] === WIDE_TAIL;
          if (!tail || sameCell(prev, next, i + 1)) continue;
        }
        if (cy !== y || cx !== x) parts.push(`\x1b[${y + 1};${x + 1}H`);
        const fg = next.fg[lead], bg = next.bg[lead], at = next.at[lead];
        if (tier === "e") {
          if (at !== pat) { parts.push(`\x1b[0${attrs(at)}m`); pat = at; }
        } else if (at !== pat) {
          parts.push(`\x1b[0${attrs(at)};${colour(fg, false, tier, to16(bg))};${colour(bg, true, tier)}m`);
          pat = at; pfg = fg; pbg = bg;
        } else if (fg !== pfg || bg !== pbg) {
          const seq = [];
          if (fg !== pfg || (tier === "d" && bg !== pbg)) seq.push(colour(fg, false, tier, to16(bg)));
          if (bg !== pbg) seq.push(colour(bg, true, tier));
          parts.push(`\x1b[${seq.join(";")}m`);
          pfg = fg; pbg = bg;
        }
        parts.push(String.fromCodePoint(cp));
        const cw = x + 1 < w && next.cp[lead + 1] === WIDE_TAIL ? 2 : 1;
        cy = y;
        cx = x + cw;
        if (cx >= w) cx = -1; // pending wrap: never trust the column there
        x += cw - 1;
      }
    }
    this.prev = snapshot(next, this.prev);
    if (parts.length === 0) return "";
    return SYNC_ON + parts.join("") + "\x1b[0m" + SYNC_OFF;
  }
}

function sameCell(a, b, i) {
  return a.cp[i] === b.cp[i] && a.fg[i] === b.fg[i] && a.bg[i] === b.bg[i] && a.at[i] === b.at[i];
}

function snapshot(src, into) {
  const fits = into && into.w === src.w && into.h === src.h;
  const out = fits ? into : { w: src.w, h: src.h, cp: new Uint32Array(src.cp.length), fg: new Uint32Array(src.cp.length),
    bg: new Uint32Array(src.cp.length), at: new Uint8Array(src.cp.length) };
  out.cp.set(src.cp); out.fg.set(src.fg); out.bg.set(src.bg); out.at.set(src.at);
  return out;
}
