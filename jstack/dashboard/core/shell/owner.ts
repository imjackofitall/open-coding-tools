// The owner key in the page. `dash open` reads it from the Keychain (the human says yes), registers it with the
// display for a one-time code (core/owner-code.ts) and opens the page at #code=<code>: the key itself is never in
// an address. The page trades the code once and keeps the key in this tab's sessionStorage. Every write carries
// it; a page without it is read only, and says so.
import { useSyncExternalStore } from "react";

const OWNER = "dash.owner";
const TAKEN = "dash-owner";

/** This tab's owner key, or "" when it has none. */
export const ownerKey = () => sessionStorage.getItem(OWNER) ?? "";

/** Trades the one-time code `dash open` put in the address for the key, once. The code leaves the address first,
 *  so a reload never tries it again; a code used or expired leaves the page read only. */
export async function takeOwnerCode(): Promise<void> {
  const code = /^#code=([0-9a-f]{32})$/.exec(location.hash)?.[1];
  if (!code) return;
  history.replaceState(null, "", location.pathname + location.search);
  const r = await fetch("/api/owner", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  const got = (await r.json()) as { ok: boolean; key?: string };
  if (!got.ok || !got.key) return;
  sessionStorage.setItem(OWNER, got.key);
  dispatchEvent(new Event(TAKEN));
}

/** Trades a code now, and each time one arrives later in the address: Play Pen hands a page it already shows its
 *  code by changing only the fragment, which reloads nothing. Returns the stop. */
export function watchOwnerCode(): () => void {
  const take = () => void takeOwnerCode();
  take();
  addEventListener("hashchange", take);
  return () => removeEventListener("hashchange", take);
}

const subscribe = (on: () => void) => (addEventListener(TAKEN, on), () => removeEventListener(TAKEN, on));
/** Whether this tab holds the owner key, kept current when a code is traded. Rendered on the server, it is assumed
 *  held, so nothing flashes read only. */
export const useOwner = () => useSyncExternalStore(subscribe, () => !!ownerKey(), () => true);

