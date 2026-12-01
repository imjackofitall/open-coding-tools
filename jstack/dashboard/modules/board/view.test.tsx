// The board as the chef first sees it: Waiting on you above five lanes, Done behind its toggle, the card waiting
// on them marked with what is for them, the live line from records, the kitchen line beside the lanes in plain
// words, a part it cannot read as Missing, and a card's words never taken as HTML.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Card } from "../../core/cards";
import type { Board } from "./index";
import BoardView from "./view";

const at = Date.parse("2026-11-30T12:00:00Z");
const base: Card = {
  id: "PS-1", title: "Idea with <b>tags</b>", area: "studio", status: "idea", owner: "Ben", agent: null, size: null, priority: null,
  created: "2026-11-30T09:00:00Z", updated: "2026-11-30T09:00:00Z", acceptance: [], suggestions: [], log: [], body: "", file: ".plans/studio/cards/PS-1.md",
};
const review: Card = {
  ...base, id: "PS-5", title: "Accents", status: "review", agent: "codex", size: "S",
  acceptance: [
    { id: "a1", text: "t", how: "look", command: null, claim: { result: "pass", evidence: "e", by: "codex", at: "2026-11-30T10:00:00Z", note: null }, verified: { result: "pass", by: "Ben", at: "2026-11-30T11:00:00Z", note: null } },
    { id: "a2", text: "t", how: "look", command: null, claim: { result: "pass", evidence: "e", by: "codex", at: "2026-11-30T10:00:00Z", note: null }, verified: null },
  ],
};
const done: Card = { ...base, id: "PS-6", title: "Saved", status: "done" };
const section: Board = {
  ok: true,
  cards: [review, base, done],
  problems: [],
  at,
  line: {
    cooks: { ok: true, value: [{ name: "PS-5", state: "stuck", since: at - 30 * 60_000, doing: "fix the table", done: 1, total: 2 }, { name: "DB1", state: "ended", since: at - 3 * 3_600_000, doing: "build", done: 1, total: 4 }] },
    plates: { ok: true, value: [{ slice: "TR1", verdict: "ISSUES", commit: "c539697", at: null, from: "ln/TR1/verdict.md" }, { slice: "MS1", verdict: "PASS", commit: null, at: null, from: "t/o.tsv:4" }] },
    decisions: { ok: true, value: 52 },
    faults: { ok: false, pending: false, file: "work/faults.tsv", why: "missing" },
    hypotheses: { ok: true, value: { measured: false, from: "wave 1", to: "", rows: [] } },
  },
};

describe("board view", () => {
  const html = renderToStaticMarkup(<BoardView section={section} write={async () => ({ ok: true })} />);
  const faces = html.match(/<li class="board-card[^"]*"[^>]*>.*?<\/li>/g)!;

  it("draws Waiting on you above five lanes, Done behind its toggle, and no list", () => {
    expect(html.indexOf("Waiting on you")).toBeLessThan(html.indexOf('id="board-idea"'));
    for (const [lane, name, n] of [["idea", "Ideas", 1], ["ready", "Ready", 0], ["doing", "Doing", 0], ["review", "Review", 1]] as const) expect(html).toContain(`id="board-${lane}">${name} <span class="count">${n}</span>`);
    expect(html).not.toContain('id="board-done"');
    expect(html).not.toContain("board-list");
    // Compact on, Done and List off, as the board first opens.
    const toggles = [...html.matchAll(/aria-pressed="(true|false)"><svg.*?<\/svg> ([A-Za-z ]+)</g)].map((m) => [m[2], m[1]]);
    expect(toggles).toEqual([["Needs me", "false"], ["Compact", "true"], ["Done", "false"], ["List", "false"]]);
  });

  it("marks the card back for review in the strip and in its lane, with what is for the chef", () => {
    const back = faces.filter((c) => c.includes('data-id="PS-5"'));
    expect(back).toHaveLength(2);
    for (const f of back) {
      expect(f).toContain('class="board-card sk tint needs"');
      expect(f).toContain("2 for you");
      expect(f).toContain("Checks <b>1/2</b>");
      // Its cook is named for it, so the live line is the cook's.
      expect(f).toContain("<b>Live</b> PS-5 stuck: fix the table (1 of 2)");
    }
    const idea = faces.find((c) => c.includes('data-id="PS-1"'))!;
    expect(idea).toContain('class="board-card sk"');
    expect(idea).toContain("No checks yet");
    expect(idea).toContain("Idea with &lt;b&gt;tags&lt;/b&gt;");
  });

  it("puts the kitchen line beside the lanes in plain words", () => {
    const side = html.slice(html.indexOf('class="board-side')).replaceAll("<!-- -->", "");
    expect(side).toContain('<li class="stuck"><span class="board-cook"><b>PS-5</b> <span class="board-state">stuck</span>');
    // Cooks that ended and plates that passed are one line each, so trouble and work in hand fit the screen.
    expect(side).toContain('<p class="board-group-line"><b>Ended</b> (1): DB1</p>');
    expect(side).toContain('<li><b>TR1 issues</b> at <span class="board-sha">c539697</span></li>');
    expect(side).toContain("<li>MS1 no commit named</li>");
    expect(side).toContain("<b>52</b> decisions today");
    expect(side).toContain("Hypotheses <b>not measured</b>: only one wave so far");
    expect(side).toMatch(/<strong>Missing<\/strong> missing<span>work\/faults.tsv<\/span>/);
  });
});
