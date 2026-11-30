// The Trail page: ISSUES and BLOCKED are strong and every other result plain, and a value's tabs and line
// breaks reach its cell in the table trail.css draws pre-wrap.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { read } from "./index";
import TrailView from "./view";

const write = async () => ({ ok: true }) as never;
const header = "ts\tphase\tdecision\twhy\tevidence\tresult";
const row = (ts: string, result: string, evidence = "e") => `t/o.tsv\0${ts}\tlane\tS1 decided\tbecause\t${evidence}\t${result}`;

test("TRAILS-3 draws ISSUES and BLOCKED strong and keeps a value's tabs and line breaks", () => {
  const out = [`t/o.tsv\0${header}`, row("2026-11-01T10:00:00+00:00", "PASS"), row("2026-11-01T11:00:00+00:00", "ISSUES"), row("2026-11-01T12:00:00+00:00", "done"), row("2026-11-01T13:00:00+00:00", "BLOCKED", "waits\\ton the chef\\nnot yet"), ""].join("\n");
  const section = read("t", { done: true, code: 0, stdout: out, stderr: "", at: 1 });
  const html = renderToStaticMarkup(<TrailView section={section} write={write} />);
  const results = [...html.matchAll(/<td>(<strong>)?([A-Za-z]+)(?:<\/strong>)?<\/td><\/tr>/g)].map((m) => [m[2], Boolean(m[1])]);
  expect(results).toEqual([["BLOCKED", true], ["done", false], ["ISSUES", true], ["PASS", false]]);
  expect(html).toContain('<table class="trail-table">');
  expect(html).toContain("<td>waits\ton the chef\nnot yet</td>");
});
