// The owner key's way into the page, without ever being in an address. `dash open` reads the key from the
// Keychain, registers it with the running display for a one-time code, and opens the page at #code=<code>; the
// page trades the code for the key once and keeps the key in its tab. An address is kept by browsers and by the
// chef's canvas (nodeterm stores its nodes' URLs), so only the code is ever there, and it is spent or gone in 60 s.
//
// Requirement: DASH-55 The owner key never travels in an address
// `dash open` SHALL hand the page a random one-time code, never the key: the display SHALL give the key for a code
// once, and only within 60 s of its registration; a reused or expired code gets nothing, and the page stays read
// only. A code SHALL be registered only with the owner key itself, and no answer SHALL echo the key but the one
// trade.
// Scenario: WHEN the page trades a code twice THEN the second trade gets nothing.
// Scenario: WHEN the page trades a code 61 s after dash registered it THEN it gets nothing.
// Relied on: DASH-55 a code trades for the key once, within 60 s, and only the owner key registers one
import { randomBytes } from "node:crypto";
import { isOwner } from "./cards/proof";

/** How long a code lasts. */
export const CODE_MS = 60_000;

export type Codes = Map<string, { seed: string; until: number }>;

/** A new one-time code for `seed`, or null when the seed is not this repo's owner key. Old codes are dropped. */
export function registerCode(codes: Codes, root: string, seed: string, now: number): string | null {
  if (!isOwner(root, seed)) return null;
  for (const [c, v] of codes) if (v.until <= now) codes.delete(c);
  const code = randomBytes(16).toString("hex");
  codes.set(code, { seed, until: now + CODE_MS });
  return code;
}

/** The key for `code`, once, while it lasts; null for a code spent, expired or never made. */
export function claimCode(codes: Codes, code: string, now: number): string | null {
  const v = codes.get(code);
  codes.delete(code);
  return v && v.until > now ? v.seed : null;
}

/** POST /api/owner: `{ seed }` registers a code (`{ ok, code }`), `{ code }` trades it (`{ ok, key }`). 403 a seed
 *  that is not the owner key; 410 a code spent, expired or unknown; 400 anything else. */
export async function handleOwner(request: Request, codes: Codes, root: string, now = Date.now()): Promise<Response> {
  let body: { seed?: unknown; code?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, why: "not JSON" }, { status: 400 });
  }
  if (typeof body?.seed === "string") {
    const code = registerCode(codes, root, body.seed, now);
    return code ? Response.json({ ok: true, code }) : Response.json({ ok: false, why: "not the owner key" }, { status: 403 });
  }
  if (typeof body?.code === "string") {
    const key = claimCode(codes, body.code, now);
    return key ? Response.json({ ok: true, key }) : Response.json({ ok: false, why: "this link was used or has expired: run dash open again" }, { status: 410 });
  }
  return Response.json({ ok: false, why: "send a seed or a code" }, { status: 400 });
}
