// The display reads the [paths.shared] table of kitchen.config. Its paths are relative to the repo root.
// Node has no TOML reader and one table
// is not worth a dependency, so this is a small one, the subset jstack/hooks/no-paid-route.sh reads: tables,
// dotted keys, strings, arrays and inline tables in full; any other value it checks the shape of and keeps as
// written. Anything it cannot read fails the whole file, so a half-read config never passes for a whole one.
//
// Requirement: DASH-53 kitchen.config's shared paths are read whole, or the read fails naming the file
// The reader SHALL return every key of [paths.shared] in a kitchen.config that uses tables, comments, multi-line
// arrays and inline tables, and MUST fail, naming kitchen.config and why, for a file that is missing, is not
// TOML, repeats a key, or holds a [paths.shared] value that is not a string. A file with no [paths.shared] has
// no shared paths.
// Scenario: WHEN kitchen.config holds other tables, comments and multi-line arrays THEN [paths.shared] reads in full.
// Scenario: WHEN a key repeats or a string never ends THEN the read fails, naming the line.
// Relied on: DASH-53 reads [paths.shared] from a whole kitchen.config and fails one it cannot read
import type { Read } from "./contract.ts";

export const FILE = "kitchen.config";

/** [paths.shared]: key to a path relative to the repo root, e.g. `trail = "work/trail"`. */
export type SharedPaths = Record<string, string>;

type Table = { [key: string]: unknown };
const isTable = (v: unknown): v is Table => v !== null && typeof v === "object" && !Array.isArray(v);
// No prototype, so a key such as __proto__ is a key like any other.
const table = (): Table => Object.create(null);

// A date, time, boolean, number, inf or nan: kept as written, since only strings are read.
const SCALAR =
  /(?:\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?|true|false|[+-]?(?:inf|nan)|0x[0-9A-Fa-f_]+|0o[0-7_]+|0b[01_]+|[+-]?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)(?=[\s,\]}#]|$)/y;
const BARE = /[A-Za-z0-9_-]+/y;
const BASIC = /"(?:[^"\\\n]|\\.)*"/y;
// What a basic string may hold bare but JSON may not: a multi-line string's quotes, tabs and line breaks.
const BARE_IN_BASIC: Record<string, string> = { '"': '\\"', "\t": "\\t", "\n": "\\n", "\r": "\\r" };

/** The whole document. Throws `line N: why` on anything it cannot read. Pure. `jstack commit` reads [commit] with it. */
export function parse(s: string): Table {
  let i = 0;
  function fail(why: string): never {
    throw new Error(`line ${s.slice(0, i).split("\n").length}: ${why}`);
  }
  const ws = () => {
    while (s[i] === " " || s[i] === "\t") i++;
  };
  const note = () => {
    if (s[i] === "#") while (i < s.length && s[i] !== "\n") i++;
  };
  const blank = () => {
    for (;;) {
      ws();
      note();
      if (s[i] === "\n") i++;
      else if (s.startsWith("\r\n", i)) i += 2;
      else return;
    }
  };
  const eol = () => {
    ws();
    note();
    if (s[i] === "\r") i++;
    if (i < s.length && s[i] !== "\n") fail("expected the end of the line");
    i++;
  };
  const expect = (t: string) => {
    if (!s.startsWith(t, i)) fail(`expected ${t}`);
    i += t.length;
  };
  const sticky = (re: RegExp, why: string) => {
    re.lastIndex = i;
    const m = re.exec(s) ?? fail(why);
    i = re.lastIndex;
    return m[0];
  };
  // A basic string's body, unescaped as JSON does (escape pairs kept, bare characters JSON refuses escaped);
  // \U and the other escapes TOML lacks fail.
  const basic = (v: string): string => {
    try {
      return JSON.parse(`"${v.replace(/\\[\s\S]|["\t\n\r]/g, (m) => BARE_IN_BASIC[m] ?? m)}"`);
    } catch {
      return fail("a string escape the reader does not know");
    }
  };
  function str(): string {
    const q = s[i]!;
    if (s.startsWith(q.repeat(3), i)) {
      i += 3;
      if (s[i] === "\n") i++;
      else if (s.startsWith("\r\n", i)) i += 2;
      const end = s.indexOf(q.repeat(3), i);
      if (end < 0) fail("a string that never ends");
      let v = s.slice(i, end);
      i = end + 3;
      while (s[i] === q) {
        v += q;
        i++;
      }
      return q === "'" ? v : basic(v.replace(/\\[ \t]*\r?\n[ \t\r\n]*/g, ""));
    }
    if (q === "'") {
      const end = s.indexOf("'", i + 1);
      const body = s.slice(i + 1, end);
      if (end < 0 || body.includes("\n")) fail("a string that never ends");
      i = end + 1;
      return body;
    }
    return basic(sticky(BASIC, "a string that never ends").slice(1, -1));
  }
  const key = (): string => (s[i] === '"' || s[i] === "'" ? str() : sticky(BARE, "expected a key"));
  const keys = () => {
    const path = [key()];
    ws();
    while (s[i] === ".") {
      i++;
      ws();
      path.push(key());
      ws();
    }
    return path;
  };
  function dig(o: Table, path: string[]): Table {
    for (const k of path) {
      if (!Object.hasOwn(o, k)) o[k] = table();
      const v = o[k];
      const next = Array.isArray(v) ? v.at(-1) : v;
      if (!isTable(next)) fail(`${k} is not a table`);
      o = next;
    }
    return o;
  }
  function put(o: Table, path: string[], v: unknown) {
    const t = dig(o, path.slice(0, -1));
    const k = path.at(-1)!;
    if (Object.hasOwn(t, k)) fail(`${path.join(".")} is set twice`);
    t[k] = v;
  }
  function value(): unknown {
    if (s[i] === '"' || s[i] === "'") return str();
    if (s[i] === "[") {
      i++;
      const a: unknown[] = [];
      for (;;) {
        blank();
        if (s[i] === "]") {
          i++;
          return a;
        }
        a.push(value());
        blank();
        if (s[i] === ",") i++;
        else {
          expect("]");
          return a;
        }
      }
    }
    if (s[i] === "{") {
      i++;
      const t = table();
      ws();
      if (s[i] === "}") {
        i++;
        return t;
      }
      for (;;) {
        ws();
        const path = keys();
        expect("=");
        ws();
        put(t, path, value());
        ws();
        if (s[i] === ",") i++;
        else {
          expect("}");
          return t;
        }
      }
    }
    return sticky(SCALAR, "a value the reader does not know");
  }

  const doc = table();
  let current = doc;
  for (;;) {
    blank();
    if (i >= s.length) return doc;
    if (s.startsWith("[[", i)) {
      i += 2;
      ws();
      const path = keys();
      expect("]]");
      const parent = dig(doc, path.slice(0, -1));
      const k = path.at(-1)!;
      const list = Object.hasOwn(parent, k) ? parent[k] : (parent[k] = []);
      if (!Array.isArray(list)) fail(`${path.join(".")} is not an array of tables`);
      list.push((current = table()));
    } else if (s[i] === "[") {
      i++;
      ws();
      const path = keys();
      expect("]");
      current = dig(doc, path);
    } else {
      const path = keys();
      expect("=");
      ws();
      put(current, path, value());
    }
    eol();
  }
}

/** [paths.shared] from kitchen.config's text. Pure. */
export function sharedPaths(text: string): Read<SharedPaths> {
  let doc: Table;
  try {
    doc = parse(text);
  } catch (e) {
    return { ok: false, file: FILE, why: `is not TOML the display can read (${(e as Error).message})` };
  }
  const shared = isTable(doc.paths) ? doc.paths.shared : undefined;
  if (shared === undefined) return { ok: true, file: FILE, value: {} };
  if (!isTable(shared)) return { ok: false, file: FILE, why: "[paths.shared] is not a table" };
  const value: SharedPaths = {};
  for (const [k, v] of Object.entries(shared)) {
    if (typeof v !== "string") return { ok: false, file: FILE, why: `[paths.shared] ${k} is not a string` };
    const bad = plansPathRefusal(k, v);
    if (bad) return { ok: false, file: FILE, why: bad };
    Object.defineProperty(value, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  return { ok: true, file: FILE, value };
}

// The plans keys and the names a plans path may not start with (specifications/jstack/plans.md, "Where paths
// resolve"). The display reads the in-repo layout only, where `.plans/P` is P in the checkout's .plans/ folder, so a
// good key resolves against the root exactly as before. The jstack plans where command is the same rule in Go.
const PLANS_KEYS = ["trail", "faults"];
const RESERVED = ["menus", "approvals", "proposals", "reports", "cutover.json"];
const PLANS_FIX = 'write it as .plans/<path> inside the plans, such as ".plans/trail"';

/** Why a plans key's path is refused, naming the key and the fix, or undefined. Pure. A trail or faults outside
 *  .plans/ entirely is a kitchen not yet moved to the plans, and still reads from the root as it always has. */
export function plansPathRefusal(key: string, path: string): string | undefined {
  if (!PLANS_KEYS.includes(key)) return undefined;
  const say = (why: string, fix = PLANS_FIX) => `[paths.shared] ${key} = "${path}" ${why}: ${fix}`;
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) return say("is absolute");
  const parts = path.split("/");
  if (parts.includes("..")) return say("holds ..");
  // Looser than Go's plansWhere, which refuses this as leaving .plans/: the dashboard fixtures and e2e still use work/.
  if (parts[0] !== ".plans") return undefined;
  const rest = parts.slice(1);
  if (rest.at(-1) === "") rest.pop();
  if (rest.length === 0 || rest.includes("") || rest.includes(".")) return say("leaves .plans/");
  const [first = ""] = rest;
  if (RESERVED.includes(first)) return say(`names the reserved path ${first}`, `move it to a path not named ${RESERVED.join(", ")}`);
  return undefined;
}

/** The shared paths in `<root>/kitchen.config`, read when the kitchen's dash.config.ts loads: a changed file
 *  takes a restart. The page imports the config for its modules' names and views only, so in the browser
 *  nothing is read and the paths are missing; derive, which uses them, runs on the server. */
export const readShared: (root: string) => Read<SharedPaths> =
  typeof window === "undefined"
    ? (root) => {
        // Not a static import: the page's bundle holds this file, and has no node:fs.
        const fs = process.getBuiltinModule("node:fs");
        let text: string;
        try {
          text = fs.readFileSync(`${root}/${FILE}`, "utf8");
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          return { ok: false, file: FILE, why: code === "ENOENT" ? "missing" : `unreadable: ${(e as Error).message}` };
        }
        const read = sharedPaths(text);
        if (!read.ok) return read;
        // A plans path must not pass through a symbolic link, from .plans down, where it exists.
        for (const [k, v] of Object.entries(read.value)) {
          if (!PLANS_KEYS.includes(k) || !v.startsWith(".plans/")) continue;
          let at = root;
          for (const part of v.split("/").filter(Boolean)) {
            at = `${at}/${part}`;
            let link: boolean;
            try {
              link = fs.lstatSync(at).isSymbolicLink();
            } catch {
              break;
            }
            if (link) return { ok: false, file: FILE, why: `[paths.shared] ${k} = "${v}" passes through the symbolic link ${at}: replace the link with a real folder, or point the key at one` };
          }
        }
        return read;
      }
    : () => ({ ok: false, file: FILE, why: "is read on the server only" });
