// The Orders view's text: backticked spans in plans and statuses show as code, and nothing else is
// taken as markup, so a status never loses words or lets HTML through.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Item, Orders } from "./index";
import OrdersView from "./view";

const item: Item = {
  id: "JPX030", kind: "issue", area: "jp-8080", file: "a/issues.md", needs: "chef", status: "gate",
  title: "Checkout at `d818ab8` holds **work**, saved as `~/x.patch`.",
  note: "Gate. A plain `open` came forward; a lone ` stays, <b>not bold</b>.",
};
const section: Orders = {
  ok: true, first: [item], problems: [],
  areas: [{ id: "a", title: "A", prefix: "JPX", status: "active", parked: false, file: "a/README.md", next: "Run `npm test`.", items: [item] }],
};

describe("orders view", () => {
  it("renders inline code in plan, status and next step, and no other markdown or HTML", () => {
    const html = renderToStaticMarkup(<OrdersView section={section} write={async () => ({ ok: true }) as never} />);
    const row = html.match(/<tr><th scope="row" class="id">JPX030<\/th>.*?<\/tr>/)![0];
    expect(row).toContain('<td class="item">Checkout at <code>d818ab8</code> holds **work**, saved as <code>~/x.patch</code>.');
    expect(row).toContain('<td class="area">jp-8080</td>');
    expect(row).toContain("Gate. A plain <code>open</code> came forward; a lone ` stays, &lt;b&gt;not bold&lt;/b&gt;.</td>");
    expect(html).toContain("Next: Run <code>npm test</code>.");
    expect(html).not.toContain("`d818ab8`");
  });
});
