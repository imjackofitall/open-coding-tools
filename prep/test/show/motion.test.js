// Plan §18 tests 8 to 10: no flashing, output holds still, Calm stays calm and never goes blank.
import assert from "node:assert/strict";
import test from "node:test";
import { CUTS, WIPE } from "../../src/show/intro.js";
import { luminance } from "../../src/show/palette.js";
import { runTo } from "./fixture.js";
import { feed, frames, makeShow } from "./drive.js";

// How much of a cell its glyph inks, for the area's average luminance.
function coverage(cp) {
  if (cp === 32 || cp === 0) return 0;
  if (cp === 0x2588) return 1;
  if (cp === 0x2580 || cp === 0x2584) return 0.5;
  if (cp === 0x2591) return 0.25; if (cp === 0x2592) return 0.5; if (cp === 0x2593) return 0.75;
  if (cp >= 0x2800 && cp <= 0x28ff) { let n = cp - 0x2800, k = 0; while (n) { k += n & 1; n >>= 1; } return (k / 8) * 0.5; }
  if (cp >= 0x2596 && cp <= 0x259f) return 0.5;
  return 0.2;
}

const lumCache = new Map();
const lum = (c) => { if (!lumCache.has(c)) lumCache.set(c, luminance(c)); return lumCache.get(c); };

/** The most luminance changes (of 0.1 or more, each opposing the last) any 40x15 area makes in any one second. */
function worstFlashes(fs) {
  const { w, h } = fs[0];
  const WW = 40, WH = 15;
  const areas = [];
  for (let y = 0; y + WH <= h; y += 3) for (let x = 0; x + WW <= w; x += 4) areas.push([x, y]);
  const series = areas.map(() => []);
  for (const f of fs) {
    const L = new Float64Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const k = coverage(f.cp[i]);
      L[i] = lum(f.bg[i]) * (1 - k) + lum(f.fg[i]) * k;
    }
    // Summed area table, so every window is four lookups.
    const S = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) S[(y + 1) * (w + 1) + x + 1] = L[y * w + x] + S[y * (w + 1) + x + 1] + S[(y + 1) * (w + 1) + x] - S[y * (w + 1) + x];
    areas.forEach(([x, y], a) => {
      const sum = S[(y + WH) * (w + 1) + x + WW] - S[y * (w + 1) + x + WW] - S[(y + WH) * (w + 1) + x] + S[y * (w + 1) + x];
      series[a].push([f.ms, sum / (WW * WH)]);
    });
  }
  let worst = 0;
  for (const s of series) {
    const changes = [];
    let ref = s[0][1], dir = 0;
    for (const [ms, v] of s) {
      const d = v - ref;
      if (dir !== 0 && Math.sign(d) === dir) ref = v; // still going the same way: the extreme moves on
      else if (Math.abs(d) >= 0.1) { changes.push(ms); dir = Math.sign(d); ref = v; }
    }
    for (let i = 0; i < changes.length; i++) {
      let n = 0;
      for (let j = i; j < changes.length && changes[j] - changes[i] < 1000; j++) n++;
      worst = Math.max(worst, n);
    }
  }
  return worst;
}

/** A run with output arriving 20 lines a second while the frames are drawn. */
function busyBuild(from) {
  let k = 0;
  return (s, ms) => {
    while (from + k * 50 <= ms) s.event({ type: "line", n: 7, stream: "out", text: `line ${k++} of a busy build` }, from + k * 50);
  };
}

for (const paper of ["night", "day"]) {
  test(`8. flashes, ${paper} paper: no 40x15 area changes luminance more than 3 times a second`, () => {
    const cases = [];
    for (const cut of ["full", "short", "calm"]) {
      const s = makeShow({ paper, cut, calm: cut === "calm" });
      feed(s, runTo("sheet"));
      cases.push([`intro ${cut}`, frames(s, 0, CUTS[cut].end + 300)]);
    }
    for (const calm of [false, true]) {
      const s = makeShow({ paper, calm });
      feed(s, runTo("build"));
      cases.push([`build ${calm ? "calm" : "live"}`, frames(s, 2000, 6000, { onFrame: busyBuild(2000) })]);
      const f = makeShow({ paper, calm });
      feed(f, runTo("failed"), 0);
      cases.push([`failure ${calm ? "calm" : "live"}`, frames(f, 1500, 4500)]);
      const k = makeShow({ paper, calm });
      feed(k, runTo("keygen"));
      cases.push([`keygen ${calm ? "calm" : "live"}`, frames(k, 2000, 5000)]);
      const n = makeShow({ paper, calm });
      feed(n, runTo("nfo"));
      cases.push([`nfo ${calm ? "calm" : "live"}`, frames(n, 2000, 5000)]);
    }
    for (const [name, fs] of cases) assert.ok(worstFlashes(fs) <= 3, `${name}: ${worstFlashes(fs)} changes in one second`);
  });
}

test("9. output holds still: with the tape unchanged for 5 s, no output cell changes glyph or colour", () => {
  for (const stop of ["build", "failed", "sheet", "keygen"]) {
    const s = makeShow();
    feed(s, runTo(stop));
    const fs = frames(s, 3000, 8000);
    const first = fs[0];
    let held = 0;
    for (let i = 0; i < first.held.length; i++) {
      if (!first.held[i]) continue;
      held++;
      for (const f of fs) {
        assert.ok(f.cp[i] === first.cp[i] && f.fg[i] === first.fg[i] && f.bg[i] === first.bg[i] && f.at[i] === first.at[i],
          `${stop}: output cell ${i % first.w},${Math.floor(i / first.w)} changed at ${f.ms} ms`);
      }
    }
    assert.ok(held > 20, `${stop} holds its output cells`);
  }
});

test("10. calm: at most 4 frames a second, no transition over 150 ms, and something moves every second", () => {
  assert.ok(WIPE <= 150 && CUTS.calm.end - CUTS.calm.wipeAt <= 150);
  for (const stop of ["build", "sheet", "nfo"]) {
    const s = makeShow({ calm: true, cut: "calm" });
    feed(s, runTo(stop));
    const fs = frames(s, 0, 6000);
    for (const f of fs) assert.ok(s.fps(f.ms) <= 4);
    for (let t = 1000; t + 1000 <= 6000; t += 1000) {
      const inSecond = fs.filter((f) => f.ms >= t && f.ms < t + 1000);
      const moved = inSecond.some((f, i) => i > 0 && f.cp.some((cp, j) => cp !== inSecond[i - 1].cp[j] || f.fg[j] !== inSecond[i - 1].fg[j]));
      assert.ok(moved, `${stop}: nothing moved between ${t} and ${t + 1000} ms`);
    }
  }
});
