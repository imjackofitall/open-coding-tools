// The first screen as the chef reads it: each answer in words, trouble drawn strong, and a part it cannot read
// as Missing naming the file, never as nothing.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { Now } from "./index";
import NowView from "./view";

const write = async () => ({ ok: true }) as never;
const at = Date.parse("2026-11-03T12:00:00Z");

test("NOW-3 the first screen draws each answer, ISSUES and stuck strong, and Missing for a part it cannot read", () => {
  const section: Now = {
    at,
    needs: { ok: true, value: [{ id: "A-4", title: "Trail page", ask: "mark Done", file: ".plans/a/cards/A-4.md" }] },
    cooks: { ok: true, value: [{ name: "TR2", state: "stuck", since: at - 30 * 60_000, doing: "fix the table", done: 1, total: 2 }] },
    plates: { ok: true, value: [{ slice: "TR1", verdict: "ISSUES", commit: "c539697", at: null, from: "ln/TR1/verdict.md" }, { slice: "MS1", verdict: "PASS", commit: null, at: null, from: "t/o.tsv:4" }] },
    decisions: { ok: true, value: 52 },
    faults: { ok: false, pending: false, file: "work/faults.tsv", why: "missing" },
    hypotheses: { ok: true, value: { measured: true, from: "before wave 1", to: "wave 1", rows: [{ label: "Lane escapes", before: "0 of 1", after: "2 of 6" }] } },
  };
  const html = renderToStaticMarkup(<NowView section={section} write={write} />);
  expect(html).toContain("<td>A-4</td><td>Trail page</td><td><strong>mark Done</strong></td>");
  expect(html).toContain("<td>TR2</td><td><strong>stuck</strong></td><td>30 min ago</td><td>fix the table (1 of 2)</td>");
  expect(html).toContain("<td>TR1</td><td><strong>ISSUES</strong></td><td><code>c539697</code></td>");
  expect(html).toContain("<td>MS1</td><td>PASS</td><td><code>none named</code></td>");
  expect(html).toContain("<td>Decisions today</td><td>52</td>");
  expect(html).toMatch(/<strong>Missing<\/strong> missing<span>work\/faults.tsv<\/span>/);
  expect(html).toContain("<td>Lane escapes</td><td>0 of 1</td><td>2 of 6</td>");
});
