// The Trail page keeps each decision legible without dropping the recorded result or whitespace.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { read, trail } from "./index";
import type View from "./view";

const write = async () => ({ ok: true }) as never;
const header = "ts\tphase\tdecision\twhy\tevidence\tresult\tslice";
const row = (ts: string, result: string, evidence = "e", slice = "") => `t/o.tsv\0${ts}\tlane\tthe reader decided\tbecause\t${evidence}\t${result}\t${slice}`;

const ran = (stdout: string) => ({ done: true as const, code: 0, stdout, stderr: "", at: 1 });

let TrailView: typeof View;
beforeAll(async () => {
  // Set the reader's zone before the view creates its formatter.
  vi.stubEnv("TZ", "Australia/Sydney");
  ({ default: TrailView } = await import("./view"));
});
afterAll(() => vi.unstubAllEnvs());

test("a decision names its card by title before the code", () => {
  const file = ".plans/studio/cards/PS-1.md";
  const card = readFileSync(new URL(`../../fixtures/kitchen/${file}`, import.meta.url), "utf8");
  const { module } = trail({ ok: true, file: "kitchen.config", value: { trail: "t" } });
  const section = module.derive({
    trail: ran([
      `t/o.tsv\0${header}`,
      row("2026-11-01T10:00:00Z", "done", "e", "PS1"),
      "t/o.tsv\0" + "2026-11-01T11:00:00Z\tplan\tPS-1 needs a look check\tw\te\tPASS\t",
    ].join("\n")),
    cards: ran(`${file}\0${card}\0`),
  });
  const html = renderToStaticMarkup(<TrailView section={section} write={write} />);
  expect([...html.matchAll(/Dark mode for the score view<\/strong>\s*<small[^>]*>PS-1<\/small>/g)]).toHaveLength(2);
});

test("shows a hash once per row even when the evidence repeats it", () => {
  const section = read("t", ran([
    `t/o.tsv\0${header}`,
    "t/o.tsv\0" + "2026-11-01T10:00:00Z\tintegrate\tlanded\t19 suites PASS at bbbbbbbbbbbb\tjstack integrate: aaaaaaaaaaaa..bbbbbbbbbbbb; jstack/test.sh at bbbbbbbbbbbb\tuntasted\t",
  ].join("\n")));
  const html = renderToStaticMarkup(<TrailView section={section} write={write} />);
  expect(html.match(/\b[ab]{12}\b/g)).toEqual(["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
});

test("says what untasted means in the result cell", () => {
  const section = read("t", ran([`t/o.tsv\0${header}`, row("2026-11-01T10:00:00Z", "untasted")].join("\n")));
  const html = renderToStaticMarkup(<TrailView section={section} write={write} />);
  expect(html).toMatch(/<td[^>]*>Not yet checked by a taster<\/td>/);
});

test("heads the order with the area name in words", () => {
  const section = read("t", ran(`t/kitchen-and-team.tsv\0${header}`));
  const html = renderToStaticMarkup(<TrailView section={section} write={write} />);
  expect(html).toMatch(/<h2[^>]*>Kitchen and team<\/h2>/);
});

test("TRAILS-3 draws ISSUES and BLOCKED strong and keeps a value's tabs and line breaks", () => {
  const out = [`t/o.tsv\0${header}`, row("2026-11-01T10:00:00+00:00", "PASS", "e", "S1"), row("2026-11-01T11:00:00+00:00", "ISSUES"), row("2026-11-01T12:00:00+00:00", "done"), row("2026-11-01T13:00:00+00:00", "BLOCKED", "waits\\ton the chef\\nnot yet"), ""].join("\n");
  const section = read("t", { done: true, code: 0, stdout: out, stderr: "", at: 1 });
  const html = renderToStaticMarkup(<TrailView section={section} write={write} />);
  const results = [...html.matchAll(/<td>(<strong>)?([A-Za-z]+)(?:<\/strong>)?<\/td><\/tr>/g)].map((m) => [m[2], Boolean(m[1])]);
  expect(results).toEqual([["BLOCKED", true], ["done", false], ["ISSUES", true], ["PASS", false]]);
  expect(html).toContain("<td>waits\ton the chef\nnot yet</td>");
  expect(html).toMatch(/<strong>the reader decided<\/strong> <small[^>]*>S1<\/small>/);
  expect(html.match(/<small[^>]*>/g)).toHaveLength(1);
  expect(html).toContain('<time dateTime="2026-11-01T10:00:00+00:00">1 Nov 2026, 21:00 AEDT</time>');
});
