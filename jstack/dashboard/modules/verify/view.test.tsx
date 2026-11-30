// The verify page says plainly what to check: a command item names its command, a look item says to
// check by eye and where. The first item is picked and offers its verdict keys; the rest show only
// where their evidence is.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Row, Verify } from "./index";
import VerifyView from "./view";

const row = (more: Partial<Row>): Row => ({
  card: "PS-12", title: "Board opens fast", area: "studio", status: "review", seen: "2026-11-30T01:00:00Z",
  item: "a1", text: "The board opens in under 100 ms", how: "command", command: "npm run bench", claim: null, failed: null, yours: true, ...more,
});
const claim = { result: "pass" as const, evidence: "logs/bench.txt", by: "cook-1", at: "2026-11-30T10:00:00Z", note: "92 ms median" };
const render = (s: Verify) => renderToStaticMarkup(<VerifyView section={s} write={async () => ({ ok: true })} />);

describe("verify view", () => {
  it("names the command, the claim and the evidence, and picks the first item", () => {
    const html = render({
      ok: true, problems: [], trend: [],
      rows: [row({ claim }), row({ item: "a2", how: "look", command: null, text: "The lanes read well in dark mode", claim: { ...claim, evidence: "https://example.com/dark.png" } })],
    });
    expect(html).toContain("Run <code>npm run bench</code>");
    expect(html).toMatch(/<strong>cook-1<\/strong> says it passes, .*: 92 ms median/);
    expect(html).toContain("Check this by eye, in the evidence below.");
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).toContain("Opening it…");
    expect(html).toContain('<a href="https://example.com/dark.png" target="_blank" rel="noreferrer">');
    expect(html.match(/data-verdict="pass"/g)).toHaveLength(1);
    expect(html).toContain("2 waiting for your verdict");
  });

  it("says when nothing waits, and names a missing source", () => {
    expect(render({ ok: true, rows: [], problems: [], trend: [] })).toContain("Nothing to verify. Every claimed item has your verdict.");
    expect(render({ ok: false, pending: false, file: ".plans", why: "no cards folder" })).toContain("no cards folder");
  });
});
