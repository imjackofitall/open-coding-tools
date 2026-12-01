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
  id: "PS-1", title: "Idea with <b>tags</b>", area: "studio", status: "idea", owner: "Ben", agent: null, estimate: null, priority: null,
  created: "2026-11-30T09:00:00Z", updated: "2026-11-30T09:00:00Z", archived: null, acceptance: [], suggestions: [], log: [], body: "", file: ".plans/studio/cards/PS-1.md",
};
const review: Card = {
  ...base, id: "PS-5", title: "Accents", status: "review", agent: "codex", estimate: { range: "0.3-0.7", confidence: "3", why: "Like the last board slice", by: "codex", at: "2026-11-30T09:00:00Z" },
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
  chef: "Ben",
  history: [],
  line: {
    cooks: {
      ok: true,
      value: [
        { name: "PS-5", title: null, state: "stuck", since: at - 30 * 60_000, doing: "fix the table", done: 1, total: 2 },
        { name: "KB2", title: "Fix what the independent check found", state: "working", since: at - 60_000, doing: "write the tests", done: 3, total: 9 },
        { name: "DB1", title: "The first screen answers the chef", state: "ended", since: at - 3 * 3_600_000, doing: "build", done: 1, total: 4 },
        { name: "coordinator", title: null, state: "idle", since: null, doing: "Watch the line", done: 1, total: 3 },
      ],
    },
    plates: {
      ok: true,
      value: [
        { slice: "TR1", title: "The trail and faults modules", verdict: "ISSUES", commit: "c539697", at: null, from: "ln/TR1/verdict.md" },
        { slice: "KB2", title: "Fix what the independent check found", verdict: "BLOCKED", commit: "4ea598f", at: null, from: "ln/KB2/verdict.md" },
        { slice: "MS1", title: null, verdict: "PASS", commit: null, at: null, from: "t/o.tsv:4" },
      ],
    },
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
    expect(toggles).toEqual([["Needs me", "false"], ["Archived", "false"], ["Compact", "true"], ["Done", "false"], ["List", "false"]]);
  });

  it("keeps an archived card off the lanes and out of Waiting on you until the archive is shown", () => {
    const put: Card = { ...review, id: "PS-8", title: "Put away", archived: "2026-11-30T11:30:00Z" };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [put, base] }} write={async () => ({ ok: true })} />);
    expect(page).not.toContain('data-id="PS-8"');
    expect(page).toContain("Nothing waits on you");
  });

  it("marks the card back for review in its lane, and says in the strip what it wants, without drawing it twice", () => {
    const [lane, twice] = faces.filter((c) => c.includes('data-id="PS-5"'));
    expect(twice).toBeUndefined();
    expect(lane).toContain('class="board-card sk needs"');
    expect(html).toContain('<p class="board-todo">Mark 1 card Done and sign off 1 check.</p>');
    expect(html.replaceAll("<!-- -->", "")).toContain('<b>mark Done; 1 check to sign off</b> Accents <code class="board-id">PS-5</code>');
    expect(lane).toContain("2 for you");
    expect(lane).toContain("Checks <b>1/2</b>");
    // Its cook is named for it, so the live line is the cook's.
    expect(lane).toContain("<b>Live</b> its cook is stuck: fix the table (1 of 2)");
    const idea = faces.find((c) => c.includes('data-id="PS-1"'))!;
    expect(idea).toContain('class="board-card sk"');
    expect(idea).toContain("No checks yet");
    expect(idea).toContain("Idea with &lt;b&gt;tags&lt;/b&gt;");
  });

  it("says a card's suggested checks wait on the chef, never that it has no checks", () => {
    const check = (id: string) => ({ id, by: "executive chef", at: "2026-11-30T10:00:00Z", kind: "check" as const, text: "t", state: "open" as const });
    const proposed: Card = { ...base, id: "KT-1", agent: "executive chef", suggestions: [check("s1"), check("s2"), { ...check("s3"), state: "rejected" }] };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [proposed] }} write={async () => ({ ok: true })} />);
    const lane = page.match(/<li class="board-card[^"]*"[^>]*>.*?<\/li>/g)!.at(-1)!;
    // Counted in its "n for you", which names them; the face does not say them twice.
    expect(lane).toContain("2 for you");
    expect(lane).toContain('data-tip="2 checks to accept"');
    expect(lane).not.toContain("board-progress");
    expect(lane).not.toContain("No checks yet");
  });

  it("puts the kitchen line beside the lanes in plain words, codes after", () => {
    const side = html.slice(html.indexOf('class="board-side')).replaceAll("<!-- -->", "");
    // A cook with a brief is named by it; one without, by its task in hand.
    // A cook's state leads the line under its name, so it never reads as part of the name.
    expect(side).toMatch(/<li class="working"><b class="board-cook">Fix what the independent check found<\/b><span class="board-doing"><span class="board-state">Working<\/span>: write the tests \(3 of 9 done\) · last change \d\d:\d\d · KB2<\/span>/);
    expect(side).toContain('<li class="stuck"><b class="board-cook">fix the table</b><span class="board-doing"><span class="board-state">Stuck</span>:');
    // A role is named as itself, its task under it, so the task is never read as a slice cook's.
    expect(side).toContain('<li class="idle"><b class="board-cook">Coordinator</b><span class="board-doing"><span class="board-state">Idle</span>: Watch the line (1 of 3 done)</span>');
    // Each cook's first line is what it is on: never a slice code, a card id or a commit.
    const names = [...side.matchAll(/<b class="board-cook">(.*?)<\/b>/g)].map((m) => m[1]);
    expect(names).toEqual(["fix the table", "Fix what the independent check found", "Coordinator"]);
    for (const name of names) expect(name).not.toMatch(/\b[A-Z]+-?\d+\b|\b[0-9a-f]{7,40}\b/);
    // Cooks that ended and plates that passed fold away, so trouble and work in hand fit the screen; so does
    // trouble on a slice no cook still works, while a working cook's trouble stays in view.
    expect(side).toContain('<summary><b>Ended</b> (1)</summary><ul class="board-names"><li>The first screen answers the chef<span class="board-code"> · DB1</span></li>');
    expect(side).toContain('<ul class="board-trouble"><li><b>Fix what the independent check found</b><span class="board-doing"><span class="board-state">Blocked</span> · KB2 at 4ea598f</span>');
    expect(side).toContain('<summary><b>Earlier trouble</b> (1)</summary><ul class="board-names"><li>The trail and faults modules: found issues<span class="board-code"> · TR1 at c539697</span>');
    expect(side).toContain("<summary><b>Passed</b> (1)</summary>");
    expect(side).toContain("<b>52</b> decisions today");
    expect(side).toContain("Hypotheses <b>not measured</b>: only one wave so far");
    expect(side).toMatch(/<strong>Missing<\/strong> missing<span>work\/faults.tsv<\/span>/);
  });
});
