// The intro (plan §6): the load screen. The probes run while it plays, so its static lines are real.
// Any key skips to the closing wipe (150 ms); Esc skips to the first screen with no wipe.
import { BOLD, ITALIC, strWidth } from "./cells.js";
import { chipShot, CUE, drawChip } from "./chip3d.js";
import { drawPose, DOG_H, DOG_W } from "./chipolata.js";
import { drawFace, faceRows, faceWidth, steel } from "./face.js";
import { box, brailleDots, ticketRail, waveText, grid, roughLine, staticNoise } from "./fx.js";
import { tally } from "./model.js";
import { mix, tierHasDog } from "./palette.js";
import { layout, LOGO, LOGO_W } from "./screens.js";
import { rundown, versionLabel } from "./words.js";

export const ROW = 120; // 125 BPM at speed 6
export const BAR = 16 * ROW; // 1.92 s
export const WIPE = 150;
// When the closing wipe starts, and when the intro is over, per cut.
export const CUTS = {
  full: { wipeAt: 96 * ROW, end: 96 * ROW + WIPE },
  short: { wipeAt: BAR - WIPE, end: BAR },
  calm: { wipeAt: 300, end: 300 }, // a 300 ms pencil draw, then a cut
  none: { wipeAt: 0, end: 0 },
};

/** Which cut plays: the flag, else none over SSH, calm under reduced motion, full on a new jstack version. */
export function pickCut({ flag, ssh, calm, firstForVersion }) {
  if (flag === "full" || flag === "short" || flag === "none") return calm && flag !== "none" ? "calm" : flag;
  if (ssh) return "none";
  if (calm) return "calm";
  return firstForVersion ? "full" : "short";
}

const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - (1 - t) ** 3);

/** Draws the intro at time t (ms since it began). The caller composes the wipe over the first screen. */
export function drawIntro(cells, v, t, cut) {
  const { P } = v;
  const L = layout(cells.w, cells.h, v.tier);
  const top = Math.max(1, Math.floor((L.groundY - 20) / 2));
  const cx = Math.floor(cells.w / 2);
  const logoY = top + 5;
  // Chipolata in 3D opens the full cut where it fits, and stands still beside the logo in Calm. The logo sits
  // beside the dog, then slides back to the centre as the dog trots off.
  const shot = cut === "full" || cut === "calm" ? chipShot(cells.w, cells.h, v.tier, logoY, LOGO_W) : null;
  const home = cx - Math.floor(LOGO_W / 2);
  const logoX = shot ? Math.round(shot.logoX + (home - shot.logoX) * ease((t - (CUE.gone - 4) * ROW) / (4 * ROW))) : home;
  const logoMid = logoX + Math.floor(LOGO_W / 2);
  if (cut !== "full") {
    cells.clear(P.paper, P.ink);
    if (v.tier !== "e") grid(cells, P);
    // The logo draws in pencil, column by column; the sheen on row 8; the tag scrawls.
    const span = cut === "calm" ? 300 : 8 * ROW;
    const k = Math.min(1, t / span);
    const ink = Array(10).fill(P.ink);
    const colours = cut === "calm" || k < 1 || v.tier === "e" ? ink : steel(P, 10);
    drawFace(cells, LOGO, logoX, logoY, { scale: 2, wide: 2, colours, reveal: (px) => px < k * faceWidth(LOGO) });
    if (cut === "short" && t >= 8 * ROW && t < 10 * ROW && v.tier !== "e") sheen(cells, logoX, logoY, (t - 8 * ROW) / (2 * ROW), P);
    if (cut === "short" || k >= 1) tag(cells, logoMid, logoY + faceRows(2), cut === "short" ? Math.min(1, (t - 8 * ROW) / (6 * ROW)) : 1, P);
    if (shot) drawChip(cells, shot, 0, P, { still: true });
    return;
  }

  // 0 to 1: static. 2 to 7: the paper fades up and the dot grid opens from the centre on the hats.
  const paperK = ease((t - 2 * ROW) / (6 * ROW));
  const ground = mix(P.paperDeep, P.paper, paperK);
  cells.clear(ground, P.ink);
  if (t < 2 * ROW) {
    staticNoise(cells, 0, 0, cells.w, cells.h, mix(P.paperDeep, P.inkFaint, 0.8), Math.floor(t / ROW));
    return;
  }
  if (v.tier !== "e") {
    const radius = Math.floor((t - 2 * ROW) / (2 * ROW)) * (cells.w / 6) + 4;
    for (let y = 0; y < cells.h; y += 2) for (let x = 2; x < cells.w; x += 4) {
      if (Math.hypot((x - cx) / 2, y - cells.h / 2) < radius) cells.fx(x, y, 0xb7, mix(ground, P.gridDot, paperK), undefined);
    }
  }
  // 3 to 63: Chipolata turns into view, trots in place, stops, lifts its ears and looks at you; it trots off
  // into the page before the flat Chipolata trots in on bar 5.
  const r = t / ROW;
  if (shot && r >= CUE.appear && r < CUE.gone) drawChip(cells, shot, r, P);
  if (t < 8 * ROW) return;

  // 8 to 15: the ticket, a box in four strokes with the nib at the head; the order types in a letter a row.
  if (!shot) {
    const tw = 24, tx = cx - 12, ty = top;
    const strokeK = Math.min(4, (t - 8 * ROW) / (2 * ROW));
    ticket(cells, tx, ty, tw, 3, strokeK, P, v);
    const order = "1 x KITCHEN";
    const typed = order.slice(0, Math.max(0, Math.floor((t - 8 * ROW) / ROW) + 1));
    cells.text(cx - Math.floor(order.length / 2), ty + 1, typed, P.ink, undefined, BOLD);
  }

  // Bar 2: PREP lands as red, green and blue copies sliding together, meeting on beat 3; then steel and a sheen.
  // Beside the dog, PREP draws in pencil instead and turns steel on row 29.
  if (t >= BAR) {
    const meet = shot ? CUE.prepDone * ROW : BAR + 8 * ROW;
    const k = ease((t - BAR) / (meet - BAR));
    if (shot && t < meet) {
      const d = (t - CUE.prep * ROW) / (meet - CUE.prep * ROW);
      if (d > 0) drawFace(cells, LOGO, logoX, logoY, { scale: 2, wide: 2, colours: Array(10).fill(P.ink), reveal: (px) => px < d * faceWidth(LOGO) });
    } else if (t < meet && v.tier !== "e") {
      const off = Math.round((1 - k) * 14);
      drawFace(cells, LOGO, logoX - off, logoY, { scale: 2, wide: 2, colours: Array(10).fill(P.neon.red) });
      drawFace(cells, LOGO, logoX + off, logoY, { scale: 2, wide: 2, colours: Array(10).fill(P.neon.blue) });
      drawFace(cells, LOGO, logoX, logoY - Math.round((1 - k) * 3), { scale: 2, wide: 2, colours: Array(10).fill(P.neon.green) });
    } else {
      const wave = t >= 4 * BAR && !v.calm ? (row) => Math.round(Math.sin((t - 4 * BAR) / 240 + row * 0.8)) : undefined;
      const colours = v.tier === "e" ? Array(10).fill(P.ink) : steel(P, 10);
      drawFace(cells, LOGO, logoX, logoY, { scale: 2, wide: 2, colours, foot: v.tier === "e" ? 0 : P.inkQuiet, shift: wave });
      if (t < meet + 2 * ROW && v.tier !== "e") sheen(cells, logoX, logoY, (t - meet) / (2 * ROW), P);
      tag(cells, logoMid, logoY + faceRows(2), Math.min(1, (t - meet) / (4 * ROW)), P);
    }
  }

  // Bar 3: one ticket per step slides on to the rail; each takes its colour the moment its probe returns, grey until then.
  const bandY = logoY + faceRows(2) + 3;
  if (t >= 2 * BAR) {
    const steps = v.m.steps.map((s, i) => {
      const shown = t >= 2 * BAR + i * (BAR / v.m.steps.length);
      const known = v.m.sheet || s.state !== "todo";
      return shown ? { ...s, state: known ? s.state : "todo" } : null;
    });
    const n = steps.filter(Boolean).length;
    const bw = Math.min(cells.w - 4, 100);
    ticketRail(cells, bandY, cx - Math.floor(bw / 2), Math.floor((bw * n) / steps.length), steps.filter(Boolean), { P, tier: v.tier, row: Math.floor(t / ROW), calm: v.calm });
  }

  // Bar 4: the static lines, typed on the beat. A probe not back by row 64 reads `checking`.
  if (t >= 3 * BAR) {
    const lines = staticLines(v, t >= 64 * ROW);
    lines.forEach((line, i) => {
      const start = 3 * BAR + i * 4 * ROW;
      if (t < start) return;
      const n = Math.min(line.length, Math.floor(((t - start) / (4 * ROW)) * line.length) + 1);
      const s = [...line].slice(0, n).join("");
      cells.text(cx - Math.floor(strWidth(line) / 2), bandY + 2 + i, s, i === 0 ? P.ink : P.inkSoft, undefined, i === 0 ? BOLD : 0);
    });
  }

  // Bars 5 and 6: the ticker opens; Chipolata trots in from the left and sits on the downbeat of bar 6.
  if (t >= 4 * BAR) {
    for (let x = 0; x < cells.w; x++) cells.put(x, L.groundY, 0x2550, P.inkFaint);
    const pos = ((t - 4 * BAR) * 6) / 1000;
    const text = " ".repeat(cells.w) + rundown(slots(v));
    const shift = Math.floor(pos);
    const pastels = [P.rose, P.apricot, P.lemon, P.mint, P.sky, P.lilac];
    const colourAt = (i) => (v.tier === "e" || P.paperName === "day" ? P.ink : pastels[Math.floor((i + shift) / 4) % 6]);
    waveText(cells, L.scrollY, 1, cells.w - 2, [...text].slice(shift).join(""), 0, shift * 0.45 + t / 400, { rows: L.small || v.calm ? 1 : 2, colourAt });
    if (tierHasDog(v.tier) && !L.small) {
      const sitAt = 5 * BAR;
      const k = Math.min(1, (t - 4 * BAR) / (sitAt - 4 * BAR));
      const x = Math.round(-DOG_W + k * (DOG_W + 2));
      const pose = t >= sitAt ? "sitting" : Math.floor(t / (2 * ROW)) % 2 ? "trotting-2" : "trotting-1";
      drawPose(cells, pose, x, L.groundY - DOG_H);
    }
  }
}

function slots(v) {
  const c = tally(v.m);
  return { version: v.m.version, kitchen: v.m.kitchen ?? v.m.repo?.split("/").pop(), toGo: c.todo + c.update, chef: v.m.chef, others: v.others ?? [] };
}

/** The four static lines, from the probes. */
export function staticLines(v, late) {
  const { m } = v;
  const c = tally(m);
  const wait = late ? "checking" : "…";
  // Before the repo is chosen, the repo question's default is the kitchen the run will most likely set up.
  const asked = m.ask?.id === "repo" && typeof m.ask.default === "string" ? m.ask.default.split("/").pop() : null;
  const kitchen = m.kitchen ?? m.repo?.split("/").pop() ?? asked;
  const sha = (m.tape.get(2)?.lines ?? []).map((l) => l.text.trim()).find((x) => /^[0-9a-f]{7,12}$/.test(x));
  const probesMs = m.probes.length && m.probes.every((p) => p.ms !== undefined) ? Math.max(...m.probes.map((p) => p.ms)) : null;
  return [
    versionLabel(m.version),
    `for ${kitchen ?? wait}${m.chef ? ` · chef ${m.chef}` : ""}`,
    `from ${m.oct ?? wait}${sha ? ` at ${sha}` : ""}`,
    m.sheet ? `${m.steps.length} steps · ${c.done} done · ${c.todo + c.update} to do${probesMs !== null ? ` · probes took ${probesMs} ms` : ""}` : `${m.steps.length} steps · ${wait}`,
  ];
}

/** The ticket's box in four strokes, the nib riding the head of the one being drawn. */
function ticket(cells, x, y, w, h, k, P, v) {
  const edges = [[x, y, x + w - 1, y], [x + w - 1, y, x + w - 1, y + h - 1], [x + w - 1, y + h - 1, x, y + h - 1], [x, y + h - 1, x, y]];
  if (k >= 4) { box(cells, x, y, w, h, P.ink, { seed: 11 }); return; }
  edges.forEach(([x0, y0, x1, y1], i) => {
    const part = Math.max(0, Math.min(1, k - i));
    if (part <= 0) return;
    const dots = roughLine(x0 * 2 + 1, y0 * 4 + 2, x1 * 2 + 1, y1 * 4 + 2, 20 + i, part);
    brailleDots(cells, dots, P.ink);
    if (part < 1 && !v.calm) {
      const head = dots[Math.floor(dots.length / 2) - 1];
      if (head) cells.put(Math.floor(head[0] / 2), Math.floor(head[1] / 4), 0x270e, P.ink);
    }
  });
}

/** The sheen: a bright band sweeping across the logo once. */
function sheen(cells, x, y, k, P) {
  if (k < 0 || k >= 1) return;
  const at = x + Math.round(k * (LOGO_W + 10)) - 5;
  for (let r = 0; r < faceRows(2); r++) for (let d = 0; d < 3; d++) {
    const xx = at + d - r;
    const i = (y + r) * cells.w + xx;
    if (!cells.inside(xx, y + r) || cells.cp[i] === 32 || cells.cp[i] === 0xb7) continue;
    cells.fg[i] = mix(cells.fg[i], P.neon.white, 0.7);
  }
}

/** The pencil underline and the tag scrawled under it. */
function tag(cells, cx, y, k, P) {
  if (k <= 0) return;
  const w = LOGO_W + 6;
  const dots = roughLine((cx - w / 2) * 2, y * 4 + 1, (cx + w / 2) * 2, y * 4 + 2, 31, k);
  brailleDots(cells, dots, P.inkSoft);
  const text = "jstack, set up before service";
  const n = Math.floor(k * text.length);
  cells.text(cx - Math.floor(text.length / 2), y + 1, text.slice(0, n), P.inkSoft, undefined, ITALIC);
}
