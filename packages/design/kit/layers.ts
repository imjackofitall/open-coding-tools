// A layers diagram (defence in depth, after Reason's Swiss cheese model), laid out from data in the
// Sketchbook drawing style. Each try comes in from the left, passes through holes in the layers
// before the one that stops it, and ends there: crossed out when blocked, plain when caught. Text
// widths are estimated from the fonts' average advance, and every label is placed clear of every
// line; the geometry is returned so a test can prove it.
//
//   ```layers
//   title: Two layers, each stopping a different way in
//   layers: [Sealed launcher, Scratch audit]
//   tries:
//     - { label: chef writes a script, stop: 1, note: no tool to do it }
//     - { label: chef started another way, stop: 2, caught: true, note: "caught: a fault, red on the health tab" }
//   ```
//
// `stop` counts layers from 1.

export type Try = { label: string; stop: number; note?: string; caught?: boolean };
export type Layers = { title: string; desc?: string; layers: string[]; tries: Try[] };
export type Box = { x: number; y: number; w: number; h: number; text: string };
export type Line = { x1: number; y1: number; x2: number; y2: number };
export type Drawn = { svg: string; width: number; height: number; labels: Box[]; lines: Line[] };

// Average advance per character, in px at the sizes drawn: Caveat (hand) at 19px, Karla 600 (labels) at 15px.
const HAND = 8.6;
const LABEL = 8.4;
const HAND_SIZE = 19;
const ROW = 58;
const TOP = 70;
const SLICE = 50;
const SLANT = 14;
const NOTE_CHARS = 22;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
const textWidth = (s: string, per: number) => Math.ceil(s.length * per);

/** Words broken into lines of at most `max` characters; a longer single word stays whole. */
export function wrap(text: string, max = NOTE_CHARS): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** The spec's mistakes, in words; empty when it can be drawn. */
export function problems(spec: Layers): string[] {
  const out: string[] = [];
  if (!spec || typeof spec !== "object") return ["a layers block needs title, layers and tries"];
  if (!spec.title) out.push("needs a title");
  if (!Array.isArray(spec.layers) || !spec.layers.length) out.push("needs at least one layer");
  if (!Array.isArray(spec.tries) || !spec.tries.length) out.push("needs at least one try");
  for (const [i, t] of (spec.tries ?? []).entries()) {
    if (!t?.label) out.push(`try ${i + 1} needs a label`);
    if (!Number.isInteger(t?.stop) || t.stop < 1 || t.stop > (spec.layers?.length ?? 0)) out.push(`try ${i + 1}'s stop must be a layer number from 1 to ${spec.layers?.length ?? 0}`);
  }
  return out;
}

export function layers(spec: Layers): Drawn {
  const bad = problems(spec);
  if (bad.length) throw new Error(`layers: ${bad.join("; ")}`);
  const labelCol = Math.max(...spec.tries.map((t) => textWidth(t.label, HAND)));
  const notesAt = (k: number) => spec.tries.filter((t) => t.stop === k + 1 && t.note).flatMap((t) => wrap(t.note as string));
  const noteWidth = (k: number) => Math.max(0, ...notesAt(k).map((l) => textWidth(l, HAND)));
  const tagWidth = (name: string) => textWidth(name, LABEL) + 28;

  // Columns: the label column, then each layer with room after it for the notes that end there and
  // for its own name tag below.
  const x0 = 16 + labelCol + 48;
  const lefts: number[] = [];
  let x = x0;
  for (const [k, name] of spec.layers.entries()) {
    lefts.push(x);
    const after = Math.max(noteWidth(k) + 40, tagWidth(name) - SLICE + 24, 110);
    x += SLICE + after;
  }
  const width = Math.ceil(x + 8);
  const bottom = TOP + (spec.tries.length - 1) * ROW + 44;
  const height = bottom + 62;

  const labels: Box[] = [];
  const lines: Line[] = [];
  const parts: string[] = [];
  const holes: string[] = [];
  const marks: string[] = [];

  for (const [k, name] of spec.layers.entries()) {
    const l = lefts[k], r = l + SLICE;
    parts.push(`<path class="ln f-layer${(k % 4) + 1}" d="M${l},${TOP - 34} L${r},${TOP - 34 - SLANT} L${r},${bottom - SLANT} L${l},${bottom} Z"/>`);
    const w = tagWidth(name), cx = l + SLICE / 2, ty = bottom + 16;
    marks.push(`<g class="label"><rect class="tag" x="${cx - w / 2}" y="${ty}" width="${w}" height="26"/><text class="lbl" x="${cx}" y="${ty + 18}" text-anchor="middle">${k + 1} ${esc(name)}</text></g>`);
    labels.push({ x: cx - w / 2, y: ty, w, h: 26, text: name });
  }

  for (const [i, t] of spec.tries.entries()) {
    const y = TOP + i * ROW;
    const end = lefts[t.stop - 1] - 4;
    const lw = textWidth(t.label, HAND);
    const lx = 16 + labelCol;
    marks.push(`<text class="hand" x="${lx}" y="${y + 6}" text-anchor="end" style="font-size:${HAND_SIZE}px">${esc(t.label)}</text>`);
    labels.push({ x: lx - lw, y: y - 14, w: lw, h: 24, text: t.label });
    const start = lx + 12;
    parts.push(`<path class="edge" d="M${start},${y} L${end},${y}"/><path class="head" d="M${end - 12},${y - 7} L${end + 1},${y} L${end - 12},${y + 7}"/>`);
    lines.push({ x1: start, y1: y, x2: end, y2: y });
    for (let k = 0; k < t.stop - 1; k++) holes.push(`<ellipse class="ln hole" cx="${lefts[k] + SLICE / 2}" cy="${y}" rx="13" ry="16"/>`);
    const stopAt = lefts[t.stop - 1];
    if (!t.caught) marks.push(`<path class="no" d="M${stopAt + 17},${y - 9} L${stopAt + 33},${y + 9} M${stopAt + 33},${y - 9} L${stopAt + 17},${y + 9}"/>`);
    if (t.note) {
      const nl = wrap(t.note);
      const nx = stopAt + SLICE + 14;
      const ny = y + 6 - (nl.length - 1) * 11;
      nl.forEach((line, n) => marks.push(`<text class="hand" x="${nx}" y="${ny + n * 22}" style="font-size:${HAND_SIZE}px">${esc(line)}</text>`));
      labels.push({ x: nx, y: ny - 16, w: Math.max(...nl.map((s) => textWidth(s, HAND))), h: nl.length * 22, text: t.note });
    }
  }

  const desc = spec.desc ?? `${spec.layers.length} layers: ${spec.layers.join(", ")}. ${spec.tries.map((t) => `${t.label}: ${t.caught ? "caught" : "stopped"} at ${spec.layers[t.stop - 1]}${t.note ? ` (${t.note})` : ""}`).join(". ")}.`;
  const svg = `<svg class="art art-layers" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
<title>${esc(spec.title)}</title>
<desc>${esc(desc)}</desc>
<style>.art-layers .hole { fill: var(--panel, #fff); } .art-layers .no { fill: none; stroke: var(--destructive); stroke-width: 3px; stroke-linecap: round; }</style>
<g class="wob">
${parts.join("\n")}
${holes.join("\n")}
</g>
${marks.join("\n")}
</svg>`;
  return { svg, width, height, labels, lines };
}

/** The boxes that a line crosses: every pair of a label and a line (across or down) that overlap. */
export function crossings(d: Pick<Drawn, "labels" | "lines">): { label: string; line: Line }[] {
  const out: { label: string; line: Line }[] = [];
  const over = (a1: number, a2: number, lo: number, hi: number) => Math.max(a1, a2) > lo && Math.min(a1, a2) < hi;
  for (const b of d.labels)
    for (const l of d.lines) {
      const hit = l.y1 === l.y2 ? l.y1 > b.y && l.y1 < b.y + b.h && over(l.x1, l.x2, b.x, b.x + b.w)
        : l.x1 === l.x2 ? l.x1 > b.x && l.x1 < b.x + b.w && over(l.y1, l.y2, b.y, b.y + b.h) : false;
      if (hit) out.push({ label: b.text, line: l });
    }
  return out;
}
