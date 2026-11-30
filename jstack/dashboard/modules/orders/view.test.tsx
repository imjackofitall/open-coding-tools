// The Orders board's cards: backticked spans in titles, states and next steps show as code, and nothing
// else is taken as markup, so a state never loses words or lets HTML through. A card waiting on the chef
// is in the row above the lanes and in its own lane, marked both times.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Card, Orders } from "./index";
import OrdersView from "./view";

const item: Card = {
  id: "JPX030", kind: "issue", area: "jp-8080", file: "a/issues.md", needs: "chef", status: "gate", lane: "gated",
  title: "Checkout at `d818ab8` holds **work**, saved as `~/x.patch`.",
  note: "Gate. A plain `open` came forward; a lone ` stays, <b>not bold</b>.",
};
const section: Orders = {
  ok: true, first: [item], problems: [], trend: [],
  lanes: [{ key: "now", name: "Now", statuses: ["in-progress"] }, { key: "gated", name: "Gated", statuses: ["gate"] }],
  areas: [{ id: "jp-8080", title: "JP-8080", prefix: "JPX", status: "active", parked: false, file: "a/README.md", next: "Run `npm test`.", items: [item] }],
};

describe("orders view", () => {
  it("renders inline code in title and state, no other markdown or HTML, and marks a card that waits on the chef", () => {
    const html = renderToStaticMarkup(<OrdersView section={section} write={async () => ({ ok: true }) as never} />);
    const cards = html.match(/<li class="order[^"]*"[^>]*>.*?<\/li>/g)!;
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card).toContain(">Waits on you<");
      expect(card).toContain('<p class="order-title">Checkout at <code>d818ab8</code> holds **work**, saved as <code>~/x.patch</code>.</p>');
      expect(card).toContain('<span class="order-area">JP-8080</span>');
    }
    // In full in the row above the lanes; its lane copy is short.
    expect(cards[0]).toContain('class="order sk tint needs chef"');
    expect(cards[0]).toContain("Gate. A plain <code>open</code> came forward; a lone ` stays, &lt;b&gt;not bold&lt;/b&gt;.</p>");
    expect(cards[1]).toContain('class="order sk tint needs chef short"');
    expect(html).toMatch(/Now <span class="count">0<\/span>/);
    expect(html).toMatch(/Gated <span class="count">1<\/span>/);
    expect(html).not.toContain("`d818ab8`");
  });
});
