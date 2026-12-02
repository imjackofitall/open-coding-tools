// A sequence diagram (UML) with characters: each participant is a look from the cast (a person or a
// thing, so no two read the same), its lifeline runs down the page, and the steps sit in bands, one
// band per case, filled in the colour of the layer that handles it (as in a layers drawing). Steps
// are numbered; a refused request is red, ending in a cross; an answer is grey and dotted. Every
// label sits in the gap beside the lifeline it leaves from, and lifelines break around band titles,
// so no line runs under any text; the geometry is returned so a test can prove it.
//
//   ```sequence
//   title: Each try, step by step
//   cast:
//     - { id: C, name: Executive chef, look: executive-chef }
//     - { id: S, name: Sealed session, look: session }
//   bands:
//     - title: "Try 1: the chef writes a script"
//       layer: 1
//       steps:
//         - { from: C, to: S, say: write x.ts, refused: true }
//         - { from: S, to: C, say: no such tool, reply: true }
//   ```
//
// Looks: executive-chef, chef, cook, session, audit, screen, board, mac. `layer` counts from 1.
import { LOOKS, isLook } from "./cast.ts";
import { type Box, type Line, wrap } from "./layers.ts";

export type Step = { from: string; to: string; say: string; refused?: boolean; reply?: boolean };
export type Band = { title: string; layer?: number; steps: Step[] };
export type Sequence = { title: string; desc?: string; cast: { id: string; name: string; look: string }[]; bands: Band[] };
export type Drawn = { svg: string; width: number; height: number; labels: Box[]; lines: Line[] };

// Average advance per character, in px: Karla 500 at 17px (steps), 700 at 17px (names, titles). The
// figure is drawn at up to 80% of its width in the text column, so text is set large to read at ~14px.
const SAY = 9.0;
const NAME = 9.8;
const SAY_CHARS = 18;
const LINE_H = 21;
const PAD = 20;
const SLOT = 96; // a look is 84 wide; a little air either side
const LOOK_Y = 76; // the look's origin: hat top at 76 - 56 * SCALE
const SCALE = 0.9;
const TAG_Y = LOOK_Y + 64 * SCALE + 10;
const TITLE_H = 40;
const LOOP = 34;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
const width = (s: string, per: number) => Math.ceil(s.length * per);

/** The spec's mistakes, in words; empty when it can be drawn. */
export function problems(spec: Sequence): string[] {
  if (!spec || typeof spec !== "object") return ["a sequence block needs title, cast and bands"];
  const out: string[] = [];
  if (!spec.title) out.push("needs a title");
  if (!Array.isArray(spec.cast) || !spec.cast.length) out.push("needs a cast");
  if (!Array.isArray(spec.bands) || !spec.bands.length) out.push("needs at least one band");
  const ids = new Set((spec.cast ?? []).map((c) => c?.id));
  for (const c of spec.cast ?? []) if (!isLook(c?.look)) out.push(`${c?.name ?? c?.id}'s look must be one of ${Object.keys(LOOKS).join(", ")}`);
  for (const [b, band] of (spec.bands ?? []).entries()) {
    if (!band?.title) out.push(`band ${b + 1} needs a title`);
    if (!Array.isArray(band?.steps) || !band.steps.length) out.push(`band ${b + 1} needs steps`);
    for (const [s, step] of (band?.steps ?? []).entries()) {
      if (!ids.has(step?.from) || !ids.has(step?.to)) out.push(`band ${b + 1} step ${s + 1}: from and to must be cast ids`);
      if (!step?.say) out.push(`band ${b + 1} step ${s + 1} needs say`);
    }
  }
  return out;
}

export function sequence(spec: Sequence): Drawn {
  const bad = problems(spec);
  if (bad.length) throw new Error(`sequence: ${bad.join("; ")}`);
  const col = new Map(spec.cast.map((c, i) => [c.id, i]));
  const n = spec.cast.length;
  const tagW = spec.cast.map((c) => width(c.name, NAME) + 24);
  const steps = spec.bands.flatMap((b) => b.steps);

  // Gaps between neighbouring lifelines: room for the looks and name tags, for every step's words in
  // the gap beside the lifeline it leaves from, and for a step that loops back to its own lifeline.
  const gap = Array.from({ length: Math.max(0, n - 1) }, (_, k) => Math.max(SLOT + 28, (tagW[k] + tagW[k + 1]) / 2 + 18));
  let tail = Math.max(SLOT / 2, tagW[n - 1] / 2);
  for (const s of steps) {
    const f = col.get(s.from)!, t = col.get(s.to)!;
    const w = Math.max(...wrap(s.say, SAY_CHARS).map((l) => width(l, SAY)));
    if (f === t) {
      if (f < n - 1) gap[f] = Math.max(gap[f], LOOP + 18 + w + 16);
      else tail = Math.max(tail, LOOP + 18 + w + 8);
    } else {
      const k = t > f ? f : f - 1;
      gap[k] = Math.max(gap[k], w + 40);
    }
  }
  const xs: number[] = [PAD + Math.max(SLOT / 2, tagW[0] / 2)];
  for (const g of gap) xs.push(xs[xs.length - 1] + g);
  const W = Math.ceil(xs[n - 1] + tail + PAD);

  const labels: Box[] = [];
  const lines: Line[] = [];
  const looks: string[] = [];
  const fills: string[] = [];
  const pen: string[] = [];
  const straight: string[] = [];
  const text: string[] = [];

  for (const [i, c] of spec.cast.entries()) {
    looks.push(`<g class="wob" transform="translate(${xs[i]},${LOOK_Y}) scale(${SCALE})">${LOOKS[c.look as keyof typeof LOOKS]}</g>`);
    const x = xs[i] - tagW[i] / 2;
    text.push(`<g class="label"><rect class="tag" x="${x}" y="${TAG_Y}" width="${tagW[i]}" height="26"/><text class="lbl" x="${xs[i]}" y="${TAG_Y + 18}" text-anchor="middle">${esc(c.name)}</text></g>`);
    labels.push({ x, y: TAG_Y, w: tagW[i], h: 26, text: c.name });
  }

  // The bands, top to bottom; each title row is a gap in the lifelines it would cross.
  let y = TAG_Y + 26 + 18;
  const breaks: { y1: number; y2: number; x1: number; x2: number }[] = [];
  let number = 0;
  for (const band of spec.bands) {
    const top = y;
    const tx = PAD + 14, tw = width(band.title, NAME);
    text.push(`<text class="title" x="${tx}" y="${top + 26}">${esc(band.title)}</text>`);
    labels.push({ x: tx, y: top + 8, w: tw, h: 22, text: band.title });
    breaks.push({ y1: top + 4, y2: top + TITLE_H - 4, x1: tx - 8, x2: tx + tw + 8 });
    y = top + TITLE_H;
    for (const s of band.steps) {
      number++;
      const f = col.get(s.from)!, t = col.get(s.to)!;
      const said = wrap(s.say, SAY_CHARS);
      const ay = y + said.length * LINE_H + 10;
      const fx = xs[f];
      if (f === t) {
        // A loop back to its own lifeline, its words to the right of the loop.
        pen.push(`<path class="edge" d="M${fx + 11},${ay - 10} L${fx + LOOP},${ay - 10} L${fx + LOOP},${ay + 12} L${fx + 13},${ay + 12}"/><path class="head" d="M${fx + 24},${ay + 5} L${fx + 12},${ay + 12} L${fx + 24},${ay + 19}"/>`);
        const lx = fx + LOOP + 14, top0 = ay + 1 - (said.length - 1) * LINE_H / 2 + 5;
        said.forEach((l, k) => text.push(`<text class="say" x="${lx}" y="${top0 + k * LINE_H}">${esc(l)}</text>`));
        labels.push({ x: lx, y: top0 - 15, w: Math.max(...said.map((l) => width(l, SAY))), h: said.length * LINE_H, text: s.say });
        y = ay + 30;
      } else {
        const dir = t > f ? 1 : -1, tx2 = xs[t];
        const start = fx + dir * 12, end = s.refused ? tx2 - dir * 4 : tx2 - dir * 2;
        // The line stays out of the pen's filter (its wave breaks a long straight line into dashes);
        // the head or the cross wobbles with the looks.
        // Colour says what happened: a refused request is red to its cross, an answer grey and dotted,
        // a request that goes through ink.
        const state = s.refused ? " refused" : s.reply ? " back reply" : "";
        straight.push(`<path class="edge${state}" d="M${start},${ay} L${end},${ay}"/>`);
        const cx = tx2 - dir * 16;
        pen.push(s.refused ? `<path class="no" d="M${cx - 7},${ay - 7} L${cx + 7},${ay + 7} M${cx + 7},${ay - 7} L${cx - 7},${ay + 7}"/>`
          : `<path class="head${s.reply ? " reply" : ""}" d="M${end - dir * 12},${ay - 7} L${end + dir},${ay} L${end - dir * 12},${ay + 7}"/>`);
        lines.push({ x1: start, y1: ay, x2: end, y2: ay });
        const mid = (fx + xs[f + dir]) / 2;
        said.forEach((l, k) => text.push(`<text class="say" x="${mid}" y="${ay - 8 - (said.length - 1 - k) * LINE_H}" text-anchor="middle">${esc(l)}</text>`));
        const lw = Math.max(...said.map((l) => width(l, SAY)));
        labels.push({ x: mid - lw / 2, y: ay - 8 - said.length * LINE_H + 4, w: lw, h: said.length * LINE_H - 2, text: s.say });
        y = ay + 16;
      }
      text.push(`<g class="step"><circle cx="${fx}" cy="${ay}" r="11.5"/><text x="${fx}" y="${ay + 5}" text-anchor="middle">${number}</text></g>`);
    }
    y += 6;
    fills.push(`<rect class="band f-layer${((band.layer ?? 1) - 1) % 4 + 1}" x="${PAD}" y="${top}" width="${W - 2 * PAD}" height="${y - top}" rx="10"/>`);
    y += 12;
  }
  const H = y + 4;

  // Lifelines, broken where a band's title would sit on them.
  const life: string[] = [];
  for (const x of xs) {
    let from = TAG_Y + 26 + 4;
    for (const b of breaks.filter((b) => x > b.x1 && x < b.x2)) {
      life.push(`M${x},${from} L${x},${b.y1}`);
      lines.push({ x1: x, y1: from, x2: x, y2: b.y1 });
      from = b.y2;
    }
    life.push(`M${x},${from} L${x},${H - 10}`);
    lines.push({ x1: x, y1: from, x2: x, y2: H - 10 });
  }

  const desc = spec.desc ?? spec.bands.map((b) => `${b.title}: ${b.steps.map((s) => `${spec.cast[col.get(s.from)!].name} to ${spec.cast[col.get(s.to)!].name}, ${s.say}${s.refused ? " (refused)" : ""}`).join("; ")}.`).join(" ");
  const svg = `<svg class="art art-seq" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
<title>${esc(spec.title)}</title>
<desc>${esc(desc)}</desc>
<style>.art-seq .band { opacity: .42; } .art-seq .life { stroke: var(--art-soft); stroke-width: 1.4px; stroke-dasharray: 5 6; fill: none; }
.art-seq .lbl { font-size: 17px; } .art-seq .title { font: 700 17px var(--body, var(--font)); fill: var(--art-ink); }
.art-seq .say { font: 500 17px var(--body, var(--font)); fill: var(--art-ink); }
.art-seq .step circle { fill: var(--art-ink); } .art-seq .step text { font: 700 13px var(--body, var(--font)); fill: var(--art-paper); }
.art-seq .no { fill: none; stroke: var(--destructive); stroke-width: 3px; stroke-linecap: round; }
.art-seq .edge.refused { stroke: var(--destructive); } .art-seq :is(.edge, .head).reply { stroke: var(--art-soft); }</style>
${fills.join("\n")}
<path class="life" d="${life.join(" ")}"/>
${looks.join("\n")}
${straight.join("\n")}
${pen.map((p) => `<g class="wob">${p}</g>`).join("\n")}
${text.join("\n")}
</svg>`;
  return { svg, width: W, height: H, labels, lines };
}
