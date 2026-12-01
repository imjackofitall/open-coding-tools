// The Faults page: each fault's id is a plain cell like the rest of its row, never a row header (which
// Sketchbook draws small and uppercase), and a fault no change names says so strong.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { read } from "./index";
import FaultsView from "./view";

const write = async () => ({ ok: true }) as never;
const log = ["id\tdate\tsource\tcause\tstation\tfault\tchange", "F2\t2026-11-02\tlane\tslow\tS1\tit stalled\t", "F15\t2026-11-03\tlane\tslow\tS2\tit stalled again\tcache it", ""].join("\n");

test("FAULTS-3 draws each id as a plain cell and a fault no change names strong", () => {
  const section = read({ ok: true, file: "work/faults.tsv", value: log });
  const html = renderToStaticMarkup(<FaultsView section={section} write={write} />);
  expect(html).not.toContain('scope="row"');
  expect(html).toContain("<tr><td>F2</td><td>2026-11-02</td><td>lane</td><td>S1</td><td>it stalled</td><td><strong>none yet</strong></td></tr>");
  expect(html).toContain("<tr><td>F15</td><td>2026-11-03</td><td>lane</td><td>S2</td><td>it stalled again</td><td>cache it</td></tr>");
});

test("a cause partly removed names the faults no change has removed yet", () => {
  const html = renderToStaticMarkup(<FaultsView section={read({ ok: true, file: "work/faults.tsv", value: log })} write={write} />);
  expect(html).toContain("<strong>1 not removed yet: F2.</strong>");
});
