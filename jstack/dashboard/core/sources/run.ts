// Ported from makersketch's dashboard lib/run.ts, without its commands: each module registers its
// own as CommandSpecs. Callers name a command; they never pass a command line. Each runs with
// execFile, never a shell, from the kitchen's root. An argument is checked against the command's
// pattern. A spec with ttl 0 is a write: it runs only through now().
// After a write (`written`), every cached read runs again at once, and `refreshed` fires when they have
// all landed, so the sampler shows the write's effect without waiting out a TTL (DASH-52).
import { execFile } from "node:child_process";
import path from "node:path";
import { changed } from "../changed";
import type { CommandSpec, Ran } from "../contract";

const specs = new Map<string, CommandSpec>();
let root: string | undefined;

/** The folder every command runs in: the kitchen's repo root. */
export function setRoot(dir: string): void {
  root = path.resolve(dir);
}

const SHELLS = /^(?:a|ba|da|fi|k|tc|z)?sh$/;

/** Adds a module's commands to the allowlist. A command line in one argv entry, a shell given
 *  a script with -c, or a pattern with state (g or y) is refused; so is a name taken by another spec. */
export function register(commands: Record<string, CommandSpec>): void {
  for (const [name, spec] of Object.entries(commands)) {
    const [file] = spec.argv;
    // Spaces are allowed: a real path may hold one ("Application Support").
    if (!file || /[;|&$<>`\n]/.test(file)) throw new Error(`${name}: argv[0] must be one program, not a command line`);
    if (SHELLS.test(path.basename(file)) && spec.argv.includes("-c")) throw new Error(`${name}: no shell scripts: name the program itself`);
    if (spec.arg && (spec.arg.global || spec.arg.sticky)) throw new Error(`${name}: an argument pattern must not carry the g or y flag`);
    const had = specs.get(name);
    // A reload builds the same spec again as a new object: equal is the same command, anything else a clash.
    if (had && had !== spec && same(had) !== same(spec)) throw new Error(`${name}: already registered by another module`);
    specs.set(name, spec);
  }
}

/** A spec as text, for telling a rebuilt spec from a different one. */
const same = (s: CommandSpec) => JSON.stringify([s.argv, s.ttl, s.arg && String(s.arg), s.expand && String(s.expand), s.after, s.input]);

/** Every command line run so far, newest last, for the tests. */
export const ranLog: string[][] = [];
const LOG_CAP = 200; // A long-running server must not grow this forever.

const results = new Map<string, Ran>();
const running = new Set<string>();
/** Every read latest() has served, to run again after a write. */
const reads = new Map<string, { spec: CommandSpec; arg: string | undefined }>();
/** Reads that were running when a write landed: their output may predate it, so they run once more. */
const again = new Set<string>();
let refreshing = 0;

/** The spec, once the name is registered and the argument matches its pattern. */
function checked(name: string, arg: string | undefined): CommandSpec {
  const spec = specs.get(name);
  if (!spec) throw new Error(`${name}: not an allowed command`);
  if ((spec.arg && !(arg !== undefined && spec.arg.test(arg))) || (!spec.arg && arg !== undefined)) throw new Error(`${name}: argument ${arg} is not allowed`);
  return spec;
}

function exec(spec: CommandSpec, arg: string | undefined, done: (r: Ran & { done: true }) => void, input?: string) {
  const [file, ...rest] = spec.argv;
  const args = [...rest, ...(arg !== undefined ? (spec.expand?.(arg) ?? [arg]) : []), ...(spec.after ?? [])];
  ranLog.push([file!, ...args]);
  if (ranLog.length > LOG_CAP) ranLog.splice(0, ranLog.length - LOG_CAP);
  if (!root) {
    done({ done: true, code: 1, stdout: "", stderr: "run: no root set", at: Date.now() });
    return;
  }
  let child: ReturnType<typeof execFile>;
  try {
    child = execFile(file!, args, { cwd: root, timeout: 30_000, maxBuffer: 4 << 20, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      const why = error && typeof error.code !== "number" ? `${error.message.split("\n")[0]}${error.signal ? ` (killed: ${error.signal})` : ""}` : "";
      done({ done: true, code, stdout: String(stdout), stderr: String(stderr || why), at: Date.now() });
    });
  } catch (error) {
    done({ done: true, code: 1, stdout: "", stderr: String(error), at: Date.now() });
    return;
  }
  if (input !== undefined) {
    child.stdin?.on("error", () => {}); // An early refusal is reported by the command callback.
    child.stdin?.end(input);
  }
}

/** The latest result of a read command, refreshed in the background once it is older than its
 *  TTL, or the shorter pace a caller asks for. The first call returns { done: false } and the
 *  stream sends the result when it lands. */
export function latest(name: string, arg?: string, ttl?: number): Ran {
  const spec = checked(name, arg);
  if (spec.ttl === 0 || spec.input) throw new Error(`${name}: a write runs only through now()`);
  const key = `${name} ${arg ?? ""}`;
  const hit = results.get(key);
  reads.set(key, { spec, arg });
  if (!running.has(key) && (!hit || (hit.done && Date.now() - hit.at > (ttl ?? spec.ttl)))) read(key, spec, arg, false);
  return hit ?? { done: false };
}

/** Runs a read and caches it. `fresh`: a rerun after a write, counted until `refreshed` fires. */
function read(key: string, spec: CommandSpec, arg: string | undefined, fresh: boolean) {
  running.add(key);
  if (fresh) refreshing++;
  exec(spec, arg, (r) => {
    running.delete(key);
    results.set(key, r);
    if (again.delete(key)) read(key, spec, arg, true);
    if (fresh && --refreshing === 0) changed.dispatchEvent(new Event("refreshed"));
  });
}

changed.addEventListener("written", () => {
  for (const [key, { spec, arg }] of reads) {
    if (running.has(key)) again.add(key);
    else read(key, spec, arg, true);
  }
});

/** The latest result of a read command without starting or refreshing it: for callers that pace
 *  how many commands they start at once. */
export function peek(name: string, arg?: string): Ran {
  checked(name, arg);
  return results.get(`${name} ${arg ?? ""}`) ?? { done: false };
}

/** Run a command now and wait for it: a write, or the check after it. */
export function now(name: string, arg?: string, input?: string): Promise<Ran & { done: true }> {
  let spec: CommandSpec;
  try {
    spec = checked(name, arg);
  } catch (e) {
    return Promise.reject(e);
  }
  if ((input !== undefined) !== !!spec.input) return Promise.reject(new Error(`${name}: unexpected or missing input`));
  return new Promise((ok) =>
    exec(spec, arg, (r) => {
      if (spec.ttl > 0) results.set(`${name} ${arg ?? ""}`, r);
      ok(r);
    }, input),
  );
}
