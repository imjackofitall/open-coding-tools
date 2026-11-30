// The Invariants page: the counts come first and loud, each status filters on its own, the choice
// survives a reload (sessionStorage), and a requirement's detail says what it lacks and what to do.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { type Invariants, read, STATUSES } from "./index";
import InvariantsView, { Detail, remember, remembered, WORDS } from "./view";

const write = async () => ({ ok: true }) as never;
const fixture = readFileSync(new URL("fixtures/invariants.json", import.meta.url), "utf8");
const section = read({ done: true, code: 1, stdout: fixture, stderr: "", at: 1 }, "check") as Extract<Invariants, { ok: true }>;
const rows = (html: string) => [...html.matchAll(/<tr [^>]*aria-label="([A-Z]+-\d+) /g)].map((m) => m[1]);

afterEach(() => vi.unstubAllGlobals());

test("INV-2 each status filters on its own and a reload keeps the choice", () => {
  const kept = new Map<string, string>();
  const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  vi.stubGlobal("sessionStorage", store);

  // Nothing picked yet: All, with what owes a test first.
  const all = renderToStaticMarkup(<InvariantsView section={section} write={write} />);
  expect(rows(all)).toEqual(section.requirements.map((r) => r.id));
  expect(all).toMatch(/checked="" value="all"\/>All <b>8<\/b>/);

  for (const status of STATUSES) {
    remember(store, status);
    // A fresh render is a reload: the page reads the choice back.
    const html = renderToStaticMarkup(<InvariantsView section={section} write={write} />);
    expect(rows(html), status).toEqual(section.requirements.filter((r) => r.status === status).map((r) => r.id));
    expect(html).toMatch(new RegExp(`checked="" value="${status}"/>${WORDS[status].name} <b>${section.counts[status]}</b>`));
  }
  remember(store, "proved");
  const proved = renderToStaticMarkup(<InvariantsView section={section} write={write} />);
  expect(rows(proved)).toEqual(["LEASE-2"]);
  expect(proved).toMatch(/checked="" value="proved"\/>Proved <b>1<\/b>/);
  expect(remembered({ getItem: () => "nonsense" })).toBe("all");
  expect(remembered({ getItem: () => { throw new Error("storage off"); } })).toBe("all");
});

test("INV-1 the counts lead, and what owes a test is loud in the filter and the list", () => {
  vi.stubGlobal("sessionStorage", undefined);
  const html = renderToStaticMarkup(<InvariantsView section={section} write={write} />);
  expect(html.indexOf("<fieldset>")).toBeLessThan(html.indexOf("<table"));
  expect(html).toContain('<label class="pill loud bad"><input type="radio" name="invariants-status" value="missing"/>No test <b>2</b>');
  expect(html).toContain('<label class="pill loud warn"><input type="radio" name="invariants-status" value="unmarked"/>Not marked <b>1</b>');
  expect(html).toContain('<label class="pill"><input type="radio" name="invariants-status" value="planned"/>');
  expect(html.match(/<tr class="loud"/g)).toHaveLength(4);
  expect(html).toContain('<code>no_steal</code> <span class="pill inv-pill bad">fails</span><small class="inv-where">proofs/lease.bend</small>');
  expect(html).toContain('<code>one_holder</code> <span class="pill inv-pill ok">proved</span>');
  expect(html).toContain('<code>retries_once</code> <span class="pill inv-pill ">not checked</span>');
});

test("a requirement's detail says what it lacks and what to do next", () => {
  const byId = (id: string) => section.requirements.find((r) => r.id === id)!;
  const missing = renderToStaticMarkup(<Detail r={byId("CARD-1")} onClose={() => {}} />);
  expect(missing).toContain("No test names CARD-1.");
  expect(missing).toContain("No proof.");
  expect(missing).toContain("<code>jstack/dashboard/core/cards/rules.ts:12</code>");
  expect(missing).toContain("<strong>Next:</strong> Write a test named for CARD-1");

  const unmarked = renderToStaticMarkup(<Detail r={byId("SYNC-2")} onClose={() => {}} />);
  expect(unmarked).toContain("naming the test: SYNC-2 sync leaves dash.config.ts alone.");

  const breached = renderToStaticMarkup(<Detail r={byId("LEASE-3")} onClose={() => {}} />);
  expect(breached).toContain("<strong>Next:</strong> Bend 2 could not prove no_steal in proofs/lease.bend.");

  const fine = renderToStaticMarkup(<Detail r={byId("LEASE-2")} onClose={() => {}} />);
  expect(fine).not.toContain("Next:");
});
