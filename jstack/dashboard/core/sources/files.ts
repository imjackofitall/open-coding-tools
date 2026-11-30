// Ported from makersketch's dashboard lib/files.ts. The only change: a read takes the root it is
// relative to, and names the file by that relative path, so no kitchen path lives here.
import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";
import type { Lines, Read } from "../contract";

/** size:mtime, or "-" when the file is missing: the change signature for the live stream. */
export function stamp(file: string): string {
  try {
    const s = fs.statSync(file);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "-";
  }
}

/** The absolute file and the name the page shows for it. */
const where = (root: string, rel: string) => {
  const file = path.resolve(root, rel);
  return { file, shown: path.relative(root, file) || "." };
};

// One parse per file version, so a file mid-write keeps its last good parse.
const cache = new Map<string, { sig: string; result: Read<unknown> }>();

function cached<T>(kind: string, root: string, rel: string, parse: (text: string, shown: string) => Read<T>): Read<T> {
  const { file, shown } = where(root, rel);
  const sig = stamp(file);
  const hit = cache.get(kind + file);
  if (hit?.sig === sig) return hit.result as Read<T>;
  if (sig === "-") return { ok: false, file: shown, why: "missing" };
  let result: Read<T>;
  try {
    result = parse(fs.readFileSync(file, "utf8"), shown);
  } catch (e) {
    result = { ok: false, file: shown, why: `unreadable: ${(e as Error).message}` };
  }
  // A half-written JSON file: keep the last good parse rather than flashing missing.
  if (!result.ok && hit?.result.ok) return hit.result as Read<T>;
  cache.set(kind + file, { sig, result });
  return result;
}

const why = (e: z.ZodError) => e.issues.slice(0, 2).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");

// A parse is cached per schema: the same file read through another schema is parsed again.
const schemas = new WeakMap<object, number>();
let nextSchema = 0;

/** A JSON file through its schema. */
export function readJson<T>(root: string, rel: string, schema: z.ZodType<T>): Read<T> {
  if (!schemas.has(schema)) schemas.set(schema, nextSchema++);
  return cached(`json${schemas.get(schema)}:`, root, rel, (text, file) => {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, file, why: "not valid JSON" };
    }
    const r = schema.safeParse(data);
    return r.success ? { ok: true, file, value: r.data } : { ok: false, file, why: `fails its schema (${why(r.error)})` };
  });
}

/** JSON lines through a schema. Lines that aren't JSON (npm banners, a partial last line) are
 *  skipped; lines that are JSON but fail the schema are counted in `rejected`, never guessed at. */
export function readLines<T>(root: string, rel: string, schema: z.ZodType<T>): Read<Lines<T>> {
  if (!schemas.has(schema)) schemas.set(schema, nextSchema++);
  return cached(`lines${schemas.get(schema)}:`, root, rel, (text, file) => {
    const rows: T[] = [];
    let rejected = 0;
    for (const line of text.split("\n")) {
      if (!line.startsWith("{")) continue;
      let data: unknown;
      try {
        data = JSON.parse(line);
      } catch {
        continue;
      }
      const r = schema.safeParse(data);
      if (r.success) rows.push(r.data);
      else rejected++;
    }
    return { ok: true, file, value: { rows, rejected } };
  });
}

/** A text file as is; a byte limit reads a bounded plain file without retaining a stale good value. */
export function readText(root: string, rel: string, maxBytes?: number): Read<string> {
  if (maxBytes === undefined) return cached("text:", root, rel, (text, file) => ({ ok: true, file, value: text }));
  const { file, shown } = where(root, rel);
  try {
    // Non-blocking, so a FIFO in the path is refused rather than hanging the sampler.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) throw new Error("not a plain file");
      const bytes = Buffer.alloc(maxBytes + 1);
      let used = 0, read: number;
      while (used < bytes.length && (read = fs.readSync(fd, bytes, used, bytes.length - used, null))) used += read;
      if (used > maxBytes) throw new Error(`larger than ${maxBytes} bytes`);
      return { ok: true, file: shown, value: bytes.toString("utf8", 0, used) };
    } finally { fs.closeSync(fd); }
  } catch (error) {
    return { ok: false, file: shown, why: `unreadable: ${(error as Error).message}` };
  }
}

/** File names in a folder, or none if it's missing. */
export function list(dir: string): string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}
