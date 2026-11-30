// Small charts in the Sketchbook look: a sparkline, labelled bars, a key number and one stacked bar.
// Hand-made SVG, no chart library. Geometry sits in SVG attributes, never in inline styles, and there
// are no hooks, so each renders on the server and adds little to the client. Every wrapper is a span,
// so a chart fits inside a tile's link or a paragraph. Each states its numbers in words for screen
// readers and shows a plain number beside the shape. Ported from makersketch's dashboard
// (app/tabs/overview.tsx: CountBars, LoadTrend and the "→ steady" trend words).
import type { Point } from "../history";
import "./charts.css";

type Good = "up" | "down";
type Tone = "ok" | "warn" | "bad";

const formats = [2, 1, 0].map((digits) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: digits, signDisplay: "negative" }));

/** A number for people: two decimals under 10, one under 100, none above. Never "NaN". */
export function fmt(v: number) {
  if (!Number.isFinite(v)) return "no data";
  const a = Math.abs(v);
  return formats[a < 10 ? 0 : a < 100 ? 1 : 2]!.format(v);
}

const withUnit = (v: number, unit?: string) => (unit && Number.isFinite(v) ? `${fmt(v)}${unit === "%" ? "" : " "}${unit}` : fmt(v));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A time span in words, at the coarsest unit that still says something. */
function span(ms: number) {
  const hours = ms / 3_600_000;
  if (hours < 2) return plural(Math.max(1, Math.round(ms / 60_000)), "minute");
  return hours < 48 ? plural(Math.round(hours), "hour") : plural(Math.round(hours / 24), "day");
}

/** Said when there is nothing to draw. The label goes to screen readers so they know what is empty. */
function Quiet({ label, words = "no data yet" }: { label: string; words?: string }) {
  return (
    <span className="chart chart-none">
      <span className="chart-sr">{label}: </span>
      {words}
    </span>
  );
}

// The sparkline's drawing box. It stretches to its box, so strokes use non-scaling-stroke in the CSS.
const W = 100;
const H = 32;
const r1 = (n: number) => Math.round(n * 10) / 10;

// core/history.ts writes every key at least hourly while the server runs, so a step over two hours means
// nothing was recorded. A coarser series (one point a day, a long window thinned) has longer steps, so
// there a gap is a step half again as long as its usual one.
const HOUR = 3_600_000;
function gapOver(pts: Point[]) {
  const steps = pts.slice(1).map((p, i) => p.t - pts[i]!.t).filter((s) => s > 0).sort((a, b) => a - b);
  return Math.max(2 * HOUR, 1.5 * (steps[Math.floor(steps.length / 2)] ?? 0));
}

/** One stretch of the line with no gap in it: its points, and where it starts and ends across. */
type Run = { points: string; from: number; to: number; n: number };
type Trend = { runs: Run[]; end: [number, number]; n: number; last: number; delta: number; spanMs: number; tone: Tone | ""; sentence: string };

/** A series as a line and as words, or null when it holds no finite point. */
function trend(points: Point[], label: string, good?: Good, unit?: string): Trend | null {
  const pts = points.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v)).sort((a, b) => a.t - b.t);
  const first = pts[0];
  const last = pts.at(-1);
  if (!first || !last) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    lo = Math.min(lo, p.v);
    hi = Math.max(hi, p.v);
  }
  const spanMs = last.t - first.t;
  // By time, so a gap in the record keeps its width; by order when every point shares a time.
  const x = (p: Point, i: number) => (spanMs > 0 ? ((p.t - first.t) / spanMs) * W : pts.length > 1 ? (i / (pts.length - 1)) * W : W);
  // A flat series sits mid-height; otherwise two units of room top and bottom for the stroke.
  const y = (v: number) => (hi > lo ? 2 + (1 - (v - lo) / (hi - lo)) * (H - 4) : H / 2);
  const over = gapOver(pts);
  const runs: Run[] = [];
  pts.forEach((p, i) => {
    const at = `${r1(x(p, i))},${r1(y(p.v))}`;
    const run = runs.at(-1);
    if (run && p.t - pts[i - 1]!.t <= over) Object.assign(run, { points: `${run.points} ${at}`, to: r1(x(p, i)), n: run.n + 1 });
    else runs.push({ points: at, from: r1(x(p, i)), to: r1(x(p, i)), n: 1 });
  });
  const gaps = runs.length - 1;
  const delta = last.v - first.v;
  const rising = delta > 0;
  const tone: Tone | "" = !good || delta === 0 ? "" : rising === (good === "up") ? "ok" : "warn";
  const v = (n: number) => withUnit(n, unit);
  const change = delta === 0 ? `unchanged from ${v(first.v)}` : `${rising ? "up" : "down"} ${v(Math.abs(delta))} from ${v(first.v)}`;
  const sentence =
    pts.length === 1
      ? `${label}: ${v(last.v)} now, one reading so far.`
      : `${label}: ${v(last.v)} now, ${change}${spanMs > 0 ? ` over ${span(spanMs)}` : ""}; low ${v(lo)}, high ${v(hi)}, ${pts.length} readings${gaps ? ` with ${plural(gaps, "gap")}` : ""}.`;
  return { runs, end: [r1(x(last, pts.length - 1)), r1(y(last.v))], n: pts.length, last: last.v, delta, spanMs, tone, sentence };
}

function Line({ t }: { t: Trend }) {
  const [ex, ey] = t.end;
  return (
    <svg className="chart-line" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <line className="chart-base" x1="0" x2={W} y1={H} y2={H} />
      {/* Each run is drawn on its own, so a gap in the record stays empty instead of joined across. A
          lone point between gaps is a zero-length line, which its round caps draw as a dot. */}
      {t.n > 1 &&
        t.runs.map((run, i) => (
          <g key={i}>
            {run.n > 1 && <polygon className="chart-area" points={`${run.from},${H} ${run.points} ${run.to},${H}`} />}
            <polyline className="chart-stroke" points={run.n > 1 ? run.points : `${run.points} ${run.points}`} />
          </g>
        ))}
      {/* A zero-length line with a round cap: a dot that stays round however the box stretches. */}
      <line className="chart-dot" x1={ex} y1={ey} x2={ex} y2={ey} />
    </svg>
  );
}

/** The change from first to last: an arrow and the amount, toned by `good`, then the time it covers. */
function Delta({ t }: { t: Trend }) {
  if (t.n < 2) return null;
  const words = t.delta === 0 ? "→ steady" : `${t.delta > 0 ? "↑" : "↓"} ${fmt(Math.abs(t.delta))}`;
  return (
    <span className="chart-delta">
      <b className={t.tone || undefined}>{words}</b>
      {t.spanMs > 0 && ` ${span(t.spanMs)}`}
    </span>
  );
}

/** A series as a line, its latest number beside it and the change over the span. */
export function Sparkline({ points, label, good }: { points: Point[]; label: string; good?: Good }) {
  const t = trend(points, label, good);
  if (!t) return <Quiet label={label} />;
  return (
    <span className="chart spark" role="img" aria-label={t.sentence}>
      <Line t={t} />
      <b className="chart-num">{fmt(t.last)}</b>
      <Delta t={t} />
    </span>
  );
}

/** One labelled bar per row on a shared scale from zero, each with its number. */
export function Bars({ bars, label, unit }: { bars: { label: string; value: number; tone?: Tone }[]; label: string; unit?: string }) {
  if (!bars.length) return <Quiet label={label} />;
  const max = Math.max(0, ...bars.map((b) => (Number.isFinite(b.value) ? b.value : 0)));
  const sentence = `${label}: ${bars.map((b) => `${b.label} ${withUnit(b.value, unit)}`).join(", ")}.`;
  return (
    <span className="chart bars" role="img" aria-label={sentence}>
      {bars.map((b, i) => {
        const share = max > 0 && Number.isFinite(b.value) && b.value > 0 ? (b.value / max) * 100 : 0;
        return (
          <span key={`${i}:${b.label}`} className="chart-row">
            <span className="chart-label">{b.label}</span>
            <span className="chart-track">
              <svg aria-hidden="true" focusable="false">
                {/* Any value above zero shows a sliver, so it never reads as none. */}
                {share > 0 && <rect className={`chart-fill ${b.tone ?? ""}`} width={`${r1(Math.max(share, 2))}%`} height="100%" rx="5" />}
              </svg>
            </span>
            <b className="chart-num">
              {fmt(b.value)}
              {unit && Number.isFinite(b.value) && <small>{unit}</small>}
            </b>
          </span>
        );
      })}
    </span>
  );
}

/** A key number with its label, an optional line of its trend and a hint underneath. */
export function Kpi({ label, value, unit, trend: series, good, hint }: { label: string; value: number | string; unit?: string; trend?: Point[]; good?: Good; hint?: string }) {
  const known = typeof value === "string" || Number.isFinite(value);
  const t = series && known ? trend(series, label, good, unit) : null;
  return (
    <span className="chart kpi">
      <span className="kpi-label">{label}</span>
      {known ? (
        <span className="kpi-value">
          <b>{typeof value === "number" ? fmt(value) : value}</b>
          {unit && <small>{unit}</small>}
        </span>
      ) : (
        <Quiet label={label} />
      )}
      {t ? (
        <span className="chart spark" role="img" aria-label={t.sentence}>
          <Line t={t} />
          <Delta t={t} />
        </span>
      ) : (
        series && known && <Quiet label={`${label} trend`} words="no trend yet" />
      )}
      {hint && <span className="kpi-hint">{hint}</span>}
    </span>
  );
}

/** One stacked bar: how a whole divides into parts, with a key of each part's number and share. */
export function Split({ parts, label }: { parts: { label: string; value: number; tone: Tone | "idle" }[]; label: string }) {
  if (!parts.length) return <Quiet label={label} />;
  const vals = parts.map((p) => (Number.isFinite(p.value) && p.value > 0 ? p.value : 0));
  const total = vals.reduce((a, b) => a + b, 0);
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 100) : 0);
  const sentence = `${label}: ${fmt(total)} in all; ${parts.map((p, i) => `${p.label} ${fmt(vals[i]!)} (${pct(vals[i]!)}%)`).join(", ")}.`;
  let x = 0;
  return (
    <span className="chart split" role="img" aria-label={sentence}>
      <span className="split-bar">
        <svg aria-hidden="true" focusable="false">
          {parts.map((p, i) => {
            const w = total > 0 ? (vals[i]! / total) * 100 : 0;
            const at = x;
            x += w;
            return w > 0 && <rect key={`${i}:${p.label}`} className={`chart-fill ${p.tone}`} x={`${r1(at)}%`} width={`${r1(w)}%`} height="100%" />;
          })}
        </svg>
      </span>
      <span className="split-keys">
        {parts.map((p, i) => (
          <span key={`${i}:${p.label}`} className="chart-key">
            <i className={`chart-swatch ${p.tone}`} />
            {p.label} <b>{fmt(vals[i]!)}</b>
            {total > 0 && <small>{pct(vals[i]!)}%</small>}
          </span>
        ))}
      </span>
    </span>
  );
}
