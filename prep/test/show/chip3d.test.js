// Chipolata in 3D opens the full cut: only where it fits, one Chipolata at a time, still in Calm, inside the bytes budget.
import assert from "node:assert/strict";
import test from "node:test";
import { BAR, CUTS, ROW } from "../../src/show/intro.js";
import { CUE } from "../../src/show/chip3d.js";
import { runTo } from "./fixture.js";
import { feed, frames, makeShow } from "./drive.js";

const TAN = 0xfbd1a2;

/** Cells in the top half of a frame (the logo and the 3D dog; the flat dog and the ticker live at the foot) with tan in them. */
function tanUp(f) {
  let n = 0;
  for (let i = 0; i < f.w * Math.floor(f.h / 2); i++) if (f.fg[i] === TAN || f.bg[i] === TAN) n++;
  return n;
}

function show(opts) {
  const s = makeShow({ cut: "full", ...opts });
  feed(s, runTo("sheet"));
  return s;
}

test("the full cut opens on Chipolata in 3D at 100x30 and over, tiers B and C; not smaller, not in D or E", () => {
  const at = 2.5 * 1000;
  for (const [w, h, tier] of [[120, 36, "b"], [100, 30, "c"], [200, 60, "b"]]) {
    const [f] = frames(show({ w, h, tier }), at, at);
    assert.ok(tanUp(f) > 6, `${w}x${h} tier ${tier}: no dog at ${at} ms`);
  }
  for (const [w, h, tier] of [[99, 36, "b"], [120, 29, "b"], [120, 36, "d"], [120, 36, "e"]]) {
    for (const f of frames(show({ w, h, tier }), 0, 4 * BAR, { fps: 10 })) assert.equal(tanUp(f), 0, `${w}x${h} tier ${tier}: a dog at ${f.ms} ms`);
  }
});

test("one Chipolata per view: the 3D dog has gone before the flat one trots in", () => {
  for (const paper of ["night", "day"]) {
    const fs = frames(show({ paper }), CUE.leave * ROW, CUTS.full.wipeAt, { fps: 30 });
    assert.ok(tanUp(fs[0]) > 6, "the 3D dog is there as it starts to leave");
    for (const f of fs.filter((x) => x.ms >= CUE.gone * ROW)) assert.equal(tanUp(f), 0, `${paper}: the 3D dog is still there at ${Math.round(f.ms)} ms`);
  }
});

test("Calm: Chipolata stands still beside the logo", () => {
  const s = show({ cut: "calm", calm: true });
  const fs = frames(s, 0, CUTS.calm.wipeAt - 1);
  assert.ok(fs.length >= 2 && tanUp(fs[0]) > 6);
  // The logo draws in on the right; the dog's half of the screen never changes.
  const half = Math.floor(fs[0].w / 3);
  for (const f of fs) for (let y = 0; y < f.h; y++) for (let x = 0; x < half; x++) {
    const i = y * f.w + x;
    assert.ok(f.cp[i] === fs[0].cp[i] && f.fg[i] === fs[0].fg[i] && f.bg[i] === fs[0].bg[i], `cell ${x},${y} moved at ${f.ms} ms`);
  }
});

test("the opening keeps the bytes budget: after the first paint, under 64 KB in every second", () => {
  for (const [w, h, paper] of [[120, 36, "night"], [120, 36, "day"], [200, 60, "night"]]) {
    const s = show({ w, h, paper });
    const per = [];
    for (let ms = 0; ms < CUTS.full.end;) {
      const sec = Math.floor(ms / 1000);
      per[sec] = (per[sec] ?? 0) + Buffer.byteLength(s.frame(ms));
      ms += 1000 / s.fps(ms);
    }
    per.slice(1).forEach((b, i) => assert.ok(b < 64 * 1024, `${w}x${h} ${paper}: ${b} bytes in second ${i + 1}`));
  }
});
