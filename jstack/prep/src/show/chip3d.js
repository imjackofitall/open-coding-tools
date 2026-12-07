// Chipolata in 3D, for the full intro's opening shot. A low-poly mesh built in code, a small software rasteriser
// (z-buffer, Lambert light stepped to the mascot's colours) drawn two pixels a cell in half-blocks, and an ink line
// pass so it reads as drawn. Colours are the mascot's own (jstack/mascot/README.md), all Sketchbook tokens.
import { tierHasDog } from "./palette.js";

const INK = 0x26313d, SOFT = 0x616d7a, QUIET = 0x76818d, DEEP = 0x0a0e14, TAN = 0xfbd1a2, PAPER = 0xfbf9f1;
const ROSE = 0xf6b8c7, KEYLINE = 0xa6b0ba;
const COAT = 0, POINT = 1, EAR = 2, NOSE = 3;

// The shot's cues, in rows of the tune (120 ms). The dog leaves before the flat Chipolata trots in on row 64.
export const CUE = { appear: 3, turned: 11, trot: 11, stop: 22, ears: 22, look: 24, prep: 22, prepDone: 29, leave: 56, gone: 64 };

/** Where the shot goes, or null where it doesn't fit: under 100x30, or a tier with no dog. */
export function chipShot(w, h, tier, logoY, logoW) {
  if (w < 100 || h < 30 || !tierHasDog(tier)) return null;
  const groundPy = 2 * (logoY + 5); // the paws stand level with the logo's foot
  const gap = 5;
  const s = Math.min(3.8, (groundPy - 3) / 9.6, (w - logoW - gap - 6) / 17.5);
  const dogW = Math.round(16.5 * s);
  const x0 = Math.floor((w - (dogW + gap + logoW)) / 2);
  return { s, groundPy, cx: x0 + dogW / 2, logoX: x0 + dogW + gap };
}

// ---- The mesh: parts of lofted rings (an axis, rings round it, a point at each end) and a flat pair of ears.

function part(id) { return { id, v: [], t: [], m: [], two: false }; }

function vert(p, x, y, z) { p.v.push(x, y, z); return p.v.length / 3 - 1; }

/** A triangle, wound so its normal points away from `inner`. */
function tri(p, a, b, c, mat, inner) {
  const V = p.v;
  const ux = V[b * 3] - V[a * 3], uy = V[b * 3 + 1] - V[a * 3 + 1], uz = V[b * 3 + 2] - V[a * 3 + 2];
  const wx = V[c * 3] - V[a * 3], wy = V[c * 3 + 1] - V[a * 3 + 1], wz = V[c * 3 + 2] - V[a * 3 + 2];
  const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
  const gx = (V[a * 3] + V[b * 3] + V[c * 3]) / 3 - inner[0], gy = (V[a * 3 + 1] + V[b * 3 + 1] + V[c * 3 + 1]) / 3 - inner[1];
  const gz = (V[a * 3 + 2] + V[b * 3 + 2] + V[c * 3 + 2]) / 3 - inner[2];
  if (nx * gx + ny * gy + nz * gz < 0) p.t.push(a, c, b); else p.t.push(a, b, c);
  p.m.push(mat);
}

/**
 * Rings round an axis ("x" or "y"): each [along, u, v, ru, rv], u and v the centre's other two coordinates
 * (y and z for x, x and z for y). `mat(i, up, side)` colours the band after ring i (-1 and n-1 are the end caps),
 * up and side being where the face looks round the ring.
 */
function loft(p, axis, rings, sides, mat, cap = [0.35, 0.35]) {
  const pt = (al, u, v) => (axis === "x" ? [al, u, v] : [u, al, v]);
  const centre = (r) => pt(r[0], r[1], r[2]);
  const ids = rings.map((r) => {
    const out = [];
    for (let k = 0; k < sides; k++) {
      const a = ((k + 0.5) * 2 * Math.PI) / sides;
      out.push(vert(p, ...pt(r[0], r[1] + r[3] * Math.cos(a), r[2] + r[4] * Math.sin(a))));
    }
    return out;
  });
  const dir = (k) => { const a = ((k + 1) * 2 * Math.PI) / sides; return [Math.cos(a), Math.sin(a)]; };
  for (let i = 0; i + 1 < rings.length; i++) {
    const ca = centre(rings[i]), cb = centre(rings[i + 1]);
    const inner = [(ca[0] + cb[0]) / 2, (ca[1] + cb[1]) / 2, (ca[2] + cb[2]) / 2];
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides, [up, side] = dir(k), m = mat(i, up, side);
      tri(p, ids[i][k], ids[i][k1], ids[i + 1][k1], m, inner);
      tri(p, ids[i][k], ids[i + 1][k1], ids[i + 1][k], m, inner);
    }
  }
  const step = Math.sign(rings[rings.length - 1][0] - rings[0][0]) || 1;
  [[0, -1, cap[0]], [rings.length - 1, 1, cap[1]]].forEach(([i, out, depth], end) => {
    const r = rings[i];
    const tip = vert(p, ...pt(r[0] + out * step * depth * Math.max(r[3], r[4]), r[1], r[2]));
    const inner = pt(r[0] - out * step * 0.5, r[1], r[2]);
    for (let k = 0; k < sides; k++) {
      const [up, side] = dir(k);
      tri(p, tip, ids[i][k], ids[i][(k + 1) % sides], mat(end ? rings.length - 1 : -1, up, side), inner);
    }
  });
  return p;
}

const ALL = (m) => () => m;
const PARTS = (() => {
  // Body: a long barrel, x forward, ground at y -4.1. The keel of the chest hangs low and goes tan at the front.
  const body = loft(part(1), "x", [
    [-5.9, 0.3, 0, 1.15, 1.05], [-5.3, 0.15, 0, 1.75, 1.55], [-3.9, 0.05, 0, 1.85, 1.65], [-1.4, 0.15, 0, 1.7, 1.6],
    [1.2, 0.0, 0, 1.85, 1.65], [3.3, -0.3, 0, 2.15, 1.7], [4.8, 0.0, 0, 1.85, 1.5], [5.6, 0.45, 0, 1.1, 1.0],
  ], 8, (i, up, side) => (i >= 5 && up < -0.2 && Math.abs(side) < 0.9) || (i === 7 && up < 0.3) ? POINT : COAT, [0.3, 0.4]);
  // The neck, from the shoulders up to the back of the head.
  loft(body, "x", [[3.8, 0.8, 0, 1.35, 1.2], [4.9, 1.7, 0, 1.2, 1.0], [5.8, 2.5, 0, 0.95, 0.85]], 8,
    (i, up) => (up < -0.5 && i >= 0 ? POINT : COAT), [0.2, 0.2]);

  // Head, about its pivot on the neck: a round skull, then a long snout with a tan muzzle and a dark nose.
  const head = loft(part(2), "x", [
    [-0.7, 0.75, 0, 0.9, 0.8], [0.0, 0.85, 0, 1.4, 1.2], [0.9, 0.9, 0, 1.5, 1.25], [1.7, 0.75, 0, 1.25, 1.05],
    [2.5, 0.35, 0, 0.82, 0.72], [3.5, 0.15, 0, 0.66, 0.58], [4.3, 0.02, 0, 0.52, 0.46],
  ], 8, (i, up) => (i === 6 ? NOSE : i >= 3 && up < -0.3 ? POINT : i >= 1 && i <= 2 && up < -0.75 ? POINT : COAT), [0.3, 0.35]);

  // Ears: flat leaves, hung from the skull, long enough to reach the jaw.
  const ear = (id) => {
    const p = part(id);
    p.two = true;
    const pts = [[-0.55, 0.05], [0.5, 0.15], [0.78, -0.9], [0.62, -2.0], [0.15, -2.55], [-0.4, -2.3], [-0.72, -1.2]];
    const c = vert(p, 0, -1.2, 0);
    const ids = pts.map(([x, y]) => vert(p, x, y, 0));
    for (let k = 0; k < ids.length; k++) tri(p, c, ids[k], ids[(k + 1) % ids.length], EAR, [0, -1.2, -1]);
    return p;
  };

  // Legs, about the hip: short, a little thicker at the top, tan paws stepping forward.
  const leg = (id, back) => loft(part(id), "y", back
    ? [[0.6, 0.1, 0, 0.95, 0.62], [-0.8, 0.05, 0, 0.8, 0.55], [-1.65, -0.1, 0, 0.5, 0.44], [-2.15, 0.0, 0, 0.48, 0.44], [-2.6, 0.25, 0, 0.6, 0.52]]
    : [[0.3, 0.0, 0, 0.72, 0.6], [-1.2, 0.0, 0, 0.54, 0.48], [-2.1, 0.05, 0, 0.48, 0.44], [-2.6, 0.3, 0, 0.62, 0.52]],
  6, (i) => (i >= (back ? 3 : 2) ? POINT : COAT), [0.25, 0.15]);

  // The tail, out of the rump and curving up.
  const tail = loft(part(9), "x", [[0.4, 0, 0, 0.5, 0.46], [-1.0, 0.3, 0, 0.4, 0.37], [-2.2, 0.9, 0, 0.3, 0.28], [-3.0, 1.75, 0, 0.18, 0.17]], 5, ALL(COAT), [0.2, 0.9]);

  return { body, head, earR: ear(3), earL: ear(4), legs: [leg(5, false), leg(6, false), leg(7, true), leg(8, true)], tail };
})();

const HEAD_AT = [5.6, 2.3, 0];
const EAR_AT = [0.05, 1.45, 1.0];
const HIPS = [[3.5, -0.95, 1.0], [3.5, -0.95, -1.0], [-4.2, -0.95, 1.0], [-4.2, -0.95, -1.0]];
const TAIL_AT = [-5.6, 0.75, 0];
const GROUND = -3.55;

// ---- Transforms: 3x4 matrices, row-major [r00 r01 r02 tx, r10 r11 r12 ty, r20 r21 r22 tz].

function mul(A, B) {
  const o = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 4 + c] = A[r * 4] * B[c] + A[r * 4 + 1] * B[4 + c] + A[r * 4 + 2] * B[8 + c];
    o[r * 4 + 3] = A[r * 4] * B[3] + A[r * 4 + 1] * B[7] + A[r * 4 + 2] * B[11] + A[r * 4 + 3];
  }
  return o;
}
const T = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const rad = (d) => (d * Math.PI) / 180;
// Turning about y: positive turns the nose (+x) towards the viewer (+z).
const Ry = (d) => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0]; };
// About z: positive lifts +x (nose up, a leg's foot forward).
const Rz = (d) => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0]; };
// About x: positive tips +y towards the viewer.
const Rx = (d) => { const c = Math.cos(rad(d)), s = Math.sin(rad(d)); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0]; };
const chain = (...ms) => ms.reduce(mul);

// ---- The shot's poses, in rows.

const clamp = (k) => (k < 0 ? 0 : k > 1 ? 1 : k);
const out3 = (k) => 1 - (1 - clamp(k)) ** 3;
const inOut = (k) => { k = clamp(k); return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2; };
const back = (k) => { k = clamp(k); const c = 1.9; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2; };
const lerp = (a, b, k) => a + (b - a) * k;

/** Chipolata's pose at row r of the shot; `still` is Calm's one frame. */
export function poseAt(r, still = false) {
  if (still) r = 34;
  const leaving = r >= CUE.leave;
  // Turns into view: from behind, over the far shoulder, round to three quarters on.
  let yaw = lerp(-160, 25, out3((r - CUE.appear) / (CUE.turned - CUE.appear)));
  if (leaving) yaw = lerp(25, -60, inOut((r - CUE.leave) / 3));
  let scale = lerp(0.55, 1, out3((r - CUE.appear) / 6));
  let rise = 0;
  if (leaving) { const k = clamp((r - CUE.leave - 2) / (CUE.gone - CUE.leave - 2)); scale = lerp(1, 0.04, k * k); rise = 7 * k; }
  // Trots in place: diagonal pairs, a stride every 4 rows; and again on the way out.
  let env = 0, phase = 0;
  if (r >= CUE.trot && r < CUE.stop + 1) { env = clamp(r - CUE.trot) * clamp(CUE.stop + 1 - r); phase = ((r - CUE.trot) * Math.PI) / 2; }
  if (leaving) { env = clamp((r - CUE.leave - 1.5) / 1.5); phase = ((r - CUE.leave) * Math.PI) / 2; }
  const swing = 28 * env * Math.sin(phase);
  // Ears: hanging, flopping with the trot, lifting on the stop, settling half way.
  let ears = 14 + 10 * env * Math.sin(phase + 0.7);
  if (r >= CUE.ears && !leaving) ears = lerp(14, 36, back((r - CUE.ears) / 3)) - 8 * inOut((r - 30) / 6);
  if (leaving) ears = lerp(28, 14, clamp((r - CUE.leave) / 2));
  // Looks at you: the head comes round and tilts.
  let look = inOut((r - CUE.look) / 4);
  if (leaving) look = 1 - inOut((r - CUE.leave) / 1.5);
  const wag = still ? 12 : r < CUE.ears ? 22 * Math.sin(r * Math.PI) * Math.max(env, 0.3) : 24 * Math.sin((r * Math.PI * 2) / 3);
  return {
    yaw, scale, rise, swing, ears,
    headYaw: 44 * look, headRoll: -14 * look, headPitch: 5 * look,
    wag, blink: !still && ((r >= 40 && r < 40.8) || (r >= 51 && r < 51.8)), tongue: look > 0.9 && !leaving,
  };
}

// ---- The rasteriser. One set of buffers the size of the screen in pixels, reused frame to frame.

const ELEV = 14, D = 30;
const LX = -0.5, LY = 0.55, LZ = 0.67; // the light, from up and to the left, in view space
let W = 0, H = 0, depth, ids, col, out;

function buffers(w, h) {
  if (w === W && h === H) return;
  W = w; H = h;
  depth = new Float32Array(w * h).fill(-Infinity);
  ids = new Uint8Array(w * h);
  col = new Int32Array(w * h).fill(-1);
  out = new Int32Array(w * h).fill(-1);
}

function shade(mat, l) {
  if (mat === POINT) return TAN;
  if (mat === NOSE) return DEEP;
  if (mat === EAR) return l > 0.5 ? QUIET : SOFT;
  return l > 0.93 ? QUIET : l > 0.72 ? SOFT : l > 0.1 ? INK : DEEP;
}

/**
 * Draws Chipolata at row r of the shot into cells. `ground` is the paper under the dog (its shadow takes
 * paper-deep); `paperName` picks the silhouette line: ink on day paper, the mascot's keyline on night.
 */
export function drawChip(cells, shot, r, P, { still = false } = {}) {
  // The dog keeps its own clock of a drawing every 80 ms (two thirds of a row), like a hand-drawn cartoon on twos:
  // a turning dog repaints most of its cells, and this holds it inside the bytes budget.
  const p = poseAt(Math.floor(r * 1.5) / 1.5, still);
  if (p.scale < 0.05) return;
  buffers(cells.w, cells.h * 2);
  const s = shot.s * p.scale;
  const ox = shot.cx - 0.6 * s, oy = shot.groundPy - p.rise * shot.s / 4.2 + GROUND * s;
  const view = chain(Rx(ELEV), Ry(p.yaw));
  const head = chain(view, T(...HEAD_AT), Ry(p.headYaw), Rz(p.headPitch), Rx(p.headRoll));
  // Lifted ears ride up at the base and tip forward a little.
  const up = clamp((p.ears - 14) / 22), lift = EAR_AT[1] + 0.35 * up, perk = -8 + 14 * up;
  const parts = [
    [PARTS.body, view],
    [PARTS.head, head],
    [PARTS.earR, chain(head, T(EAR_AT[0], lift, EAR_AT[2]), Rx(-p.ears), Rz(perk))],
    [PARTS.earL, chain(head, T(EAR_AT[0], lift, -EAR_AT[2]), Rx(p.ears), Rz(perk))],
    [PARTS.tail, chain(view, T(...TAIL_AT), Ry(p.wag), Rz(-10))],
    ...PARTS.legs.map((leg, i) => [leg, chain(view, T(...HIPS[i]), Rz((i === 0 || i === 3 ? 1 : -1) * p.swing))]),
  ];
  let x0 = W, y0 = H, x1 = -1, y1 = -1, bodyX0 = 0, bodyX1 = 0;
  const sx = [], sy = [], sz = [];
  for (const [mesh, M] of parts) {
    const V = mesh.v, n = V.length / 3;
    sx.length = sy.length = sz.length = 0;
    for (let i = 0; i < n; i++) {
      const x = V[i * 3], y = V[i * 3 + 1], z = V[i * 3 + 2];
      const cx = M[0] * x + M[1] * y + M[2] * z + M[3], cy = M[4] * x + M[5] * y + M[6] * z + M[7], cz = M[8] * x + M[9] * y + M[10] * z + M[11];
      const f = D / (D - cz);
      sx.push(ox + s * cx * f); sy.push(oy - s * cy * f); sz.push(cz);
    }
    const t = mesh.t;
    for (let k = 0; k < t.length; k += 3) {
      const a = t[k], b = t[k + 1], c = t[k + 2];
      // The face's normal in view space, from the transformed corners (screen y runs down).
      const ux = sx[b] - sx[a], uy = sy[a] - sy[b], uz = (sz[b] - sz[a]) * s;
      const wx = sx[c] - sx[a], wy = sy[a] - sy[c], wz = (sz[c] - sz[a]) * s;
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      if (nz < 0) { if (!mesh.two) continue; nx = -nx; ny = -ny; nz = -nz; }
      const l = (nx * LX + ny * LY + nz * LZ) / len;
      const bb = fill(sx[a], sy[a], sz[a], sx[b], sy[b], sz[b], sx[c], sy[c], sz[c], shade(mesh.m[k / 3], l), mesh.id);
      if (bb) { x0 = Math.min(x0, bb[0]); y0 = Math.min(y0, bb[1]); x1 = Math.max(x1, bb[2]); y1 = Math.max(y1, bb[3]); }
    }
    if (mesh === PARTS.body) { bodyX0 = x0; bodyX1 = x1; }
  }
  if (x1 < 0) return;
  decals(head, ox, oy, s, p);
  // The shadow, under the body on the ground.
  const shadow = [(bodyX0 + bodyX1) / 2, shot.groundPy - p.rise * shot.s / 4.2 + 0.5, Math.max(1.5, (bodyX1 - bodyX0) * 0.4), Math.max(0.8, 1.2 * p.scale)];
  x0 = Math.max(0, Math.min(x0, Math.floor(shadow[0] - shadow[2])) - 1); x1 = Math.min(W - 1, Math.max(x1, Math.ceil(shadow[0] + shadow[2])) + 1);
  y0 = Math.max(0, y0 - 1); y1 = Math.min(H - 1, Math.max(y1, Math.ceil(shadow[1] + shadow[3])) + 1);
  lines(x0, y0, x1, y1, P.paperName === "day" ? INK : KEYLINE, P.paperDeep, shadow);
  // Into the cells, two pixels a cell; clear pixels keep the paper.
  for (let cy = y0 >> 1; cy <= y1 >> 1; cy++) {
    for (let cx = x0; cx <= x1; cx++) {
      const top = out[cy * 2 * W + cx], bot = cy * 2 + 1 < H ? out[(cy * 2 + 1) * W + cx] : -1;
      if (top === -1 && bot === -1) continue;
      const g = cells.bgAt(cx, cy);
      if (top !== -1 && bot !== -1) cells.put(cx, cy, 0x2580, top, bot);
      else if (top !== -1) cells.put(cx, cy, 0x2580, top, g);
      else cells.put(cx, cy, 0x2584, bot, g);
    }
  }
  for (let y = y0; y <= y1; y++) {
    const i = y * W;
    depth.fill(-Infinity, i + x0, i + x1 + 1); ids.fill(0, i + x0, i + x1 + 1);
    col.fill(-1, i + x0, i + x1 + 1); out.fill(-1, i + x0, i + x1 + 1);
  }
}

/** Fills one triangle into the buffers, nearest wins. Returns its pixel box, or null. */
function fill(ax, ay, az, bx, by, bz, cx, cy, cz, colour, id) {
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-6) return null;
  const px0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), px1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
  const py0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), py1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  if (px0 > px1 || py0 > py1) return null;
  const inv = 1 / area;
  for (let py = py0; py <= py1; py++) {
    const y = py + 0.5;
    for (let px = px0; px <= px1; px++) {
      const x = px + 0.5;
      const w0 = ((cx - bx) * (y - by) - (cy - by) * (x - bx)) * inv;
      const w1 = ((ax - cx) * (y - cy) - (ay - cy) * (x - cx)) * inv;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * az + w1 * bz + w2 * cz, i = py * W + px;
      if (z <= depth[i]) continue;
      depth[i] = z; col[i] = colour; ids[i] = id;
    }
  }
  return [px0, py0, px1, py1];
}

/**
 * The ink pass. Outside the dog, a pixel touching it takes the silhouette line. Inside, a pixel with a nearer
 * part (or a fold of its own part well in front) beside it takes a dark line, so legs, ears and head read apart.
 */
function lines(x0, y0, x1, y1, edge, shadowColour, [sx, sy, rx, ry]) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * W + x;
      let near = false, touch = false;
      for (const j of [i - 1, i + 1, i - W, i + W]) {
        if (j < 0 || j >= W * H || (j === i - 1 && x === 0) || (j === i + 1 && x === W - 1)) continue;
        if (!ids[j]) continue;
        touch = true;
        if (ids[i] && depth[j] - depth[i] > (ids[j] !== ids[i] ? 0.3 : 1.4)) near = true;
      }
      if (!ids[i]) {
        const dx = (x + 0.5 - sx) / rx, dy = (y + 0.5 - sy) / ry;
        out[i] = touch ? edge : dx * dx + dy * dy <= 1 ? shadowColour : -1;
      } else out[i] = near ? DEEP : col[i];
    }
  }
  // Decals painted into col after the fill land here too: they sit in a second pass.
  for (const [x, y, c] of marks) { const i = y * W + x; if (x >= x0 && x <= x1 && y >= y0 && y <= y1) out[i] = c; }
  marks.length = 0;
}

// The face: eyes with a glint, tan brows, a nose, and a tongue once it's looking at you. Painted after the ink pass.
const marks = [];
function decals(M, ox, oy, s, p) {
  const spot = (x, y, z, nx, ny, nz, r, colour, glint) => {
    const cx = M[0] * x + M[1] * y + M[2] * z + M[3], cy = M[4] * x + M[5] * y + M[6] * z + M[7], cz = M[8] * x + M[9] * y + M[10] * z + M[11];
    const facing = M[8] * nx + M[9] * ny + M[10] * nz;
    if (facing < 0.12) return;
    const f = D / (D - cz), px = ox + s * cx * f, py = oy - s * cy * f, rp = r * s * f;
    const reach = Math.max(0.5, rp);
    for (let y = Math.floor(py - reach); y <= Math.ceil(py + reach); y++) {
      for (let x = Math.floor(px - reach); x <= Math.ceil(px + reach); x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const dx = x + 0.5 - px, dy = y + 0.5 - py;
        if (rp < 0.9 ? x !== Math.floor(px) || y !== Math.floor(py) : dx * dx + dy * dy > rp * rp) continue;
        const i = y * W + x;
        if (!ids[i] || depth[i] - cz > 0.7) continue;
        marks.push([x, y, glint && (rp < 0.9 || (dx < -0.2 && dy < -0.2)) ? PAPER : colour]);
      }
    }
  };
  for (const side of [1, -1]) {
    spot(1.1, 1.75, side * 0.95, 0.2, 0.75, side * 0.65, 0.3, TAN, false); // brow
    if (!p.blink) spot(1.3, 1.22, side * 1.08, 0.4, 0.25, side * 0.88, 0.42, DEEP, true); // eye
  }
  spot(4.7, 0.08, 0, 1, 0.15, 0, 0.36, DEEP, false); // nose
  if (p.tongue) spot(3.7, -0.5, 0, 0.5, -0.55, 0.7, 0.26, ROSE, false);
}
