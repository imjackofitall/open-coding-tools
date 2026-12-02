import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { read } from "./index";
import FaultsView from "./view";

const write = async () => ({ ok: true }) as never;
const log = [
  "id\tdate\tsource\tcause\tstation\tfault\tchange",
  "F2\t2026-11-02\tlane\tbuilt-before-research\tS1,S2, S3\tit stalled\t",
  "F15\t2026-11-03\tlane\tbuilt-before-research\tS2\tit stalled again\tread the existing guide",
  "F16\t2026-11-03\tlane\tbuilt-before-research\tS2\tit still stalled\tread the existing guide",
  "F17\t2026-11-04\tchef\tcheck-missed-it\tS3\ta broken build passed\tcheck a clean checkout",
  "",
].join("\n");

const render = () => renderToStaticMarkup(
  <FaultsView section={read({ ok: true, file: "work/faults.tsv", value: log })} write={write} />,
).replaceAll("<!-- -->", "");

test("FAULTS-3 draws each id as a plain cell and a fault no change names strong", () => {
  const html = render();
  const rows = html.match(/<tr>[^]*?<\/tr>/g) ?? [];
  expect(rows.find((row) => row.includes("<td>F2</td>"))).toMatch(/it stalled.*<strong>none yet<\/strong>/);
  expect(rows.find((row) => row.includes("<td>F15</td>"))).toContain("it stalled again");
});

test("a cause partly removed names the faults no change has removed yet", () => {
  expect(render()).toContain("<strong>1 not removed yet: F2.</strong>");
});

test("heads each cause with its words, followed by its code", () => {
  const html = render();
  expect(html).toMatch(/<h2[^>]*>Built before reading what already exists<\/h2>\s*<code[^>]*>built-before-research<\/code>/);
  expect(html).toMatch(/<h2[^>]*>A check or lane passed what it should have failed<\/h2>\s*<code[^>]*>check-missed-it<\/code>/);
});

test("says the change once per cause", () => {
  expect(render().match(/read the existing guide|check a clean checkout/g)).toEqual(["read the existing guide", "check a clean checkout"]);
});

test("one header for every cause", () => {
  const tables = render().match(/<table\b[^>]*>[\s\S]*?<\/table>/g) ?? [];
  const table = tables.join("");
  expect(tables).toHaveLength(1);
  expect(table.match(/<thead>/g)).toHaveLength(1);
  expect(table).toMatch(/<\/thead>[\s\S]*it stalled[\s\S]*a broken build passed/);
});

test("spaces both compact and already spaced station lists", () => {
  expect(render()).toContain("<td>S1, S2, S3</td>");
});
