// Every screen after the opening, one pure function: render(cells, view). The same view draws the same frame, so
// tests can step a fake clock through it.
// One thing per screen: the step's name, one plain sentence, and at most one choice with the safe default already
// picked. Progress is one quiet row of dots. Output stays one live line until you press o, or a step fails.
// Big motion and the ticker belong to the opening and the finish; a working screen moves two gentle things at most,
// far apart: the breathing dot of the step up, and Chipolata in the corner.
import { BOLD, ITALIC, REVERSE, UNDERLINE, strWidth } from "./cells.js";
import { DOG_H, DOG_W, drawPose, poseFor } from "./chipolata.js";
import { drawFace, faceRows, faceWidth, steel } from "./face.js";
import { breathe, grid, waveText } from "./fx.js";
import { dogPhase, nothingRan, tally } from "./model.js";
import { tierHasDog } from "./palette.js";
import { closing, finishedLine, rundown, sentenceCase, stepSentence, versionLabel } from "./words.js";

const DEFAULT_PROBES = ["git", "node", "npm", "python3", "jq", "bash", "system", "macos", "user"];
const hold = { hold: true };

/**
 * Where everything goes at a size. Under 100x30 the margins shrink, the title is one line of bold, and there is no
 * dog. The text column stays narrow enough to read; Chipolata sits in the bottom right corner beside it.
 */
export function layout(w, h, tier) {
  const small = w < 100 || h < 30;
  const dog = !small && tierHasDog(tier);
  const margin = small ? 3 : 8;
  const scrollRows = small ? 1 : 2;
  const scrollY = h - scrollRows;
  const hintY = h - 2;
  const top = small ? 3 : Math.max(5, Math.floor(h * 0.2));
  return {
    small, dog, margin, scrollRows, scrollY, groundY: scrollY - 1, hintY,
    dogX: w - margin - DOG_W, dogY: hintY - 1 - DOG_H,
    content: { x: margin, y: top, w: Math.min(w - margin * 2 - (dog ? DOG_W + 4 : 0), 72), h: hintY - 1 - top },
  };
}

/** Draws one whole frame. Returns the screen's name. */
export function render(cells, v) {
  const { P } = v;
  cells.clear(P.paper, P.ink);
  if (v.tier !== "e") grid(cells, P);
  const L = layout(cells.w, cells.h, v.tier);
  v.L = L;
  const screen = pickScreen(v);
  v.screen = screen;
  if (screen !== "notes" && screen !== "plated") progress(cells, v);
  SCREENS[screen](cells, L.content, v);
  if (L.dog && screen !== "tape") {
    const phase = dogPhase(v.m, { now: v.now, lastKeyAt: v.ui.lastKeyAt });
    drawPose(cells, poseFor(phase, { row: Math.floor(v.ms / 200), calm: v.calm }), L.dogX, L.dogY);
  }
  return screen;
}

/** Which screen is up. */
export function pickScreen(v) {
  const { m, ui } = v;
  if (ui.overlay) return ui.overlay;
  if (m.end && m.end.exit === 0) return nothingRan(m) ? "plated" : "notes";
  if (ui.tape && !m.ask) return "tape";
  return baseScreen(m);
}

function baseScreen(m) {
  if (m.failure || m.stopped) return "step";
  if (m.sheet && m.current <= 3 && (!m.ask || m.ask.n === undefined || m.ask.n >= 4 || /sheet|fire|run/i.test(m.ask.id))) return "sheet";
  const s = stepUp(m);
  return !s || s.name === "checks" ? "checks" : "step";
}

/** The step whose screen is up: the one asking, else the one running. */
const stepUp = (m) => m.steps.find((x) => x.n === (m.ask?.n ?? m.current));
/** The step the progress row names: the one on screen; on the run sheet, the next to run. */
function focusStep(v) {
  const { m } = v;
  const up = v.screen === "sheet" ? null : stepUp(m);
  return up ?? m.steps.find((s) => s.state === "running") ?? m.steps.find((s) => s.state === "todo" || s.state === "update");
}

const sec = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
const kitchenOf = (m) => m.kitchen ?? m.repo?.split("/").pop() ?? null;

// ─── the parts every working screen shares ──────────────────────────────────────────────────────────────────

/** The top row: PREP and the kitchen on the left; a dot a step and where we are on the right. */
function progress(cells, v) {
  const { P, m, L } = v;
  const y = 1;
  const x = cells.text(L.margin, y, "PREP", P.ink, undefined, BOLD);
  const f = focusStep(v);
  const live = f && f.state !== "done" && f.state !== "skip";
  const label = f ? `${f.name} · ${f.n} of ${m.steps.length}` : `${m.steps.length} steps`;
  const lx = cells.w - L.margin - strWidth(label);
  cells.text(lx, y, label, P.inkSoft);
  let dx = lx - 1 - m.steps.length * 2;
  const kitchen = kitchenOf(m);
  if (kitchen) cells.text(x + 2, y, kitchen, P.inkQuiet, undefined, 0, { maxX: dx - 2 });
  for (const s of m.steps) {
    const failed = s.state === "failed" || s.state === "stopped";
    let glyph = "○", colour = P.inkFaint;
    if (s.state === "done") { glyph = "●"; colour = P.inkSoft; }
    else if (s.state === "skip") glyph = "–";
    if (failed) { glyph = v.tier === "e" ? "✗" : "●"; colour = P.rose; }
    else if (s === f && live) { glyph = "●"; colour = v.tier === "e" ? P.ink : breathe(P, v.ms, v.calm); }
    cells.put(dx, y, glyph.codePointAt(0), colour);
    dx += 2;
  }
}

/** The bottom row: the keys that do something here, quiet. A quit in waiting says so in ink. */
function hints(cells, v, pairs, y = v.L.hintY) {
  const { P, L } = v;
  if (v.ui.quitArmed) {
    cells.text(L.margin, y, "A command is running. Press q again to stop it.", P.ink, undefined, BOLD);
    return;
  }
  let x = L.margin;
  for (const [k, what] of pairs) {
    x = cells.text(x, y, k, P.inkSoft, undefined, BOLD);
    x = cells.text(x + 1, y, what, P.inkQuiet) + 3;
  }
}

/** The step's name in the display face, or one line of bold where there's no room. Returns the rows used. */
function title(cells, r, word, v) {
  const name = word ? word[0].toUpperCase() + word.slice(1) : "";
  if (v.tier === "e" || v.L.small) {
    cells.text(r.x, r.y, name, v.P.ink, undefined, BOLD, hold);
    return 2;
  }
  drawFace(cells, name.toUpperCase().slice(0, Math.floor(r.w / 6)), r.x, r.y, { scale: 1, colours: Array(5).fill(v.P.ink) });
  return faceRows(1) + 2;
}

/** Wrapped prose, held. Returns the rows used. */
function para(cells, x, y, w, text, fg, at = 0, max = 3) {
  const lines = wrap(text, w).slice(0, max);
  lines.forEach((l, i) => cells.text(x, y + i, l, fg, undefined, at, { hold: true, maxX: x + w }));
  return lines.length;
}

/** A string cut to a width, with an ellipsis when it was longer. */
function clip(s, w) {
  if (strWidth(s) <= w) return s;
  let out = "", k = 0;
  for (const ch of s) { const cw = strWidth(ch); if (k + cw > w - 1) break; out += ch; k += cw; }
  return `${out}…`;
}

/** Notes for a step: warnings first, at most two, one line each. */
function stepNotes(cells, r, y, n, v) {
  const { m, P } = v;
  const mine = m.notes.filter((x) => x.n === n);
  const shown = [...mine.filter((x) => x.level === "warn"), ...mine.filter((x) => x.level !== "warn")].slice(0, 2);
  for (const note of shown) {
    if (note.level === "warn") {
      cells.text(r.x, y, " ! ", P.onPastel, v.tier === "e" ? undefined : P.apricot, v.tier === "e" ? REVERSE | BOLD : BOLD);
      cells.text(r.x + 4, y, clip(note.text, r.w - 4), P.ink, undefined, 0, hold);
    } else cells.text(r.x, y, clip(note.text, r.w), P.inkSoft, undefined, 0, hold);
    y++;
  }
  return shown.length;
}

/** The single live line: the newest line the step printed, or its command before it prints anything. */
function liveLine(cells, r, y, s, v) {
  const { m, P } = v;
  const t = m.tape.get(s.n);
  const live = t?.cmds.findLast((c) => c.exit === undefined) ?? t?.cmds.at(-1);
  const last = t?.lines.findLast((l) => l.text.trim());
  let text = last ? last.text.trim() : live ? `$ ${live.cmd}` : "";
  const quiet = v.now - (t?.lines.at(-1)?.at ?? live?.at ?? v.now);
  if (live && quiet >= 20000) text = `nothing new for ${Math.floor(quiet / 1000)} s · ${text}`;
  if (text) cells.text(r.x, y, clip(text, r.w), P.inkQuiet, undefined, 0, { hold: true, maxX: r.x + r.w });
}

// ─── questions ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The key for a choice: its own `key`, a one-letter value, or the first letter of its label. */
export function hotkey(c) {
  if (c.key) return c.key;
  if (typeof c.value === "string" && c.value.length === 1) return c.value;
  return String(c.label ?? c.value).trim()[0]?.toLowerCase() ?? "?";
}

/** Rows a question takes: its text, a gap, the choices (or the field). */
function askRows(a, w, room = 99) {
  const q = Math.min(2, wrap(a.text ?? a.id, w).length);
  return q + 1 + Math.min(a.choices?.length || 1, Math.max(1, room - q - 1));
}

/** A question: the text, then the choices with the default already picked, or a field showing what Enter keeps. */
function askBlock(cells, r, y, v, room = r.y + r.h - y, question = true) {
  const { m, P } = v;
  const a = m.ask;
  const start = y;
  if (question) y += para(cells, r.x, y, r.w, a.text ?? a.id, P.ink, BOLD, 2) + 1;
  const e = v.tier === "e";
  if (a.choices?.length) {
    const fit = Math.max(1, Math.min(a.choices.length, room - (y - start)));
    const from = Math.max(0, Math.min(a.pick - fit + 1, a.choices.length - fit));
    a.choices.slice(from, from + fit).forEach((c, k) => {
      const on = from + k === a.pick;
      const label = c.label ?? String(c.value);
      if (on) cells.text(r.x, y + k, `▸ ${label}`, P.ink, undefined, BOLD | (e ? REVERSE : 0), { hold: true, maxX: r.x + r.w });
      else cells.text(r.x + 2, y + k, label, P.inkSoft, undefined, 0, { hold: true, maxX: r.x + r.w });
    });
  } else {
    const typed = a.typed || "";
    const x = cells.text(r.x, y, `› ${typed}`, P.ink, undefined, 0, { hold: true, maxX: r.x + r.w });
    cells.put(x, y, 0x258f, P.ink);
    if (!typed && a.default !== undefined) cells.text(x + 1, y, clip(String(a.default), r.w - (x + 1 - r.x)), P.inkQuiet, undefined, 0, hold);
  }
  const pairs = [];
  if (a.choices?.length) {
    pairs.push(["Enter", "takes it"], ["↑↓", "change"]);
    if (a.free) pairs.push(["/", "types a path"]);
  } else pairs.push(["Enter", a.typed ? "takes it" : a.default !== undefined ? `keeps ${clip(String(a.default), 24)}` : "takes it"], ["Esc", "clears"]);
  if (m.failure?.log) pairs.push(["l", "full log"]);
  hints(cells, v, pairs);
}

// ─── screens ────────────────────────────────────────────────────────────────────────────────────────────────────

function stepScreen(cells, r, v) {
  const { m, P } = v;
  const s = stepUp(m) ?? m.steps[0];
  let y = r.y + title(cells, r, s.name, v);
  if (m.failure || m.stopped) return failed(cells, r, y, s, v);
  if (m.ask) return askBlock(cells, r, y, v);
  y += para(cells, r.x, y, r.w, stepSentence(s, kitchenOf(m)), P.ink) + 1;
  const n = stepNotes(cells, r, y, s.n, v);
  y += n ? n + 1 : 0;
  if (s.state === "running") liveLine(cells, r, y, s, v);
  else if (s.state === "done" && s.ms) cells.text(r.x, y, `done in ${sec(s.ms)}`, P.inkQuiet);
  hints(cells, v, m.tape.has(s.n) ? [["o", "output"], ["?", "keys"]] : [["?", "keys"]]);
}

/** A failed or stopped step: what broke, the one thing to do about it, and the output that says why. */
function failed(cells, r, y, s, v) {
  const { m, P } = v;
  const f = m.failure;
  if (!f) {
    y += para(cells, r.x, y, r.w, `Stopped by you at ${m.stopped.time}.`, P.ink) + 1;
    cells.text(r.x, y, "The next prep picks up from here.", P.inkSoft, undefined, 0, hold);
    hints(cells, v, [["q", "quit"]]);
    return;
  }
  const e = v.tier === "e";
  const night = P.paperName !== "day";
  cells.text(r.x, y, " ✗ ", e || night ? P.rose : P.onPastel, e || night ? undefined : P.rose, BOLD | (e ? REVERSE : 0));
  // The message as dash or npm said it: a command name keeps its small letter.
  const said = f.message || `step ${s.n} failed`;
  y += para(cells, r.x + 4, y, r.w - 4, /[.!?]$/.test(said) ? said : `${said}.`, P.ink, BOLD, 2);
  cells.text(r.x + 4, y++, clip(`exit ${f.exit ?? "on a signal"}${f.cmd ? ` from ${f.cmd}` : ""}`, r.w - 4), P.inkQuiet, undefined, 0, hold);
  y++;
  if (f.fix) {
    cells.text(r.x, y++, "To fix it, run:", P.inkSoft);
    cells.text(r.x + 2, y++, f.fix, P.ink, undefined, BOLD, { hold: true, maxX: r.x + r.w });
  } else cells.text(r.x, y++, "The output below says why.", P.inkSoft);
  y++;
  const bottom = r.y + r.h;
  // The failure already says what happened, so its question shows only the choices.
  const askH = m.ask ? Math.min(3, m.ask.choices?.length || 1) + 1 : 0;
  if (bottom - askH - y >= 3) tape(cells, { x: r.x, y, w: r.w, h: bottom - askH - y }, s.n, v);
  if (m.ask) askBlock(cells, r, bottom - askH + 1, v, askH - 1, false);
  else hints(cells, v, [...(f.log ? [["l", "full log"]] : []), ["o", "all output"], ["q", "quit"]]);
}

/** The output, as printed: each command in bold, then its lines, newest at the bottom. */
function tape(cells, r, n, v) {
  const { m, P } = v;
  const t = m.tape.get(n);
  if (!t) {
    cells.text(r.x, r.y, "Nothing printed yet.", P.inkQuiet, undefined, ITALIC);
    return;
  }
  if (v.tier !== "e") cells.rect(r.x - 1, r.y, r.w + 2, r.h, P.paperShade);
  const w = r.w;
  // Each command line with the lines it printed, in the order they came; enough to fill the panel after wrapping.
  const lines = t.lines.slice(-r.h * 3);
  const from = lines[0]?.at ?? -Infinity;
  const items = lines.map((l) => ({ at: l.at, k: 1, l }));
  t.cmds.forEach((c, i) => {
    if (c.at >= from || i === 0) items.push({ at: c.at, k: 0, c });
    if (c.exit !== undefined && c.endAt !== undefined && c.endAt >= from) items.push({ at: c.endAt, k: 2, c });
  });
  items.sort((a, b) => a.at - b.at || a.k - b.k);
  const rows = [];
  for (const it of items) {
    if (it.k === 0) rows.push({ text: `$ ${it.c.cmd}`, at: BOLD });
    else if (it.k === 2) rows.push({ text: `exit ${it.c.exit ?? "on a signal"} · ${sec(it.c.ms ?? 0)}`, quiet: true });
    else wrapHard(it.l.text, w).forEach((part, i) => rows.push({ text: part, cont: i > 0 }));
  }
  const shown = rows.slice(-r.h);
  while (shown[0]?.cont) shown.shift(); // never start on the tail of a cut line
  shown.forEach((row, i) => {
    const y = r.y + i + (r.h - shown.length);
    if (row.quiet) cells.text(r.x, y, row.text, P.inkQuiet, undefined, 0, { maxX: r.x + w });
    else cells.text(r.x, y, row.text, P.ink, undefined, row.at ?? 0, { hold: true, maxX: r.x + w });
  });
}

/** o: the whole output of the step up, across the screen. On the run sheet, every command the run will make. */
function tapeScreen(cells, r, v) {
  const { m, P, L } = v;
  const full = { x: L.margin, y: 3, w: cells.w - L.margin * 2, h: L.hintY - 4 };
  if (baseScreen(m) === "sheet") {
    cells.text(full.x, full.y, "Every command the run will make", P.ink, undefined, BOLD);
    let y = full.y + 2;
    for (const row of m.sheet?.steps ?? []) {
      if (row.state === "done" || row.state === "skip" || !row.cmds?.length) continue;
      for (const c of row.cmds) for (const part of wrapHard(`${row.name.padEnd(9)}${c}`, full.w)) {
        if (y >= full.y + full.h) break;
        cells.text(full.x, y++, part, P.ink, undefined, 0, hold);
      }
    }
  } else {
    const s = stepUp(m) ?? m.steps.find((x) => x.n === m.current) ?? m.steps[0];
    cells.text(full.x, full.y, `${s.name} output`, P.ink, undefined, BOLD);
    tape(cells, { ...full, y: full.y + 2, h: full.h - 2 }, s.n, v);
  }
  hints(cells, v, [["o", "closes"], ...(m.failure?.log ? [["l", "full log"]] : [])]);
}

/** Step 1: each tool and its version as it's found, three to a row. */
function checks(cells, r, v) {
  const { m, P } = v;
  const s = m.steps.find((x) => x.name === "checks") ?? m.steps[0];
  let y = r.y + title(cells, r, "checks", v);
  if (m.ask) return askBlock(cells, r, y, v);
  y += para(cells, r.x, y, r.w, stepSentence(s, kitchenOf(m)), P.ink) + 1;
  const probes = m.probes.length ? m.probes : DEFAULT_PROBES.map((tool) => ({ tool, exit: undefined, version: "" }));
  const per = r.w >= 66 ? 3 : 2;
  const cw = Math.floor(r.w / per);
  const e = v.tier === "e";
  probes.forEach((p, i) => {
    const x = r.x + (i % per) * cw, yy = y + Math.floor(i / per);
    if (yy >= r.y + r.h) return;
    const state = p.exit === undefined ? "checking" : p.old ? "too old" : p.exit === 0 ? "found" : "missing";
    if (state === "checking") { cells.text(x + 2, yy, p.tool, P.inkFaint); return; }
    if (state === "found") {
      cells.text(x, yy, "✓", P.inkSoft);
      const after = cells.text(x + 2, yy, p.tool, P.ink, undefined, 0, hold);
      if (p.version) cells.text(after + 1, yy, clip(p.version, cw - (after + 2 - x)), P.inkQuiet, undefined, 0, hold);
      return;
    }
    const after = cells.text(x + 2, yy, p.tool, P.ink, undefined, BOLD, hold);
    cells.text(after + 1, yy, ` ${state} `, P.onPastel, e ? undefined : state === "missing" ? P.rose : P.apricot, e ? REVERSE : 0, hold);
  });
  y += Math.ceil(probes.length / per) + 1;
  stepNotes(cells, r, y, s.n, v);
  hints(cells, v, [["?", "keys"]]);
}

/** Before anything is written: what the run will do, and the one choice to start it. */
function sheet(cells, r, v) {
  const { m, P } = v;
  let y = r.y + title(cells, r, "ready", v);
  const c = tally(m);
  const run = c.todo + c.update;
  const where = kitchenOf(m) ?? "your kitchen";
  const said = m.dryRun ? `A dry run of ${run} steps in ${where}. Nothing is written.` : `Prep will run ${run} steps in ${where}. Nothing is written until you say so.`;
  y += para(cells, r.x, y, r.w, said, P.ink) + 1;
  const askH = m.ask ? askRows(m.ask, r.w) + 1 : 0;
  const rows = (m.sheet?.steps ?? m.steps).filter((row) => row.n >= 4);
  const room = r.y + r.h - askH - y;
  const nameW = Math.max(...rows.map((row) => strWidth(row.name ?? ""))) + 3;
  rows.slice(0, Math.max(0, room)).forEach((row, i) => {
    const s = m.steps.find((x) => x.n === row.n) ?? row;
    const skip = s.state === "skip" || s.state === "done";
    cells.text(r.x, y + i, row.name, skip ? P.inkFaint : P.ink, undefined, 0, hold);
    const what = s.state === "skip" ? `skipped: ${row.why || s.why || "not needed"}` : s.state === "done" ? "already done"
      : `${row.writes && row.writes !== "nothing" ? `writes ${row.writes}` : "writes nothing"}${row.network ? " · uses the network" : ""}`;
    cells.text(r.x + nameW, y + i, clip(what, r.w - nameW), skip ? P.inkFaint : P.inkQuiet, undefined, 0, hold);
  });
  if (m.ask) askBlock(cells, r, r.y + r.h - askH + 1, v, askH - 1);
  else hints(cells, v, [["o", "commands"], ["?", "keys"]]);
}

export const LOGO = "PREP";
export const LOGO_W = faceWidth(LOGO, 2);

/** The PREP logo in steel, 5 rows. */
export function logoBlock(cells, x, y, v, opts = {}) {
  const colours = v.tier === "e" ? Array(10).fill(v.P.ink) : steel(v.P, 10);
  drawFace(cells, LOGO, x, y, { scale: 2, wide: 2, colours, foot: v.tier === "e" ? 0 : v.P.inkQuiet, ...opts });
  return faceRows(2);
}

/** The display's address, as dash printed it. */
function displayUrl(m) {
  for (const t of m.tape.values()) for (const l of t.lines) {
    const u = l.text.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\S*/);
    if (u) return u[0];
  }
  return null;
}

/** The finish: the logo draws in, ready for service, where the display is, and the ticker runs again. */
function finish(cells, v, lines, keys) {
  const { m, P, L } = v;
  const x = L.margin;
  let y = L.small ? 2 : Math.max(3, Math.floor(cells.h * 0.2));
  v.ui.finishFrom ??= v.ms; // the finish's motion starts from its first frame
  const k = v.calm ? 1 : Math.min(1, (v.ms - v.ui.finishFrom) / 700);
  const side = x + LOGO_W + 4;
  const kitchen = kitchenOf(m);
  const head = [["READY FOR SERVICE", P.ink, BOLD], [`${kitchen ?? "your kitchen"}${m.chef ? ` · chef ${m.chef}` : ""}`, P.inkSoft, ITALIC], [clip(versionLabel(m.version), cells.w - L.margin - side), P.inkQuiet, 0]];
  if (nothingRan(m)) head[0][0] = "ALREADY PLATED";
  if (side + 20 < cells.w - L.margin) {
    logoBlock(cells, x, y, v, { reveal: (px) => px < k * faceWidth(LOGO) });
    head.forEach(([t, c, at], i) => cells.text(side, y + 1 + i, t, c, undefined, at, { hold: true, maxX: cells.w - L.margin }));
    y += faceRows(2) + 2;
  } else {
    head.forEach(([t, c, at], i) => cells.text(x, y + i, t, c, undefined, at, { hold: true, maxX: cells.w - L.margin }));
    y += head.length + 1;
  }
  const w = Math.min(cells.w - L.margin * 2, 72);
  for (const [text, colour, at] of lines) {
    if (!text) { y++; continue; }
    if (text.startsWith("http")) {
      const after = cells.text(x, y, "The display answers on ", P.ink);
      cells.text(after, y++, text, P.ink, undefined, BOLD | (v.tier === "e" ? 0 : UNDERLINE), hold);
      continue;
    }
    y += para(cells, x, y, w, text, colour, at);
  }
  const tickerY = L.scrollY;
  hints(cells, v, keys, tickerY - 2);
  tickerRow(cells, v, tickerY);
}

function notes(cells, r, v) {
  const { m, P } = v;
  const ran = m.steps.filter((s) => s.n >= 4 && s.state === "done").map((s) => s.name);
  const skipped = m.steps.filter((s) => s.n >= 4 && s.state === "skip").map((s) => s.name);
  const url = displayUrl(m);
  const keyMade = m.steps.some((s) => s.name === "key" && s.state === "done");
  finish(cells, v, [
    ...(url ? [[url]] : []),
    [finishedLine(ran, skipped, m.end?.at ?? v.elapsed), P.inkSoft, 0],
    ...(keyMade ? [["", 0, 0], ["npm filled its cache in ~/.npm, and the first dash start added a Keychain item. Both are yours.", P.inkQuiet, 0]] : []),
  ], [["o", "open the display"], ...(m.end?.run ? [["u", "undo this run"]] : []), ["a", "about"], ["q", "quit"]]);
}

function plated(cells, r, v) {
  const { m, P } = v;
  finish(cells, v, [[`Nothing to do. ${kitchenOf(m) ?? "This kitchen"} already has jstack ${m.version ?? "at this version"}.`, P.inkSoft, 0]],
    [["o", "open the display"], ["q", "quit"]]);
}

/** The ticker, on the finish only: it starts from the right edge when the run ends. */
function tickerRow(cells, v, y) {
  const { P, L, m, ticker } = v;
  const rows = L.small || v.calm ? 1 : L.scrollRows;
  const pos = (Math.max(0, v.ms - v.ui.finishFrom) * (v.calm ? 4 : 6)) / 1000;
  const extras = { rundownText: closing({ kitchen: kitchenOf(m), version: m.version }) };
  const { text, first } = ticker.window(m, pos, cells.w - 2, { calm: v.calm, extras });
  const pastels = [P.rose, P.apricot, P.lemon, P.mint, P.sky, P.lilac];
  const colourAt = (i) => (v.tier === "e" || P.paperName === "day" ? P.ink : pastels[Math.floor((first + i) / 4) % 6]);
  waveText(cells, y, 1, cells.w - 2, text, 0, first * 0.12 + v.ms / 500, { rows, colourAt });
}

function about(cells, r, v) {
  const { P, m } = v;
  let y = r.y + title(cells, r, "about", v);
  const body = [
    ...wrap(sentenceCase(rundown({ version: m.version, kitchen: kitchenOf(m), toGo: tally(m).todo + tally(m).update, others: v.others ?? [] })), r.w),
    "",
    "Tunes and stings: written for prep, CC BY 4.0 (prep's sound/CREDITS.md).",
    "Paper, ink and type: the Sketchbook, packages/design. Chipolata: jstack/mascot.",
    `Tier ${v.tier.toUpperCase()} · ${P.paperName} paper · ${process.env.TERM ?? "TERM unset"} · motion ${v.calm ? "calm" : "live"}`,
  ];
  for (const line of body.slice(0, r.y + r.h - y)) cells.text(r.x, y++, line, line === body.at(-1) ? P.inkQuiet : P.ink, undefined, 0, { maxX: r.x + r.w });
  hints(cells, v, [["any key", "goes back"]]);
}

/** The keys, on ?: every action and its key. c and m work from here. */
function keys(cells, r, v) {
  const { P, ui, m } = v;
  let y = r.y + title(cells, r, "keys", v);
  const on = (b) => (b ? "on" : "off");
  const rows = [
    ["o", "output", "shows or hides"],
    ["l", "full log", m.failure?.log ? "" : "after a failure"],
    ["c", "calm", on(v.calm)],
    ["m", "sound", ui.sound],
    ["u", "undo the last run", "at the end"],
    ["a", "about", ""],
    ["q", "quit", ""],
  ];
  for (const [k, what, state] of rows) {
    cells.text(r.x, y, k, P.ink, undefined, BOLD);
    cells.text(r.x + 4, y, what, P.ink);
    if (state) cells.text(r.x + 24, y, state, P.inkQuiet);
    y++;
  }
  y++;
  cells.text(r.x, y++, `dry run ${on(m.dryRun)} · offline ${on(v.flags?.offline)}`, P.inkQuiet);
  hints(cells, v, [["Esc", "goes back"]]);
}

const SCREENS = { checks, sheet, step: stepScreen, tape: tapeScreen, notes, plated, about, keys };

// ─── text helpers ──────────────────────────────────────────────────────────────────────────────────────────────

/** Word wrap for prose. */
export function wrap(text, width) {
  if (width <= 0) return [];
  const out = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const word of para.split(/ +/)) {
      if (!line) line = word;
      else if (strWidth(line) + 1 + strWidth(word) <= width) line += ` ${word}`;
      else { out.push(line); line = word; }
      while (strWidth(line) > width) { out.push([...line].slice(0, width).join("")); line = [...line].slice(width).join(""); }
    }
    out.push(line);
  }
  return out;
}

/** Hard wrap for output: every character kept, cut at the width. */
export function wrapHard(text, width) {
  if (strWidth(text) <= width) return [text];
  const out = [];
  let line = "", w = 0;
  for (const ch of text) {
    const cw = strWidth(ch);
    if (w + cw > width) { out.push(line); line = ""; w = 0; }
    line += ch;
    w += cw;
  }
  if (line) out.push(line);
  return out;
}
