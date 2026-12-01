// The Trail page: ISSUES and BLOCKED are strong and every other result plain, a slice is a pill before its decision,
// a time shows in the reader's zone, and a value's tabs and line breaks reach its cell in the table trail.css draws
// pre-wrap.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { read } from "./index";

const write = async () => ({ ok: true }) as never;
const header = "ts\tphase\tdecision\twhy\tevidence\tresult\tslice";
const row = (ts: string, result: string, evidence = "e", slice = "") => `t/o.tsv\0${ts}\tlane\tthe reader decided\tbecause\t${evidence}\t${result}\t${slice}`;

test("TRAILS-3 draws ISSUES and BLOCKED strong and keeps a value's tabs and line breaks", async () => {
  // Imported here, not statically: the view's formatter takes the zone as the module loads, so the reader's zone
  // has to be set first.
  vi.stubEnv("TZ", "Australia/Sydney");
  const { default: TrailView } = await import("./view");
  const out = [`t/o.tsv\0${header}`, row("2026-11-01T10:00:00+00:00", "PASS", "e", "S1"), row("2026-11-01T11:00:00+00:00", "ISSUES"), row("2026-11-01T12:00:00+00:00", "done"), row("2026-11-01T13:00:00+00:00", "BLOCKED", "waits\\ton the chef\\nnot yet"), ""].join("\n");
  const section = read("t", { done: true, code: 0, stdout: out, stderr: "", at: 1 });
  const html = renderToStaticMarkup(<TrailView section={section} write={write} />);
  const results = [...html.matchAll(/<td>(<strong>)?([A-Za-z]+)(?:<\/strong>)?<\/td><\/tr>/g)].map((m) => [m[2], Boolean(m[1])]);
  expect(results).toEqual([["BLOCKED", true], ["done", false], ["ISSUES", true], ["PASS", false]]);
  expect(html).toContain('<table class="trail-table">');
  expect(html).toContain("<td>waits\ton the chef\nnot yet</td>");
  expect(html).toContain('<td><span class="pill">S1</span> the reader decided</td>');
  expect(html.match(/class="pill"/g)).toHaveLength(1);
  expect(html).toContain('<time dateTime="2026-11-01T10:00:00+00:00">1 Nov 2026, 21:00 AEDT</time>');
  vi.unstubAllEnvs();
});
