// What every older route reads of a kitchen's binding: its state, from .git/jstack/binding.json in the code
// checkout's Git common folder (jstack/cli/go/binding_state.go is the same rule in Go). Only a live binding makes a
// kitchen bound. A switching binding also stops every writer of the old source, the in-repo board, and a revoked one
// refuses every route but the chef's reads.
//
// Every writer of the old source holds the old source lock shared, from its binding check until its commit is done.
// The cutover's fence takes it alone, so it waits for every writer already past its check and no new one starts.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { SYSTEM_LIBC } from "../account.ts";
import { keyDir } from "./proof.ts";
import { Refused } from "./rules.ts";

export type BindingState = "pending" | "switching" | "live" | "revoked";

/** <git common dir>/jstack of the code checkout holding `at`, or null when it is in no repo. A path inside a .plans
 *  folder belongs to the checkout holding that folder, even when .plans is a repository of its own, so the board's
 *  writers take the code checkout's binding and old source lock, which the cutover fences. */
function bindingDir(at: string): string | null {
  for (let dir = path.resolve(at); path.dirname(dir) !== dir; dir = path.dirname(dir))
    if (path.basename(dir) === ".plans") return keyDir(path.dirname(dir));
  return keyDir(at);
}

/** The binding record, or null when the checkout has no binding (or is in no repo). Throws when unreadable. Its
 *  `binding` holds the request the chef signed with jstack binding sign. */
function bindingRecord(root: string): { state: BindingState; integrationRef: string | null } | null {
  const dir = bindingDir(root);
  if (!dir) return null;
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, "binding.json"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const record: unknown = JSON.parse(text);
  if (!record || typeof record !== "object" || !("state" in record)) throw new Error("the binding record has no state");
  const { state } = record;
  if (state !== "pending" && state !== "switching" && state !== "live" && state !== "revoked") throw new Error(`unknown binding state ${JSON.stringify(state)}`);
  const ref = "binding" in record && record.binding && typeof record.binding === "object" && "integration_ref" in record.binding ? record.binding.integration_ref : null;
  return { state, integrationRef: typeof ref === "string" ? ref : null };
}

/** The binding's state, or null when the checkout has no binding. Throws when unreadable. */
export const bindingState = (root: string): BindingState | null => bindingRecord(root)?.state ?? null;

/** The integration ref of a bound kitchen (live, or revoked so refusing), which commit apply never commits on. */
export function boundIntegrationRef(root: string): string | null {
  const record = bindingRecord(root);
  return record?.state === "live" || record?.state === "revoked" ? record.integrationRef : null;
}

/** Refuses an older route a bound kitchen replaced. `replacement` names the managed route and the level that brings
 *  it. An unreadable binding refuses too, since nothing can tell the kitchen is not bound. */
export function refuseBound(root: string, route: string, replacement: string): void {
  let state: BindingState | null;
  try {
    state = bindingState(root);
  } catch (e) {
    throw new Refused(`${route} cannot tell whether this kitchen is bound: ${(e as Error).message}. Repair .git/jstack/binding.json with jstack binding commands`, "binding-unreadable");
  }
  if (state === "live") throw new Refused(`${route} is refused in a bound kitchen. ${replacement}`, "bound");
  if (state === "revoked") throw new Refused(`${route} is refused: this kitchen's binding is revoked, so only the chef's reads run. Sign a new binding with jstack binding sign`, "revoked");
}

type Flock = (fd: number, op: number) => number;
let flockFn: Flock | undefined;
// Bun runs every jstack TypeScript entry point. createRequire keeps bundlers from resolving bun:ffi.
const flock = (): Flock =>
  (flockFn ??= (() => {
    const { dlopen, FFIType } = createRequire(import.meta.url)("bun:ffi");
    return dlopen(SYSTEM_LIBC, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock as Flock;
  })());

/** Takes the old source lock shared for an older writer of the in-repo board, and checks the binding still lets it
 *  write there. Returns the release, which the writer calls once its commit is done. Outside Git there is no lock. */
export function holdOldSource(root: string, route: string): () => void {
  const dir = bindingDir(root);
  if (!dir) return () => {};
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fd = fs.openSync(path.join(dir, "old-source.lock"), fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
  const release = () => fs.closeSync(fd);
  try {
    if (flock()(fd, 1 /* LOCK_SH */) !== 0) throw new Error(`could not lock the old source for ${route}`);
    let state: BindingState | null = null;
    try {
      state = bindingState(root);
    } catch {
      // refuseBound names the unreadable binding.
    }
    if (state === "switching")
      throw new Refused(`${route} is refused: this kitchen's board is being cut over to its bound plans, and the old board is fenced. Finish the cutover with jstack plans cutover`, "cutover");
    refuseBound(root, route, "Write the bound plans with jstack plans write, or the kitchen display, from jstack level 1.");
    return release;
  } catch (e) {
    release();
    throw e;
  }
}

/** Runs `fn` holding the old source lock, as holdOldSource. */
export async function withOldSource<T>(root: string, route: string, fn: () => Promise<T>): Promise<T> {
  const release = holdOldSource(root, route);
  try {
    return await fn();
  } finally {
    release();
  }
}
