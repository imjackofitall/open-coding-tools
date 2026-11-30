// The board as the human first sees it: six lanes with their counts, a card waiting on them marked, the
// agents' work in plain words, and a card's words never taken as HTML.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Card, Deck } from "../../core/cards";
import BoardView from "./view";

const base: Card = {
  id: "PS-1", title: "Idea with <b>tags</b>", area: "studio", status: "idea", owner: "Ben", agent: null, size: null,
  created: "2026-11-30T09:00:00Z", updated: "2026-11-30T09:00:00Z", acceptance: [], suggestions: [], log: [], body: "", file: ".plans/studio/cards/PS-1.md",
};
const review: Card = {
  ...base, id: "PS-5", title: "Accents", status: "review", agent: "codex", size: "S",
  acceptance: [
    { id: "a1", text: "t", how: "look", command: null, claim: { result: "pass", evidence: "e", by: "codex", at: "2026-11-30T10:00:00Z", note: null }, verified: { result: "pass", by: "Ben", at: "2026-11-30T11:00:00Z", note: null } },
    { id: "a2", text: "t", how: "look", command: null, claim: { result: "pass", evidence: "e", by: "codex", at: "2026-11-30T10:00:00Z", note: null }, verified: null },
  ],
};
const section: Deck = { ok: true, cards: [review, base], problems: [] };

describe("board view", () => {
  it("draws six lanes, marks the card back for review, and says the agent's work plainly", () => {
    const html = renderToStaticMarkup(<BoardView section={section} write={async () => ({ ok: true })} />);
    for (const [lane, n] of [["Idea", 1], ["Shaping", 0], ["Ready", 0], ["Doing", 0], ["Review", 1], ["Done", 0]] as const) expect(html).toContain(`${lane} <span class="count">${n}</span>`);
    const cards = html.match(/<li class="board-card[^"]*"[^>]*>.*?<\/li>/g)!;
    expect(cards).toHaveLength(2);
    const [idea, back] = [cards.find((c) => c.includes("PS-1"))!, cards.find((c) => c.includes("PS-5"))!];
    expect(back).toContain('class="board-card sk tint needs"');
    expect(back).toContain("codex says it&#x27;s done. 1 to check.");
    expect(back).toContain("1 of 2 checks passed");
    expect(idea).toContain('class="board-card sk"');
    expect(idea).toContain("No checks yet");
    expect(idea).toContain("Idea with &lt;b&gt;tags&lt;/b&gt;");
    expect(html).toContain("Nothing ready for an agent.");
  });
});
