// Numbers over time, for trends on the Overview and in modules. A module's `record` hands the sampler
// numbers; this keeps them as JSON lines, one file per key, under the kitchen's ignored
// `.scratch/dash/history/`. Makersketch kept its machine trend in memory (lib/machine.ts), so it
// restarted with the server; this one survives restarts.
//
// A key is written at most once per 15 minutes, and then only when its value changed or an hour
// passed, so while the server runs every key gets a point at least hourly. The charts read a longer
// silence as the server being down (core/ui/charts.tsx, gapOver). Points older than 90 days are
// dropped. A write appends one line; a crash mid-append leaves a partial last line, which the next
// load cuts off, so a crash loses at most that line.
import fs from "node:fs";
import path from "node:path";

/** One number at one time. `t` is ms since the epoch. */
export interface Point {
  t: number;
  v: number;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const GAP = 15 * MINUTE;
const STALE = 60 * MINUTE;
const KEEP = 90 * DAY;
// A file is rewritten once its oldest point is a day past the limit, so pruning runs daily, not every write.
const PRUNE = KEEP + DAY;
// Most points one series sends to the page: a sparkline needs no more, and sections stay small.
const MAX_POINTS = 240;
// `<moduleId>.<name>`: the key is a file name, so no slashes and no `..`.
const KEY = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;

/** A store of series in one folder. Writes are synchronous and never throw: a failed write is warned about and kept in memory. */
export interface History {
  /** Records each value at `t` where the thinning rules allow. Bad keys and values that are not finite are skipped. */
  record(values: Record<string, number>, t: number): void;
  /** Each key's points from the last `days` days up to `t`, at most 240. */
  read(keys: readonly string[], days: number, t: number): Record<string, Point[]>;
}

export function createHistory(dir: string): History {
  const series = new Map<string, Point[]>();
  let swept = false;
  const fileOf = (key: string) => path.join(dir, `${key}.jsonl`);
  const line = (p: Point) => `${JSON.stringify({ t: p.t, v: p.v })}\n`;

  function warn(key: string, error: unknown) {
    console.warn(`history: ${key}: ${error instanceof Error ? error.message : String(error)}`);
  }

  /** Drops points past 90 days and rewrites the file whole: a crash leaves the old file or the new one. */
  function prune(key: string, points: Point[], t: number) {
    if (!points.length || points[0]!.t >= t - PRUNE) return;
    const kept = points.filter((p) => p.t >= t - KEEP);
    points.splice(0, points.length, ...kept);
    try {
      const tmp = `${fileOf(key)}.tmp`;
      fs.writeFileSync(tmp, kept.map(line).join(""));
      fs.renameSync(tmp, fileOf(key));
    } catch (error) {
      warn(key, error);
    }
  }

  function load(key: string, t: number): Point[] {
    const known = series.get(key);
    if (known) return known;
    const points: Point[] = [];
    series.set(key, points);
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(fileOf(key));
    } catch {
      return points; // nothing recorded yet
    }
    const end = bytes.lastIndexOf(0x0a) + 1;
    for (const text of bytes.toString("utf8", 0, end).split("\n")) {
      if (!text) continue;
      try {
        const p = JSON.parse(text) as Partial<Point>;
        if (Number.isFinite(p.t) && Number.isFinite(p.v) && (!points.length || p.t! >= points.at(-1)!.t)) points.push({ t: p.t!, v: p.v! });
      } catch {
        // a damaged line costs only itself
      }
    }
    if (end < bytes.length) {
      try {
        fs.truncateSync(fileOf(key), end); // the partial line a crash left, so the next append starts clean
      } catch (error) {
        warn(key, error);
      }
    }
    prune(key, points, t);
    return points;
  }

  /** Once per process: loading every file prunes the keys no module records any more. */
  function sweep(t: number) {
    swept = true;
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const key = name.slice(0, -".jsonl".length);
      if (name.endsWith(".jsonl") && KEY.test(key)) load(key, t);
    }
  }

  function record(values: Record<string, number>, t: number) {
    if (!swept) sweep(t);
    for (const [key, v] of Object.entries(values)) {
      if (!KEY.test(key) || !Number.isFinite(v)) continue;
      const points = load(key, t);
      const last = points.at(-1);
      // A negative gap (the clock went back) is under GAP too, so it is skipped.
      if (last && (t - last.t < GAP || (v === last.v && t - last.t < STALE))) continue;
      const p = { t, v };
      points.push(p);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(fileOf(key), line(p));
      } catch (error) {
        warn(key, error);
      }
      prune(key, points, t);
    }
  }

  // A long window keeps the last point in each of 240 equal slices.
  function read(keys: readonly string[], days: number, t: number): Record<string, Point[]> {
    const out: Record<string, Point[]> = {};
    const from = t - days * DAY;
    const width = (t - from) / MAX_POINTS;
    for (const key of keys) {
      const points = KEY.test(key) && days > 0 ? load(key, t).filter((p) => p.t >= from && p.t <= t) : [];
      if (points.length <= MAX_POINTS) {
        out[key] = points;
        continue;
      }
      const thin: Point[] = [];
      let slice = -1;
      for (const p of points) {
        const s = Math.min(MAX_POINTS - 1, Math.floor((p.t - from) / width));
        if (s === slice) thin[thin.length - 1] = p;
        else thin.push(p), (slice = s);
      }
      out[key] = thin;
    }
    return out;
  }

  return { record, read };
}
