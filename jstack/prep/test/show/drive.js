// Drives a Show on a fake clock: feeds timed events, draws a frame at each tick, keeps a copy of every frame.
import { Show } from "../../src/show/show.js";

export function makeShow(opts = {}) {
  return new Show({ w: 120, h: 36, tier: "b", paper: "night", cut: "none", ...opts });
}

export function feed(show, events, at = 0) {
  for (const ev of events) show.event(ev, at + ev.at);
}

/** Frames from `from` to `to` ms at the show's own clock rate (or a fixed fps). Each is { ms, cp, fg, bg, at, held, screen }. */
export function frames(show, from, to, { fps, onFrame } = {}) {
  const out = [];
  for (let ms = from; ms <= to;) {
    onFrame?.(show, ms);
    const screen = show.draw(ms);
    const c = show.cells;
    out.push({ ms, screen, w: c.w, h: c.h, cp: c.cp.slice(), fg: c.fg.slice(), bg: c.bg.slice(), at: c.at.slice(), held: c.held.slice() });
    ms += 1000 / (fps ?? show.fps(ms));
  }
  return out;
}
