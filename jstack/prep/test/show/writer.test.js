// The diff writer must leave the terminal showing exactly the buffer, frame after frame, or the screen rots.
import assert from "node:assert/strict";
import test from "node:test";
import { Cells, WIDE_TAIL } from "../../src/show/cells.js";
import { Writer } from "../../src/show/writer.js";

/** A tiny terminal: cursor moves, SGR truecolour and attributes, printing with wide characters. */
function emulate(w, h) {
  const scr = { cp: new Uint32Array(w * h).fill(32), fg: new Uint32Array(w * h), bg: new Uint32Array(w * h), at: new Uint8Array(w * h) };
  let x = 0, y = 0, fg = 0, bg = 0, at = 0;
  const feed = (s) => {
    for (let i = 0; i < s.length;) {
      if (s[i] === "\x1b") {
        const m = /^\x1b\[([?\d;]*)([A-Za-z])/.exec(s.slice(i));
        i += m[0].length;
        const p = m[1].split(";").filter((q) => q !== "").map(Number);
        if (m[2] === "H") { y = (p[0] ?? 1) - 1; x = (p[1] ?? 1) - 1; }
        else if (m[2] === "J") { scr.cp.fill(32); scr.fg.fill(0); scr.bg.fill(0); scr.at.fill(0); }
        else if (m[2] === "m") {
          if (!p.length) p.push(0);
          for (let k = 0; k < p.length; k++) {
            if (p[k] === 0) { at = 0; }
            else if (p[k] === 1) at |= 1; else if (p[k] === 3) at |= 4; else if (p[k] === 7) at |= 16;
            else if (p[k] === 38) { fg = (p[k + 2] << 16) | (p[k + 3] << 8) | p[k + 4]; k += 4; }
            else if (p[k] === 48) { bg = (p[k + 2] << 16) | (p[k + 3] << 8) | p[k + 4]; k += 4; }
          }
        }
        continue;
      }
      const cp = s.codePointAt(i);
      i += cp > 0xffff ? 2 : 1;
      const j = y * w + x;
      scr.cp[j] = cp; scr.fg[j] = fg; scr.bg[j] = bg; scr.at[j] = at;
      const wide = cp >= 0x1100 && cp === 0x4e2d;
      if (wide) { scr.cp[j + 1] = WIDE_TAIL; scr.fg[j + 1] = fg; scr.bg[j + 1] = bg; scr.at[j + 1] = at; }
      x += wide ? 2 : 1;
    }
  };
  return { scr, feed };
}

function same(cells, scr) {
  for (let i = 0; i < cells.cp.length; i++) {
    if (cells.cp[i] !== scr.cp[i] || cells.fg[i] !== scr.fg[i] || cells.bg[i] !== scr.bg[i] || cells.at[i] !== scr.at[i]) {
      return `cell ${i % cells.w},${Math.floor(i / cells.w)}: want ${String.fromCodePoint(cells.cp[i] || 32)} got ${String.fromCodePoint(scr.cp[i] || 32)}`;
    }
  }
  return "";
}

test("every frame's diff leaves the terminal showing exactly the buffer", () => {
  const w = 30, h = 8;
  const writer = new Writer("b");
  const term = emulate(w, h);
  const cells = new Cells(w, h);
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const glyphs = ["a", "─", "▀", "中", " ", "✓"];
  cells.clear(0x1c2430, 0xfbf9f1);
  for (let frame = 0; frame < 60; frame++) {
    for (let k = 0; k < 20; k++) {
      const x = rand(w - 2), y = rand(h);
      cells.text(x, y, glyphs[rand(glyphs.length)], rand(2) ? 0xfbf9f1 : 0xb4e2c5, rand(2) ? 0x1c2430 : 0x323e41, rand(2) ? 1 : 0);
    }
    // Overwriting half of a wide character must not leave its other half behind.
    for (let i = 0; i < cells.cp.length; i++) {
      if (cells.cp[i] === WIDE_TAIL && (i % w === 0 || cells.cp[i - 1] !== 0x4e2d)) cells.cp[i] = 32;
      if (cells.cp[i] === 0x4e2d && (i % w === w - 1 || cells.cp[i + 1] !== WIDE_TAIL)) cells.cp[i] = 32;
    }
    const bytes = writer.frame(cells);
    if (frame > 0) assert.ok(bytes === "" || bytes.startsWith("\x1b[?2026h"), "a frame is wrapped in synchronised output");
    term.feed(bytes);
    assert.equal(same(cells, term.scr), "", `frame ${frame}`);
  }
  assert.equal(writer.frame(cells), "", "an unchanged frame writes nothing");
});
