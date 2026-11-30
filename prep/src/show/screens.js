// The frame every screen shares (plan §5) and each screen (§7). One pure function, render(cells, view): the same
// view draws the same frame, so tests can step a fake clock through it.
import { BOLD, ITALIC, REVERSE, strWidth } from "./cells.js";
import { DOG_H, drawPose, poseFor } from "./chipolata.js";
import { steel, drawFace, faceRows, faceWidth } from "./face.js";
import { arrow, boilSeed, box, brailleDots, ticketRail, waveText, grid, rnd, roughLine, shimmer, STATE_GLYPH, eightySix } from "./fx.js";
import { dogPhase, everythingDone, tally } from "./model.js";
import { mix, tierHasDog } from "./palette.js";
import { rundown, runningLine, THANKS, versionLabel } from "./words.js";

export const GATES = ["REPO-ONLY PATHS", "SCOPED SEARCHES", "NO SCRATCH SCRIPTS", "NO IN-PLACE EDITS",
  "ARCHIVE NOT DELETE", "NO PAID ROUTE", "NO NEW TELEMETRY", "STATUS CLAIMS"];
const DEFAULT_PROBES = ["git", "node", "npm", "python3", "jq", "bash", "system", "macos", "user"];

/** Where everything goes at a size. Under 100x30 the gutter folds into a note row and there's no dog. */
export function layout(w, h, tier) {
  const small = w < 100 || h < 30;
  const dog = !small && tierHasDog(tier);
  const gutter = small ? 0 : dog ? 36 : 14;
  const scrollRows = small ? 1 : 2;
  const scrollY = h - scrollRows;
  const noteY = small ? scrollY - 1 : -1;
  const groundY = (small ? noteY : scrollY) - 1;
  const cx = gutter ? gutter + 2 : 1;
  return { small, dog, gutter, scrollRows, scrollY, noteY, groundY, content: { x: cx, y: 3, w: w - cx - 1, h: groundY - 3 } };
}

const hold = { hold: true };

/** Draws one whole frame. */
export function render(cells, v) {
  const { P } = v;
  cells.clear(P.paper, P.ink);
  if (v.tier !== "e") grid(cells, P);
  const L = layout(cells.w, cells.h, v.tier);
  v.L = L;
  header(cells, v);
  ticketRail(cells, 1, 1, cells.w - 2, bandSteps(v.m), { P, tier: v.tier, row: v.row, calm: v.calm });
  const screen = pickScreen(v);
  v.screen = screen;
  SCREENS[screen](cells, L.content, v);
  gutter(cells, v);
  ground(cells, v);
  tickerRow(cells, v);
  return screen;
}

function bandSteps(m) {
  return m.steps.map((s) => ({ ...s }));
}

/** Which screen is up. */
export function pickScreen(v) {
  const { m, ui } = v;
  if (ui.overlay) return ui.overlay;
  if (m.end && m.end.exit === 0) return nothingRan(m) ? "plated" : "notes";
  if (m.failure || m.stopped) return "step";
  if (m.sheet && m.current <= 3 && (!m.ask || m.ask.n === undefined || m.ask.n >= 4 || /sheet|fire|run/i.test(m.ask.id))) return "sheet";
  const s = stepUp(m);
  if (!s) return "checks";
  if (s.name === "checks") return "checks";
  if (s.name === "key") return "key";
  return "step";
}

const nothingRan = (m) => everythingDone(m) && !m.steps.some((s) => s.n >= 4 && s.doneAt !== undefined);
/** The step whose screen is up: the one asking, else the one running. The card fills in as its questions are answered. */
const stepUp = (m) => m.steps.find((x) => x.n === (m.ask?.n ?? m.current));

// ─── the frame ─────────────────────────────────────────────────────────────────────────────────────────────────

function header(cells, v) {
  const { P, m } = v;
  const w = cells.w;
  const seed = boilSeed(1, { ms: v.ms, calm: v.calm });
  for (let x = 1; x < w - 1; x++) cells.put(x, 0, (rnd(seed, x) < 0.05 ? "╌" : "─").codePointAt(0), P.inkFaint);
  cells.put(0, 0, 0x256d, P.inkFaint);
  cells.put(w - 1, 0, 0x256e, P.inkFaint);
  const s = m.steps.find((x) => x.n === m.current);
  const right = ` ${s ? `step ${s.n} of ${m.steps.length} · ` : ""}${mmss(v.elapsed)} · ♪ ${v.ui.sound} `;
  const rx = w - 1 - strWidth(right);
  // PREP, with its sheen once a bar of the tune (1.92 s).
  let x = 2;
  cells.put(1, 0, 32, P.ink);
  const sheen = v.calm || v.tier === "e" ? -1 : Math.floor(((v.ms % 1920) / 1920) * 12);
  for (const [i, ch] of [..."PREP"].entries()) {
    const lit = sheen >= 0 && Math.abs(sheen - i) < 1 ? mix(P.neon.white, P.ink, 0.2) : P.ink;
    cells.put(x++, 0, ch.codePointAt(0), lit, undefined, BOLD);
  }
  const kitchen = m.kitchen ?? (m.repo ? m.repo.split("/").pop() : null);
  let rel = versionLabel(m.version);
  const room = rx - x - 4 - (kitchen ? strWidth(kitchen) + 3 : 0);
  if (strWidth(rel) > room) rel = room > 8 ? `${rel.slice(0, room - 1)}…` : "";
  if (rel) x = cells.text(x, 0, ` ▸ ${rel}`, P.inkSoft, undefined, 0, hold);
  if (kitchen && x + strWidth(kitchen) + 4 < rx) x = cells.text(x, 0, ` ▸ ${kitchen} `, P.ink, undefined, 0, hold);
  else cells.put(x, 0, 32, P.ink);
  cells.text(rx, 0, right, P.inkQuiet); // the clock ticks: not a held cell
}

const mmss = (ms) => `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const sec = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);

/** The gutter's hand notes: what's running, how long it's been quiet, who's needed. Arrows draw to the line meant. */
function gutter(cells, v) {
  const { P, m, L } = v;
  const notes = gutterNotes(v);
  if (L.small) {
    if (L.noteY >= 0) cells.text(1, L.noteY, notes.map((n) => n.text).join(" · "), P.inkSoft, undefined, ITALIC, { maxX: cells.w - 1 });
    return;
  }
  for (let y = 2; y < L.groundY; y++) cells.put(L.gutter, y, 0x2502, P.inkFaint);
  let y = 4;
  const maxY = L.dog ? L.groundY - DOG_H - 3 : L.groundY - 1;
  for (const n of notes) {
    for (const line of wrap(n.text, L.gutter - 3)) {
      if (y >= maxY) break;
      cells.text(2, y, line, n.colour ?? P.inkSoft, undefined, ITALIC);
      y++;
    }
    if (n.to !== undefined && y < maxY && v.tier !== "e") {
      // A short braille arrow under the note, pointing the way of the line it means.
      const reach = v.calm ? 1 : Math.min(1, (v.ms - (n.since ?? 0)) / 400);
      const dy = n.to > y + 1 ? 1 : n.to < y ? -1 : 0;
      arrow(cells, 3, y, 12, y + dy, P.inkSoft, n.text.length * 7 + n.to, reach);
      y += 2;
    }
    y++;
  }
  // The nib, idle: one doodle stroke every 4 s in the gutter's free space.
  if (y + 3 < maxY && v.tier !== "e") doodle(cells, 2, y + 1, L.gutter - 4, Math.min(4, maxY - y - 2), v);
  if (L.dog) {
    const phase = dogPhase(m, { now: v.now, lastKeyAt: v.ui.lastKeyAt });
    drawPose(cells, poseFor(phase, { row: v.row, calm: v.calm }), 2, L.groundY - DOG_H);
  }
}

function gutterNotes(v) {
  const { m, P } = v;
  const out = [];
  const s = m.steps.find((x) => x.n === m.current);
  const t = s ? m.tape.get(s.n) : null;
  const live = t?.cmds.findLast((c) => c.exit === undefined);
  if (m.failure) {
    out.push({ text: `exit ${m.failure.exit ?? "on a signal"}`, colour: P.inkSoft, to: v.failY, since: v.failSince });
    if (m.failure.log) out.push({ text: `log: ${m.failure.log.split("/").slice(-2).join("/")}` });
  } else if (m.stopped) {
    out.push({ text: `stopped by you at ${m.stopped.time}` });
  }
  if (v.ui.quitArmed) out.push({ text: "a command is running: q again stops it", colour: P.ink });
  if (m.ask) out.push({ text: "needs you", colour: P.ink, to: v.askY, since: v.askSince });
  if (live && s?.state === "running") {
    if (live.pid) out.push({ text: `pid ${live.pid}` });
    out.push({ text: `running ${sec(Math.max(0, v.now - (live.at ?? v.now)))}` });
    const lastLine = t.lines.at(-1)?.at ?? live.at ?? v.now;
    const quiet = Math.max(0, v.now - lastLine);
    if (quiet >= 20000) out.push({ text: `quiet ${Math.floor(quiet / 1000)} s` });
  }
  for (const n of m.notes.filter((x) => x.n === undefined || x.n === m.current).slice(-3)) {
    out.push({ text: n.text, colour: n.level === "warn" ? P.ink : P.inkSoft });
  }
  return out;
}

function doodle(cells, x, y, w, h, v) {
  const k = Math.floor(v.ms / 4000);
  const P = v.P;
  for (let i = Math.max(0, k - 2); i <= k; i++) {
    const sx = x * 2 + Math.floor(rnd(i, 1) * (w * 2 - 8)), sy = y * 4 + Math.floor(rnd(i, 2) * (h * 4 - 4));
    const ex = sx + 4 + Math.floor(rnd(i, 3) * 8), ey = sy + Math.floor((rnd(i, 4) - 0.5) * 6);
    const upTo = i === k && !v.calm ? Math.min(1, (v.ms % 4000) / 600) : 1;
    const dots = roughLine(sx, sy, ex, Math.max(y * 4, Math.min((y + h) * 4 - 1, ey)), i, upTo);
    brailleDots(cells, dots, i === k ? P.inkQuiet : P.inkFaint);
    if (i === k && upTo < 1) {
      const head = dots[Math.floor(dots.length / 2) - 1] ?? dots.at(-1);
      if (head) cells.fx(Math.floor(head[0] / 2) + 1, Math.floor(head[1] / 4), 0x270e, P.ink, undefined);
    }
  }
}

/** The ground: scrolls one cell per line of output, so a quiet command stops it. */
function ground(cells, v) {
  const { P, L, m } = v;
  for (let x = 0; x < cells.w; x++) {
    const tex = (x + m.lines) % 12 === 0 ? 0x256a : 0x2550;
    cells.put(x, L.groundY, tex, P.inkFaint);
  }
  if (L.gutter) cells.put(L.gutter, L.groundY, 0x2567, P.inkFaint);
}

function tickerRow(cells, v) {
  const { P, L, m, ticker } = v;
  const rows = L.small || v.calm ? 1 : L.scrollRows;
  const extras = { rundownText: rundown(textSlots(v)), running: runningLine(m) };
  const { text, first } = ticker.window(m, v.scrollPos, cells.w - 2, { calm: v.calm, extras });
  const pastels = [P.rose, P.apricot, P.lemon, P.mint, P.sky, P.lilac];
  const colourAt = (i) => (v.tier === "e" || P.paperName === "day" ? P.ink : pastels[Math.floor((first + i) / 4) % 6]);
  cells.rect(0, L.scrollY, cells.w, L.scrollRows, P.paper);
  waveText(cells, L.scrollY, 1, cells.w - 2, text, 0, first * 0.12 + v.ms / 500, { rows, colourAt });
}

export function textSlots(v) {
  const { m } = v;
  const c = tally(m);
  return { version: m.version, kitchen: m.kitchen ?? m.repo?.split("/").pop(), toGo: c.todo + c.update, others: v.others ?? [] };
}

// ─── screens ───────────────────────────────────────────────────────────────────────────────────────────────────

/** A screen title in the display face, in pencil ink. Returns the rows used. */
function title(cells, r, word, v) {
  if (v.tier === "e" || r.h < 10) {
    cells.text(r.x, r.y, word.toUpperCase(), v.P.ink, undefined, BOLD, hold);
    return 2;
  }
  const scale = 1;
  const ink = Array(5).fill(v.P.ink);
  drawFace(cells, word.toUpperCase().slice(0, Math.floor(r.w / 6)), r.x, r.y, { scale, colours: ink });
  return faceRows(scale) + 1;
}

function stepScreen(cells, r, v) {
  const { m } = v;
  const s = stepUp(m) ?? m.steps[0];
  let y = r.y + title(cells, r, s.title, v);
  const rest = () => ({ x: r.x, y, w: r.w, h: r.y + r.h - y });
  if (s.name === "kitchen" || s.name === "checkout") y += record(cells, rest(), s, v);
  if (s.name === "sync" && s.state === "done") y += docket(cells, rest(), s, v);
  if (s.name === "gates" && s.state === "done") y += stamps(cells, rest(), s, v);
  if (s.name === "card") y += card(cells, rest(), v);
  let bottom = r.y + r.h;
  if (m.ask) {
    const h = askHeight(m.ask, r);
    bottom -= h;
    askPanel(cells, { x: r.x, y: bottom, w: r.w, h }, v);
  }
  if (m.failure || m.stopped) {
    const fh = Math.min(6, Math.max(4, bottom - y - 2));
    bottom -= fh;
    failPanel(cells, { x: r.x, y: bottom, w: r.w, h: fh }, v);
  }
  if (bottom - y >= 2) tape(cells, { x: r.x, y, w: r.w, h: bottom - y }, s.n, v);
}

/** The checkout and the kitchen as records on the deck: each command, its result and its first line. */
function record(cells, r, s, v) {
  const { m, P } = v;
  const t = m.tape.get(s.n);
  const rows = [];
  if (s.name === "checkout" && m.oct) rows.push(["path", m.oct, P.ink]);
  if (s.name === "kitchen" && m.repo) rows.push(["repo", m.repo, P.ink]);
  for (const c of t?.cmds ?? []) {
    const first = t.lines.find((l) => l.at >= c.at)?.text ?? "";
    const g = c.exit === undefined ? "…" : c.exit === 0 ? "✓" : "✗";
    rows.push([g, `${c.cmd}${first ? `  → ${first}` : ""}`, P.ink]);
  }
  for (const n of m.notes.filter((x) => x.n === s.n)) rows.push([n.level === "warn" ? "!" : "·", n.text, P.ink]);
  if (!rows.length) return 0;
  const h = Math.min(rows.length + 2, Math.max(3, Math.floor(r.h / 2)));
  box(cells, r.x, r.y, r.w - 1, h, P.inkQuiet, { seed: boilSeed(3, v), shadow: v.tier !== "e", ground: P.paper, P });
  rows.slice(-(h - 2)).forEach(([k, val, colour], i) => {
    const warn = k === "!";
    const kx = cells.text(r.x + 2, r.y + 1 + i, k.padEnd(5), warn ? P.onPastel : P.inkQuiet, warn && v.tier !== "e" ? P.apricot : undefined, warn && v.tier === "e" ? REVERSE : 0);
    cells.text(kx + 1, r.y + 1 + i, val, colour, undefined, 0, { hold: true, maxX: r.x + r.w - 3 });
  });
  return h + 1;
}

/** The tape: the command line in bold at the top, then every line exactly as printed, newest at the bottom. */
function tape(cells, r, n, v) {
  const { m, P } = v;
  const t = m.tape.get(n);
  if (!t) {
    cells.text(r.x, r.y, m.steps.find((s) => s.n === n)?.state === "todo" ? "waiting for its turn" : "", P.inkQuiet, undefined, ITALIC);
    return;
  }
  if (v.tier !== "e") cells.rect(r.x, r.y, r.w, r.h, P.paperShade); // the tape's ground
  const live = t.cmds.at(-1);
  if (live) cells.text(r.x, r.y, `$ ${live.cmd}`, P.ink, undefined, BOLD, { hold: true, maxX: r.x + r.w });
  // Each command line with the lines it printed, in the order they came; enough to fill the panel after wrapping.
  const lines = t.lines.slice(-r.h * 3);
  const from = lines[0]?.at ?? -Infinity;
  const items = lines.map((l) => ({ at: l.at, k: 1, l }));
  t.cmds.forEach((c, i) => {
    if (c.at >= from || i === 0) items.push({ at: c.at, k: 0, c, first: i === 0 });
    if (c.exit !== undefined && c.endAt !== undefined && c.endAt >= from) items.push({ at: c.endAt, k: 2, c });
  });
  items.sort((a, b) => a.at - b.at || a.k - b.k);
  const rows = [];
  for (const it of items) {
    if (it.k === 0 && !(it.first && t.cmds.length === 1)) rows.push({ text: `$ ${it.c.cmd}`, at: BOLD });
    else if (it.k === 2) rows.push({ text: `└ exit ${it.c.exit ?? "on a signal"} · ${sec(it.c.ms ?? 0)}`, quiet: true });
    else if (it.k === 1) for (const part of wrapHard(it.l.text, r.w)) rows.push({ text: part });
  }
  const room = r.h - 1;
  const shown = rows.slice(-room);
  shown.forEach((row, i) => {
    const y = r.y + 1 + i + (room - shown.length);
    if (row.quiet) cells.text(r.x, y, row.text, P.inkQuiet, undefined, 0, { maxX: r.x + r.w });
    else cells.text(r.x, y, row.text, P.ink, undefined, row.at ?? 0, { hold: true, maxX: r.x + r.w });
  });
  // The nib flourish on the newest line, for half a second.
  const newest = t.lines.at(-1);
  if (newest && !v.calm && v.now - newest.at < 500 && shown.length) {
    const last = shown.at(-1);
    cells.fx(r.x + Math.min(r.w - 1, strWidth(last.text) + 1), r.y + r.h - 1, 0x270e, P.inkQuiet, undefined);
  }
}

function failPanel(cells, r, v) {
  const { m, P } = v;
  const f = m.failure;
  const failed = !!f;
  const seed = boilSeed(4, { ms: v.ms, calm: v.calm, failed });
  box(cells, r.x, r.y, r.w - 1, r.h, failed ? P.rose : P.inkQuiet, { seed, dashed: failed, ground: P.paper, P });
  v.failY = r.y + 1;
  if (f) {
    const head = `✗ exit ${f.exit ?? "on a signal"} · ${f.cmd ?? ""}`;
    const night = P.paperName !== "day";
    cells.text(r.x + 2, r.y + 1, head, night ? P.rose : P.onPastel, night || v.tier === "e" ? undefined : P.rose, BOLD, { hold: true, maxX: r.x + r.w - 3 });
    let y = r.y + 2;
    if (f.message && y < r.y + r.h - 1) cells.text(r.x + 2, y++, f.message, P.ink, undefined, 0, { hold: true, maxX: r.x + r.w - 3 });
    if (f.fix && y < r.y + r.h - 1) cells.text(r.x + 2, y++, `fix: ${f.fix}`, P.ink, undefined, 0, { hold: true, maxX: r.x + r.w - 3 });
    if (y < r.y + r.h - 1) cells.text(r.x + 2, y, keysFor(v), P.inkSoft, undefined, 0, { maxX: r.x + r.w - 3 });
    // The 86 burst plays once, for a second, over the border and never the text.
    const t = (v.ms - (v.failSince ?? v.ms)) / 1000;
    if (!v.calm && t < 1) eightySix(cells, r.x, r.y, r.w - 1, r.h, t, P, f.n ?? 7);
  } else if (m.stopped) {
    cells.text(r.x + 2, r.y + 1, `stopped by you at ${m.stopped.time}`, P.ink, undefined, BOLD, hold);
    cells.text(r.x + 2, r.y + 2, "the next prep picks up from here", P.inkSoft, undefined, ITALIC);
  }
}

function keysFor(v) {
  const keys = [];
  if (v.m.ask) for (const c of v.m.ask.choices ?? []) keys.push(`[${hotkey(c)}] ${c.label}`);
  if (v.m.failure?.log) keys.push("[l] full log");
  keys.push("[q] quit");
  return keys.join("   ");
}

/** The key for a choice: its own `key`, a one-letter value, or the first letter of its label. */
export function hotkey(c) {
  if (c.key) return c.key;
  if (typeof c.value === "string" && c.value.length === 1) return c.value;
  return String(c.label ?? c.value).trim()[0]?.toLowerCase() ?? "?";
}

function askHeight(ask, r) {
  const q = Math.min(2, wrap(ask.text ?? ask.id, r.w - 6).length);
  const body = ask.choices?.length ?? 2;
  return Math.min(q + body + 3, Math.max(6, Math.floor(r.h / 2)));
}

/** A question: the chef's choices in lilac, the default marked, the keys under it. */
function askPanel(cells, r, v) {
  const { m, P } = v;
  const a = m.ask;
  v.askY = r.y + 1;
  box(cells, r.x, r.y, r.w - 1, r.h, P.lilac, { seed: boilSeed(5, v), shadow: v.tier !== "e", ground: P.paper, P });
  const q = wrap(a.text ?? a.id, r.w - 6).slice(0, 2);
  q.forEach((line, i) => cells.text(r.x + 2, r.y + 1 + i, line, P.ink, undefined, BOLD, { hold: true, maxX: r.x + r.w - 3 }));
  const top = r.y + 1 + q.length;
  const inner = r.h - 3 - q.length;
  if (a.choices?.length) {
    const from = Math.max(0, Math.min(a.pick - inner + 1, a.choices.length - inner));
    a.choices.slice(from, from + inner).forEach((c, k) => {
      const i = from + k;
      const on = i === a.pick;
      const label = `${on ? "▸" : " "} ${i < 9 ? i + 1 : " "}  ${c.label ?? String(c.value)}${c.value === a.default ? "  (default)" : ""}`;
      const y = top + k;
      if (on && v.tier !== "e") cells.rect(r.x + 1, y, r.w - 3, 1, P.lilac);
      cells.text(r.x + 2, y, label, on ? (v.tier === "e" ? P.ink : P.onPastel) : P.ink, on && v.tier !== "e" ? P.lilac : undefined, on && v.tier === "e" ? REVERSE : 0, { hold: true, maxX: r.x + r.w - 3 });
    });
    const hint = a.free ? (a.typed ? `> ${a.typed}` : "[Enter] take   [↑↓] or [1-9] pick   or type a path") : "[Enter] take   [↑↓] or [1-9] pick";
    cells.text(r.x + 2, r.y + r.h - 2, hint + (m.failure?.log ? "   [l] full log" : ""), a.typed ? P.ink : P.inkSoft, undefined, 0, { hold: !!a.typed, maxX: r.x + r.w - 3 });
  } else {
    const shown = `> ${a.typed || ""}`;
    cells.text(r.x + 2, top, shown, P.ink, undefined, 0, { hold: true, maxX: r.x + r.w - 3 });
    if (Math.floor(v.ms / 500) % 2 === 0 || v.calm) cells.fx(r.x + 2 + strWidth(shown), top, 0x258f, P.ink, undefined);
    if (!a.typed && a.default !== undefined && top + 1 < r.y + r.h - 2) cells.text(r.x + 2, top + 1, `Enter takes ${a.default}`, P.inkSoft, undefined, ITALIC);
    cells.text(r.x + 2, r.y + r.h - 2, "[Enter] take   [Esc] clear", P.inkSoft, undefined, 0, { maxX: r.x + r.w - 3 });
  }
}

/** Step 1: a column per tool, sky while checking, mint found, rose missing, the word always. */
function checks(cells, r, v) {
  const { m, P } = v;
  const y = r.y + title(cells, r, "checks", v);
  const probes = m.probes.length ? m.probes : DEFAULT_PROBES.map((tool) => ({ tool, exit: undefined, version: "" }));
  const n = probes.length;
  const tw = Math.max(6, Math.floor((r.w + 1) / n) - 1);
  const base = r.y + r.h - (m.ask ? askHeight(m.ask, r) + 1 : 0) - (m.failure ? 6 : 0);
  if (m.ask) askPanel(cells, { x: r.x, y: base + 1, w: r.w, h: askHeight(m.ask, r) }, v);
  if (m.failure) failPanel(cells, { x: r.x, y: base, w: r.w, h: 6 }, v);
  const room = base - y - 1;
  probes.forEach((p, i) => {
    const x = r.x + i * (tw + 1);
    if (x + tw > r.x + r.w) return;
    const state = p.exit === undefined ? "checking" : p.old ? "too old" : p.exit === 0 ? "found" : "missing";
    const colour = state === "checking" ? P.sky : state === "found" ? P.mint : P.rose;
    const h = Math.max(4, Math.round(room * (0.45 + 0.5 * rnd(p.tool.length, p.tool.charCodeAt(0)))));
    const top = base - h;
    // The trace to the header, and a bright cell running up it when the probe returns.
    for (let ty = y; ty < top; ty++) cells.fx(x + Math.floor(tw / 2), ty, 0x2502, v.tier === "e" ? P.inkFaint : mix(P.lilac, P.paper, 0.35), undefined);
    if (p.doneAt !== undefined && v.tier !== "e") {
      const t = (v.now - p.doneAt) / 700;
      if (t >= 0 && t < 1 && !v.calm) {
        const py = Math.round(top - 1 - t * (top - 1 - y));
        cells.fx(x + Math.floor(tw / 2), py, 0x2503, mix(P.neon.white, P.neon.purple, t), undefined);
      }
    }
    for (let ty = top; ty < base; ty++) {
      const glass = v.tier === "e" ? P.paper : mix(colour, P.paper, ((ty - top) / h) * 0.55);
      for (let tx = 0; tx < tw; tx++) cells.put(x + tx, ty, v.tier === "e" ? (ty === top ? 0x2580 : 0x2591) : 32, P.ink, glass);
    }
    const word = state === "too old" ? "too old" : state;
    const on = v.tier === "e" ? P.ink : P.onPastel;
    const at = v.tier === "e" ? REVERSE : 0;
    cells.text(x, top, center(p.tool, tw), on, undefined, BOLD | at, { hold: true, maxX: x + tw });
    cells.text(x, top + 1, center(word, tw), on, undefined, at, { hold: true, maxX: x + tw });
    if (p.version) cells.text(x, top + 2, center(p.version, tw), on, undefined, at, { hold: true, maxX: x + tw });
  });
}

const center = (s, w) => {
  const k = strWidth(s);
  if (k >= w) return [...s].slice(0, w).join("");
  const l = Math.floor((w - k) / 2);
  return " ".repeat(l) + s + " ".repeat(w - k - l);
};

/** The run sheet (§7.4): one line per step, its state, the exact command, what it writes, ⇅ on the network. */
function sheet(cells, r, v) {
  const { m, P } = v;
  const c = tally(m);
  const run = c.todo + c.update;
  cells.text(r.x, r.y, `THE RUN SHEET · ${m.kitchen ?? m.repo?.split("/").pop() ?? "your kitchen"} · ${run} to run · ${c.done} done${m.dryRun ? " · dry run" : ""}`, P.ink, undefined, BOLD, hold);
  const askH = m.ask ? askHeight(m.ask, r) : 0;
  const rows = m.sheet?.steps ?? m.steps;
  const writesW = Math.min(26, Math.floor(r.w / 4));
  rows.forEach((row, i) => {
    const y = r.y + 2 + i;
    if (y >= r.y + r.h - askH - 1) return;
    const s = m.steps.find((x) => x.n === row.n) ?? row;
    const glyph = STATE_GLYPH[s.state] ?? "·";
    const tint = { done: P.mint, update: P.apricot, failed: P.rose, todo: P.paperShade, skip: P.paper }[s.state] ?? P.paperShade;
    const lead = ` ${glyph} ${String(row.n).padStart(2)} ${row.title ?? s.title}`.padEnd(14);
    const onTint = s.state === "todo" || s.state === "skip" ? P.ink : P.onPastel;
    cells.text(r.x, y, lead, v.tier === "e" ? P.ink : onTint, v.tier === "e" ? undefined : tint, s.state === "done" && v.tier === "e" ? REVERSE : 0, hold);
    const net = row.network ? "⇅ " : "  ";
    const cmd = s.state === "skip" ? `skipped: ${row.why || s.why || "not needed"}` : (row.cmds?.[0] ?? s.summary ?? "");
    const cx = cells.text(r.x + 15, y, net, P.inkSoft);
    const cmdMax = r.x + r.w - writesW - 2;
    const shown = strWidth(cmd) > cmdMax - cx ? `${[...cmd].slice(0, cmdMax - cx - 1).join("")}…` : cmd;
    cells.text(cx, y, shown, s.state === "skip" ? P.inkSoft : P.ink, undefined, 0, { hold: true, maxX: cmdMax });
    if (row.writes) cells.text(r.x + r.w - writesW, y, [...String(row.writes)].slice(0, writesW).join(""), P.inkQuiet, undefined, 0, { hold: true });
  });
  if (m.ask) askPanel(cells, { x: r.x, y: r.y + r.h - askH, w: r.w, h: askH }, v);
}

/** Step 4's envelope as a delivery docket: added, changed, removed, a row a frame, any key shows all. */
function docket(cells, r, s, v) {
  const { m, P } = v;
  const env = envelope(m.tape.get(s.n), "sync");
  if (!env?.data) return 0;
  const { added = [], changed = [], removed = [] } = env.data;
  const total = Math.max(added.length, changed.length, removed.length);
  const sweep = v.calm || v.ui.revealAll ? total : Math.floor((v.ms - (v.sweepSince ?? v.ms)) / 83) + 1;
  const h = Math.min(total + 2, Math.max(4, Math.floor(r.h * 0.6)));
  const cw = Math.floor((r.w - 6) / 3);
  cells.text(r.x, r.y, `done in ${sec(s.ms)}`, P.inkQuiet, undefined, ITALIC);
  ["ADDED", "CHANGED", "REMOVED"].forEach((k, i) => cells.text(r.x + 4 + i * cw, r.y + 1, k, P.ink, undefined, BOLD));
  const shown = Math.min(sweep, total);
  const first = Math.max(0, shown - (h - 2));
  for (let row = first; row < shown; row++) {
    const y = r.y + 2 + row - first;
    cells.text(r.x, y, String(row + 1).padStart(3), P.inkQuiet);
    [added, changed, removed].forEach((list, i) => {
      const f = list[row];
      cells.text(r.x + 4 + i * cw, y, f ?? "···", f ? P.ink : P.inkFaint, undefined, 0, { hold: !!f, maxX: r.x + 4 + (i + 1) * cw - 1 });
    });
    if (row === shown - 1 && shown < total) cells.rect(r.x, y, 3, 1, P.sky, 32, P.onPastel);
  }
  return h + 1;
}

/** The first JSON envelope a step's output holds for a verb. */
export function envelope(t, verb) {
  if (!t) return null;
  const lines = t.lines.map((l) => l.text);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith("{")) continue;
    let acc = "";
    for (let j = i; j < lines.length && j < i + 5000; j++) {
      acc += lines[j] + "\n";
      if (!lines[j].trimEnd().endsWith("}")) continue;
      try {
        const o = JSON.parse(acc);
        if (!verb || o.verb === verb || o.data?.added) return o;
        break;
      } catch { /* keep reading */ }
    }
  }
  return null;
}

/** Step 5's gate stamps: each in a doubled border that thumps in over 80 ms. */
function stamps(cells, r, s, v) {
  const { P } = v;
  const per = Math.max(1, Math.floor(r.w / 22));
  const rows = Math.ceil(GATES.length / per);
  GATES.forEach((g, i) => {
    const appear = (s.doneAt ?? 0) + i * 120;
    const age = v.calm ? 1000 : v.now - appear;
    if (age < 0) return;
    const x = r.x + (i % per) * 22, y = r.y + Math.floor(i / per) * 3;
    const thump = age < 80;
    box(cells, x, y, 21, 3, thump ? P.ink : P.inkQuiet, { double: true });
    cells.text(x + 1, y + 1, center(g, 19), thump ? P.onPastel : P.ink, thump && v.tier !== "e" ? P.mint : undefined, BOLD);
  });
  return rows * 3 + 1;
}

const ASK_KEYS = { name: /name|kitchen/i, chef: /chef/i, port: /port/i, modules: /module/i };
function answer(m, key) {
  const re = ASK_KEYS[key];
  if (m.ask && re.test(m.ask.id)) return m.ask.typed || m.ask.default;
  for (const [id, val] of Object.entries(m.answers ?? {})) if (re.test(id)) return val;
  if (key === "name") return m.kitchen;
  if (key === "chef") return m.chef;
  return undefined;
}

/** Step 6: the kitchen's card, a pencil business card on sand. */
function card(cells, r, v) {
  const { m, P } = v;
  const name = String(answer(m, "name") ?? m.repo?.split("/").pop() ?? "kitchen");
  const w = Math.min(r.w - 2, Math.max(44, faceWidth(name.toUpperCase()) + 6));
  const h = 9;
  if (r.h < h + 2 + (m.ask ? askHeight(m.ask, r) : 0)) return 0;
  const ground = v.tier === "e" ? undefined : P.sand;
  box(cells, r.x, r.y, w, h, v.tier === "e" ? P.ink : P.inkQuiet, { seed: boilSeed(6, v), shadow: v.tier !== "e", ground, P });
  const ink = v.tier === "e" ? P.ink : P.onPastel;
  if (faceWidth(name.toUpperCase()) <= w - 4 && v.tier !== "e") drawFace(cells, name.toUpperCase(), r.x + 2, r.y + 1, { scale: 1, colours: Array(5).fill(ink) });
  else cells.text(r.x + 2, r.y + 2, name.toUpperCase(), ink, ground, BOLD, hold);
  const mods = answer(m, "modules");
  const lines = [
    `chef     ${answer(m, "chef") ?? "the chef"}`,
    `port     ${answer(m, "port") ?? "3333"}`,
    `modules  ${Array.isArray(mods) ? mods.join(", ") : mods ?? "overview, git, machine"}`,
    `names com.jstack.dash.${name} and its Keychain account`,
  ];
  lines.forEach((l, i) => cells.text(r.x + 2, r.y + 4 + i, l, i === 3 ? (v.tier === "e" ? P.ink : P.onPastel) : ink, ground, i === 3 ? ITALIC : 0, { hold: true, maxX: r.x + w - 2 }));
  return h + 2;
}

/** Step 8: the owner key. The key field shimmers while dash start runs; it never encodes the token. */
function ownerKey(cells, r, v) {
  const { m, P } = v;
  const s = m.steps.find((x) => x.name === "key");
  const w = Math.min(r.w - 2, 52), h = 10;
  const x = r.x + Math.max(0, Math.floor((r.w - w) / 2)), y = r.y;
  box(cells, x, y, w, h, P.ink, { double: true, shadow: v.tier !== "e", ground: P.paperShade, P });
  cells.text(x + 2, y, "[ THE OWNER KEY ]", P.ink, P.paper, BOLD);
  const kitchen = m.kitchen ?? m.repo?.split("/").pop() ?? "unknown";
  cells.text(x + 3, y + 1, "service  jstack dash", P.ink, P.paperShade, 0, hold);
  cells.text(x + 3, y + 2, `account  ${kitchen}`, P.ink, P.paperShade, 0, hold);
  cells.text(x + 3, y + 3, "key      ", P.ink, P.paperShade);
  const running = s?.state === "running";
  if (running && !v.calm && v.tier !== "e") shimmer(cells, x + 12, y + 3, 19, mix(P.ink, P.sky, 0.3), Math.floor(v.ms / 83));
  else cells.text(x + 12, y + 3, running ? "▓▒░▓-░▒▓░-▒▓░▒-▓░▒▓" : s?.state === "done" ? "▓▓▓▓-▓▓▓▓-▓▓▓▓-▓▓▓▓" : "····-····-····-····", P.ink, P.paperShade);
  cells.text(x + 34, y + 3, "never shown", P.inkSoft, P.paperShade, ITALIC);
  const asked = m.ask && (m.ask.n === s?.n);
  const go = "[ DASH START ]";
  cells.text(x + 8, y + 5, go, asked ? P.onPastel : P.ink, asked && v.tier !== "e" ? P.lemon : P.paperShade, BOLD | (asked && v.tier === "e" ? REVERSE : 0), hold);
  const said = s?.state === "done" ? s.summary || "Made and kept in your login Keychain. Prep never saw it." : "dash start makes it and keeps it in your login Keychain. Prep never sees it.";
  wrap(said, w - 6).slice(0, 2).forEach((line, i) => cells.text(x + 3, y + 7 + i, line, P.inkSoft, P.paperShade, 0, { hold: true, maxX: x + w - 2 }));
  let ty = y + h + 1;
  if (s?.state === "done") {
    cells.text(r.x, ty++, `read it: security find-generic-password -s "jstack dash" -a "${kitchen}" -w`, P.ink, undefined, 0, { hold: true, maxX: r.x + r.w });
  }
  let bottom = r.y + r.h;
  if (m.ask && !asked) { const ah = askHeight(m.ask, r); bottom -= ah; askPanel(cells, { x: r.x, y: bottom, w: r.w, h: ah }, v); }
  if (m.failure) { bottom -= 6; failPanel(cells, { x: r.x, y: bottom, w: r.w, h: 6 }, v); }
  if (bottom - ty >= 2 && s) tape(cells, { x: r.x, y: ty, w: r.w, h: bottom - ty }, s.n, v);
}

/** The display's address, as dash printed it. */
function displayUrl(m) {
  for (const t of m.tape.values()) for (const l of t.lines) {
    const u = l.text.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\S*/);
    if (u) return u[0];
  }
  return null;
}

export const LOGO = "PREP";
export const LOGO_W = faceWidth(LOGO, 2);

/** The PREP logo in steel, 5 rows. */
export function logoBlock(cells, x, y, v, opts = {}) {
  const colours = v.tier === "e" ? Array(10).fill(v.P.ink) : steel(v.P, 10);
  drawFace(cells, LOGO, x, y, { scale: 2, wide: 2, colours, foot: v.tier === "e" ? 0 : v.P.inkQuiet, ...opts });
  return faceRows(2);
}

/** The end: the install notes in a double-line frame, the commands that ran with exit and time. */
function notes(cells, r, v) {
  const { m, P } = v;
  box(cells, r.x, r.y, r.w - 1, r.h, P.ink, { double: true, ground: P.paper, P });
  let y = r.y + 1;
  y += logoBlock(cells, r.x + 3, y, v);
  const side = { hold: true, maxX: r.x + r.w - 4 };
  cells.text(r.x + 3 + LOGO_W + 3, r.y + 2, "READY FOR SERVICE", P.ink, undefined, BOLD, side);
  cells.text(r.x + 3 + LOGO_W + 3, r.y + 3, versionLabel(m.version), P.ink, undefined, 0, side);
  cells.text(r.x + 3 + LOGO_W + 3, r.y + 4, `for ${m.kitchen ?? m.repo?.split("/").pop() ?? "your kitchen"}${m.chef ? ` · chef ${m.chef}` : ""}`, P.inkSoft, undefined, ITALIC, side);
  y += 1;
  const lines = [["INSTALL NOTES", BOLD]];
  for (const s of m.steps.filter((x) => x.n >= 4)) {
    const t = m.tape.get(s.n);
    for (const c of t?.cmds ?? []) lines.push([`${c.exit === 0 ? "✓" : "✗"} ${c.cmd}  · exit ${c.exit} · ${sec(c.ms ?? 0)}`, 0]);
    if (!t?.cmds.length) lines.push([`${STATE_GLYPH[s.state] ?? "·"} ${s.n} ${s.title}  ${s.state === "skip" ? `skipped: ${s.why}` : s.state}`, 0]);
  }
  const sync = m.steps.find((s) => s.name === "sync");
  if (sync?.summary) lines.push([`changed: ${sync.summary}`, 0]);
  const url = displayUrl(m);
  if (url) lines.push([`the display: ${url}`, BOLD]);
  lines.push(["npm filled its cache in ~/.npm, and the first dash start added a Keychain item. Both are yours.", ITALIC]);
  lines.push(["THANKS", BOLD], ...THANKS.map((t) => [t, 0]));
  const room = r.y + r.h - 2 - y;
  for (const [text, at] of lines.slice(0, room)) {
    const yy = y++;
    if (text.startsWith("the display: ") && v.tier !== "e") {
      const x = cells.text(r.x + 3, yy, "the display: ", P.ink, undefined, BOLD);
      cells.text(x, yy, url, P.ink, undefined, BOLD | 8, { hold: true, maxX: r.x + r.w - 4 });
      continue;
    }
    cells.text(r.x + 3, yy, text, at & ITALIC ? P.inkSoft : P.ink, undefined, at, { hold: true, maxX: r.x + r.w - 4 });
  }
  cells.text(r.x + 3, r.y + r.h - 2, "[o] open the display   [u] undo this run   [a] about   [q] quit", P.inkSoft);
}

function plated(cells, r, v) {
  const { m, P } = v;
  const rows = title(cells, r, "plated", v);
  cells.text(r.x, r.y + rows, "ALREADY PLATED", P.ink, undefined, BOLD, hold);
  cells.text(r.x, r.y + rows + 2, `${versionLabel(m.version)} · nothing to do`, P.ink, undefined, 0, hold);
  cells.text(r.x, r.y + rows + 3, `${m.kitchen ?? m.repo ?? ""}`, P.inkSoft, undefined, ITALIC, hold);
  cells.text(r.x, r.y + rows + 5, "[o] open the display   [q] quit", P.inkSoft);
}

function about(cells, r, v) {
  const { P } = v;
  box(cells, r.x, r.y, r.w - 1, r.h, P.ink, { double: true, ground: P.paper, P });
  let y = r.y + 1 + logoBlock(cells, r.x + 3, r.y + 1, v);
  cells.text(r.x + 3 + LOGO_W + 3, r.y + 2, "jstack, set up before service", P.inkSoft, undefined, ITALIC, { maxX: r.x + r.w - 4 });
  y++;
  const body = [
    ...wrap(rundown(textSlots(v)), r.w - 8),
    "",
    "Tunes and stings: written for prep, CC BY 4.0 (prep's sound/CREDITS.md).",
    "Paper, ink and type: the Sketchbook, packages/design. Chipolata: jstack/mascot.",
    `Tier ${v.tier.toUpperCase()} · ${P.paperName} paper · ${process.env.TERM ?? "TERM unset"} · motion ${v.calm ? "calm" : "live"}`,
  ];
  for (const line of body.slice(0, r.y + r.h - 3 - y)) cells.text(r.x + 3, y++, line, P.ink, undefined, 0, { maxX: r.x + r.w - 4 });
  cells.text(r.x + 3, r.y + r.h - 2, "any key goes back", P.inkSoft, undefined, ITALIC);
}

/** The keys, on ?: every action and its key, and the toggles work from here. */
function keys(cells, r, v) {
  const { P, ui } = v;
  const w = Math.min(r.w - 2, 44), h = 12;
  const x = r.x + Math.floor((r.w - w) / 2);
  box(cells, x, r.y, w, h, P.ink, { double: true, shadow: v.tier !== "e", ground: P.paperShade, P });
  cells.text(x + 3, r.y + 1, "KEYS", P.ink, P.paperShade, BOLD);
  const on = (b) => (b ? "on" : "off");
  const rows = [
    `[c] calm          ${on(v.calm)}`,
    `[m] sound         ${ui.sound}`,
    `[d] dry run       ${on(v.m.dryRun)}`,
    "[l] full log",
    `[o] offline       ${on(v.flags?.offline)}`,
    "[u] undo the last run",
  ];
  rows.forEach((t, i) => cells.text(x + 3, r.y + 3 + i, t, P.ink, P.paperShade, 0, hold));
  cells.text(x + 3, r.y + h - 2, "c and m work from here · Esc goes back", P.inkSoft, P.paperShade, ITALIC);
}

const SCREENS = { checks, sheet, step: stepScreen, key: ownerKey, notes, plated, about, keys };

// ─── text helpers ──────────────────────────────────────────────────────────────────────────────────────────────

/** Word wrap for notes and prose. */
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
