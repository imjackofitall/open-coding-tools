// The only way the display writes: a module declares each action as a WriteSpec, and POST /api/write
// runs it. From makersketch's lib/write.ts and app/api/write/route.ts; the change kinds moved to
// the modules that own them.
//
// The two gates below widen makersketch's ARCHWS-2 and ARCHOWNER-1 from workspace removal to every write.
// Only the page writes, and only what a module declared: a write SHALL arrive as a same-origin browser fetch (Sec-Fetch-Site: same-origin), name a module
// and one of its declared actions, and pass that action's zod input. Anything else writes nothing.
// A destructive write needs the owner: it SHALL also carry the owner token (header x-dashboard-owner) equal to the one
// in the server's environment (name from DashConfig.ownerTokenEnv), at least 32 bytes, compared in
// constant time. With no token configured, no destructive write runs.
// Requirement: DASH-11 A save never overwrites a newer edit
// A write whose `was` is not the file's text writes nothing and answers 409. A write that finds its
// target changed while saving (it throws Conflict) runs again, at most twice more.
// Relied on: DASH-11 answers 409 and keeps the newer text when the file is not what the write saw
// Relied on: DASH-11 retries a conflict twice, then gives up with 409
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { changed } from "./changed";
import type { DashConfig, ModuleDef, Written } from "./contract";

export const OWNER_HEADER = "x-dashboard-owner";

/** Thrown by a write's run when its target changed between its read and its save: safe to rerun. */
export class Conflict extends Error {}

const refuse = (status: number, why: string) => Response.json({ ok: false, why } satisfies Written, { status });

// A plain map, not NodeJS.ProcessEnv: Next's types make NODE_ENV required there, which a test's env lacks.
type Env = Record<string, string | undefined>;

function isOwner(request: Request, envName: string, env: Env): boolean {
  const expected = Buffer.from(env[envName] ?? "");
  const supplied = Buffer.from(request.headers.get(OWNER_HEADER) ?? "");
  return expected.length >= 32 && expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

let queue: Promise<unknown> = Promise.resolve();

/** Run one write after the ones before it: one write at a time per process. */
function enqueue(run: () => Promise<Written>): Promise<Written> {
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

/** POST /api/write with body `{ module, action, input }`. 200 written, 409 refused by the write
 *  (a `was` that no longer holds), 400 a bad body, 403 not the owner's page, 404 no such action. */
export async function handleWrite(request: Request, modules: readonly ModuleDef[], config: Pick<DashConfig, "repo" | "ownerTokenEnv">, env: Env = process.env): Promise<Response> {
  if (request.headers.get("sec-fetch-site") !== "same-origin") return refuse(403, "writes come only from the display's own page");
  let body: { module?: unknown; action?: unknown; input?: unknown };
  try {
    body = await request.json();
  } catch {
    return refuse(400, "not JSON");
  }
  const writes = modules.find((m) => m.id === body?.module)?.writes ?? {};
  const action = String(body?.action);
  // Own keys only: "constructor" or "toString" is no declared write.
  const spec = Object.hasOwn(writes, action) ? writes[action] : undefined;
  if (!spec) return refuse(404, "no such write");
  if (spec.destructive && !isOwner(request, config.ownerTokenEnv, env)) return refuse(403, `this write needs the owner token (${config.ownerTokenEnv})`);
  const input = spec.input.safeParse(body.input);
  if (!input.success) return refuse(400, input.error.issues[0]?.message ?? "not a valid input");

  const result = await enqueue(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await spec.run(input.data, { root: config.repo.root });
      } catch (e) {
        if (e instanceof Conflict && attempt < 2) continue;
        return { ok: false, why: e instanceof Error ? e.message : String(e) };
      }
    }
  });
  if (result.ok) changed.dispatchEvent(new Event("written"));
  return Response.json(result, { status: result.ok ? 200 : 409 });
}

/** Replace a file under the repo root, only if it still holds `was`, the text the page showed.
 *  Written to a temporary file and renamed, so a reader never sees half of it. */
export function replaceText(root: string, rel: string, was: string, text: string): Written {
  const file = path.resolve(root, rel);
  if (path.relative(path.resolve(root), file).startsWith("..") || path.isAbsolute(rel)) return { ok: false, why: `${rel} is outside the repo` };
  let current: string;
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {
    return { ok: false, why: `${rel} is missing` };
  }
  if (current !== was) return { ok: false, why: `${rel} changed since the page showed it; reload it and try again` };
  // ponytail: no file lock, so an agent's save between this read and the rename is lost; take the kitchen's lock in the module if it has one.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return { ok: true };
}
