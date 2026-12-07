import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { CardVerification, Verify } from "./index";
import VerifyView from "./view";

const claim = { result: "pass" as const, evidence: "logs/bench.txt", by: "Cook", at: "2026-12-06T10:00:00Z", note: "92 ms median" };
const check = { id: "a1", text: "The board opens in under 100 ms", how: "command" as const, command: "bun test", claim, verified: null };
const row: CardVerification = { id: "PS-12", title: "Board opens fast", area: "studio", status: "review", checks: [check], passed: 0, state: "unverified" };
const render = (s: Verify) => renderToStaticMarkup(<VerifyView section={s} write={async () => ({ ok: true })} />);

it("shows crew evidence and the completed card without a manual review control", () => {
  const passedCheck = { ...check, verified: { result: "pass" as const, by: "Independent crew", at: "2026-12-06T12:10:00Z", note: "Matched pinned revision" } };
  const html = render({ ok: true, problems: [], cards: [row,
    { ...row, id: "PS-13", status: "done", state: "verified", passed: 1, checks: [passedCheck] },
    { ...row, id: "PS-14", status: "done" }] });
  expect(html).toContain("1 of 2 completed cards verified");
  expect(html).toContain("Open cards with check records (1)");
  expect(html).toContain('href="#board/PS-14"');
  expect(html).toContain("No verdict recorded");
  expect(html).toContain("Independent crew");
  expect(html).toContain("logs/bench.txt");
  expect(html).toContain('href="#board/PS-13"');
  expect(html).not.toMatch(/<button|needs your verdict|Could not open evidence/);
});

it("keeps a fixture pass separate from a verified installed workflow", () => {
  const html = render({ ok: true, cards: [], problems: [], managed: { review: { state: "fixture", reason: "No approved image" }, endToEnd: { state: "waiting" } } });
  expect(html).toContain("Installed workflow not verified end to end");
  expect(html).toContain("proven in a fixture, not on the installed path");
  expect(html).toContain("No approved image");
  expect(html).toContain('href="#board/dependencies"');
});
