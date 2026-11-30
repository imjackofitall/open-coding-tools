// The show without a terminal: events and keys in, frames (as bytes) out, on a clock the caller passes in.
// index.js wires it to the real terminal; tests drive it with a fake clock.
import { Cells } from "./cells.js";
import { CUTS, drawIntro, WIPE } from "./intro.js";
import { apply, createModel } from "./model.js";
import { palette } from "./palette.js";
import { hotkey, render } from "./screens.js";
import { wipe } from "./fx.js";
import { otherKitchens, Ticker } from "./words.js";
import { Writer } from "./writer.js";

export const FPS = { show: 30, live: 12, calm: 4 };
const SOUNDS = ["all", "events", "off"];

export class Show {
  constructor({ w, h, tier, paper = "night", calm = false, ssh = false, cut = "short", sound = "events", flags = {} }) {
    this.tier = tier;
    this.P = palette(paper);
    this.calm = calm;
    this.ssh = ssh;
    this.flags = flags;
    this.m = createModel();
    this.ui = { overlay: null, sound, lastKeyAt: 0, quitArmed: false, revealAll: false };
    this.ticker = new Ticker();
    this.writer = new Writer(tier);
    this.cells = new Cells(w, h);
    this.cut = cut;
    this.intro = { start: 0, wipeAt: CUTS[cut].wipeAt, end: CUTS[cut].end, frozen: null };
    this.runOffset = null;
    this.scrollPos = 0;
    this.lastMs = 0;
    this.slow = 1;
    this.focused = true;
    this.others = [];
    this.marks = {}; // show-clock times things appeared: failure, ask, sync's sweep
    this.finished = false;
  }

  resize(w, h) {
    this.cells = new Cells(w, h);
    this.intro.frozen = null;
    this.writer.invalidate();
  }

  setPaper(paper) {
    if (paper === this.P.paperName) return;
    this.P = palette(paper);
    this.writer.invalidate();
  }

  /** The run's time now, on B2's clock (ms since the run started). */
  now(ms) { return this.runOffset === null ? ms : ms - this.runOffset; }

  event(ev, ms = this.lastMs) {
    if (this.runOffset === null && ev.at !== undefined) this.runOffset = ms - ev.at;
    apply(this.m, ev);
    if (ev.type === "begin" && ev.oct) this.others = otherKitchens(ev.oct, this.m.repo);
    if (ev.type === "sheet" && this.m.oct) this.others = otherKitchens(this.m.oct, this.m.repo);
    if (ev.type === "failed") this.marks.fail = ms;
    if (ev.type === "ask") { this.marks.ask = ms; this.ui.quitArmed = false; }
    if (ev.type === "done" && this.m.steps.find((s) => s.n === ev.n)?.name === "sync") { this.marks.sweep = ms; this.ui.revealAll = false; }
    if (ev.type === "end") this.ui.quitArmed = false;
  }

  introPlaying(ms) { return ms < this.intro.end; }

  /** Motion level for this frame. */
  level(ms) {
    if (this.calm) return "calm";
    if (this.introPlaying(ms) && !this.ssh) return "show";
    return "live";
  }

  /** Frames a second: the level's clock, capped by focus and SSH, halved while writes lag. */
  fps(ms) {
    let f = FPS[this.level(ms)];
    if (!this.focused) f = Math.min(f, 6);
    if (this.ssh) f = Math.min(f, 6);
    return Math.max(1, f / this.slow);
  }

  view(ms) {
    const dt = Math.max(0, ms - this.lastMs);
    this.lastMs = ms;
    this.scrollPos += (dt * (this.calm ? 4 : 6)) / 1000;
    const now = this.now(ms);
    this.m.now = Math.max(this.m.now, now);
    return {
      m: this.m, P: this.P, tier: this.tier, calm: this.calm, ui: this.ui, ticker: this.ticker, flags: this.flags,
      ms, row: Math.floor(ms / 120), now, elapsed: Math.max(0, now), scrollPos: this.scrollPos, others: this.others,
      failSince: this.marks.fail, askSince: this.marks.ask, sweepSince: this.marks.sweep,
    };
  }

  /** Draws the frame for time ms into this.cells and returns the screen's name. */
  draw(ms) {
    const v = this.view(ms);
    const t = ms - this.intro.start;
    if (t < this.intro.wipeAt) {
      drawIntro(this.cells, v, t, this.cut);
      return "intro";
    }
    const screen = render(this.cells, v);
    if (t < this.intro.end) {
      // The wipe turns the page: the intro's last frame ahead of the front, the first screen behind it.
      if (!this.intro.frozen || this.intro.frozen.w !== this.cells.w || this.intro.frozen.h !== this.cells.h) {
        this.intro.frozen = new Cells(this.cells.w, this.cells.h);
        drawIntro(this.intro.frozen, { ...v, ms: this.intro.wipeAt }, this.intro.wipeAt, this.cut);
      }
      wipe(this.cells, this.intro.frozen, (t - this.intro.wipeAt) / WIPE, this.P);
      return "wipe";
    }
    this.intro.frozen = null;
    return screen;
  }

  /** The bytes for time ms ("" when nothing changed). */
  frame(ms) {
    this.draw(ms);
    return this.writer.frame(this.cells);
  }

  /** A key. Returns an action for the terminal side, or null. */
  key(k, ms = this.lastMs) {
    if (k === "focus-in" || k === "focus-out") { this.focused = k === "focus-in"; return null; }
    this.ui.lastKeyAt = this.now(ms);
    if (k === "ctrl-c") return { do: this.m.end ? "finish" : "interrupt" };
    if (k === "ctrl-z") return { do: "suspend" };
    const t = ms - this.intro.start;
    if (t < this.intro.end) {
      // Any key goes to the closing wipe (150 ms); Esc straight to the first screen.
      if (k === "esc" || this.cut === "calm") this.intro.end = this.intro.wipeAt = t;
      else if (t < this.intro.wipeAt) { this.intro.wipeAt = t; this.intro.end = t + WIPE; }
      return null;
    }
    const { ui, m } = this;
    if (ui.overlay === "about") { ui.overlay = null; return null; }
    if (ui.overlay === "trainer") {
      if (k === "c" || k === "C") this.calm = !this.calm;
      else if (k === "m" || k === "M") ui.sound = SOUNDS[(SOUNDS.indexOf(ui.sound) + 1) % 3];
      else if ((k === "l" || k === "L") && m.failure?.log) return { do: "log", path: m.failure.log };
      else ui.overlay = null;
      return null;
    }
    if (k === "q" && ui.quitArmed) return { do: "interrupt" };
    ui.quitArmed = false;
    if (m.ask) {
      const reply = this.askKey(k);
      if (reply) return reply;
    }
    ui.revealAll = true; // any key shows the whole tracker pattern
    switch (k) {
      case "a": ui.overlay = "about"; return null;
      case "?": ui.overlay = "trainer"; return null;
      case "c": this.calm = !this.calm; return null;
      case "m": ui.sound = SOUNDS[(SOUNDS.indexOf(ui.sound) + 1) % 3]; return null;
      case "l": return m.failure?.log ? { do: "log", path: m.failure.log } : null;
      case "o": return m.end && m.end.exit === 0 ? { do: "open" } : null;
      case "u": return m.end && m.end.run ? { do: "undo" } : null;
      case "q":
        if (m.steps.some((s) => s.state === "running")) { ui.quitArmed = true; return null; }
        return { do: m.end ? "finish" : "interrupt" };
      default: return null;
    }
  }

  /** Keys while the run asks something. Returns { do: "reply", value } when answered. */
  askKey(k) {
    const a = this.m.ask;
    const choices = a.choices ?? [];
    // `free` asks take a typed answer too: typing starts with a path's first character, then takes every key.
    const typing = a.free && (a.typed || /^[/~.]$/.test(k));
    if (choices.length && !typing) {
      if (k === "up" || k === "k") { a.pick = (a.pick + choices.length - 1) % choices.length; return { do: "none" }; }
      if (k === "down" || k === "j" || k === "tab") { a.pick = (a.pick + 1) % choices.length; return { do: "none" }; }
      if (k === "enter") return this.answer(choices[a.pick].value);
      if (/^[1-9]$/.test(k) && Number(k) <= choices.length) return this.answer(choices[Number(k) - 1].value);
      const hit = choices.find((c) => hotkey(c) === k);
      if (hit) return this.answer(hit.value);
      return null;
    }
    if (k === "enter") {
      const raw = a.typed || "";
      const value = raw === "" ? a.default : typeof a.default === "number" && /^\d+$/.test(raw) ? Number(raw) : raw;
      return this.answer(value);
    }
    if (k === "backspace") { a.typed = [...(a.typed || "")].slice(0, -1).join(""); return { do: "none" }; }
    if (k === "esc") { a.typed = ""; return { do: "none" }; }
    if ([...k].length === 1) { a.typed = (a.typed || "") + k; return { do: "none" }; }
    return null;
  }

  answer(value) {
    const a = this.m.ask;
    return { do: "reply", value, reply: a.reply };
  }
}
