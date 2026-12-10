// The owner key reaches a page that is already open: Play Pen gives the Board its code by changing only the fragment,
// after a first open without the key, and that must not leave the Board read only.
import { afterEach, expect, it, vi } from "vitest";
import { ownerKey, watchOwnerCode } from "./owner";

afterEach(() => vi.unstubAllGlobals());

it("R-PPUI-11 trades a code that arrives in the address after the page loaded, and takes it out of the address", async () => {
  const page = new EventTarget();
  const kept = new Map<string, string>();
  const at = { hash: "", pathname: "/embed/board", search: "" };
  const sent: unknown[] = [];
  vi.stubGlobal("location", at);
  vi.stubGlobal("history", { replaceState: (_: unknown, __: string, url: string) => (at.hash = new URL(url, "http://127.0.0.1").hash) });
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
  vi.stubGlobal("dispatchEvent", page.dispatchEvent.bind(page));
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body))), Response.json({ ok: true, key: "the key" })));

  const stop = watchOwnerCode();
  expect(sent).toEqual([]);
  const code = "a".repeat(32);
  at.hash = `#code=${code}`;
  page.dispatchEvent(new Event("hashchange"));
  await vi.waitFor(() => expect(ownerKey()).toBe("the key"));
  expect(sent).toEqual([{ code }]);
  expect(at.hash).toBe("");

  stop();
  at.hash = `#code=${"b".repeat(32)}`;
  page.dispatchEvent(new Event("hashchange"));
  expect(sent).toHaveLength(1);
});
