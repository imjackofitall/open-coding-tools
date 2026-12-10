// The board as the chef first sees it: five lanes with Done shown, the layouts under View as the Board prototypes
// draw them, the card waiting on them marked with what is for them, the live line from records, the kitchen line in
// plain words, a part it cannot read as Missing, and a card's words never taken as HTML.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Card } from "../../core/cards";
import type { Board } from "./index";
import { KitchenActivity } from "../overview/kitchen-activity";
import { CardDescription, readingOf } from "./card-reading";
import { CardProperties, checkWords } from "./card-issue";
import BoardView from "./view";
import { findWorkItems, indexWork, WorkItemHeader, WorkItemsPanel, WorkTree } from "./work-items-view";
import type { WorkMenu } from "./work-items";
import { BoardDependencies } from "./dependencies";
import { CardFace } from "./card-face";

const at = Date.parse("2026-11-30T12:00:00Z");
const base: Card = {
  id: "PS-1", title: "Idea with <b>tags</b>", area: "studio", status: "idea", owner: "Ben", agent: null, estimate: null, priority: null,
  created: "2026-11-30T09:00:00Z", updated: "2026-11-30T09:00:00Z", archived: null, acceptance: [], suggestions: [], log: [], body: "", file: ".plans/studio/cards/PS-1.md",
};
const review: Card = {
  ...base, id: "PS-5", title: "Accents", status: "review", agent: "codex", priority: "P0", estimate: { range: "0.3-0.7", confidence: "3", why: "Like the last board slice", by: "codex", at: "2026-11-30T09:00:00Z" },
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

const menu: WorkMenu = {
  id: "MP001",
  title: "Repeatable workflows",
  file: ".plans/menus/MP001-repeatable-workflows.md",
  summary: "Keep each run repeatable.",
  described: true,
  implementation: true,
  approved: false,
  cards: [
    { id: "PS-5", title: "Run the checks", slices: [
      { id: "PS-5-S1", title: "Freeze the setup", phase: "Bun" },
      { id: "PS-5-S10", title: "Build the executable", phase: "Go" },
    ] },
    { id: "PS-1", title: "Try it again", slices: [] },
  ],
};

const laneOf = (page: string, status: Card["status"]) => page.split(`aria-labelledby="board-${status}"`)[1]?.split("</section>")[0];

describe("board view", () => {
  const html = renderToStaticMarkup(<BoardView section={section} write={async () => ({ ok: true })} />);
  const faces = html.match(/<li class="board-card[^"]*"[^>]*>.*?<\/li>/g)!;

  it("R-PPUI-12 opens as the Board prototypes draw it: five lanes, the layouts under View, no Overview link, compact faces", () => {
    for (const [lane, name, n] of [["idea", "Ideas", 1], ["ready", "Ready", 0], ["doing", "Doing", 0], ["review", "Review", 1], ["done", "Done", 1]] as const) {
      expect(html).toContain(`id="board-${lane}">${name} <span class="count">${n}</span>`);
    }
    expect(laneOf(html, "done")).toContain("Saved");
    expect(html).not.toContain("board-card-list");
    expect(html).not.toContain("Overview decisions");
    expect(html).toMatch(/aria-label="Board layout"><button[^>]*aria-pressed="true">Kanban<\/button><button[^>]*aria-pressed="false">List<\/button><button[^>]*aria-pressed="false">Dependency map<\/button><\/div>/);
    // Compact until the chef turns it off: no area or size on the face.
    expect(laneOf(html, "review")).not.toMatch(/board-(?:area|size)/);
  });

  describe("R-PPUI-12 a card face, as the Kanban prototype draws it", () => {
    const planned: WorkMenu = { ...menu, approved: true, cards: [{ ...menu.cards[0]!, dependsOn: ["PS-1", "PS-6"] }, ...menu.cards.slice(1)] };
    const cooks = [{ name: "PS-5-S1", title: null, state: "working" as const, since: at, doing: "freeze it", done: 1, total: 2 }];
    const review = laneOf(renderToStaticMarkup(<BoardView section={{ ...section, menus: [planned], line: { ...section.line!, cooks: { ok: true, value: cooks } } }}
      write={async () => ({ ok: true })} />), "review")!;

    it("names its state in the singular, with the mark that it opens", () => {
      expect(laneOf(html, "idea")).toContain('<span class="board-menu-value">Idea</span><span aria-hidden="true">▾</span>');
    });

    it("names only the cards that still block it", () => {
      expect(review).toContain('<p class="board-blocked">Blocked by PS-1</p>');
    });

    it("shows each slice's cook as the model's mascot, then the slice", () => {
      expect(review).toMatch(/class="board-who board-slice-cook"><span aria-hidden="true"><svg[^]*?<\/span><span translate="no">PS-5-S1<\/span>/);
    });
  });

  it.each(["anthropic/claude-opus-5-5", "openai-codex/gpt-6.2-sol"])("names who has the card, Chip, with %s in its tooltip", (agentModel) => {
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [{ ...review, agent: "Chip", agentModel }] }} write={async () => ({ ok: true })} />);
    const lane = laneOf(page, "review");
    expect(lane).toContain('alt="Chipolata"');
    expect(lane).toContain(">Chip</span>");
    expect(lane).toContain(`data-tip="Chip · ${agentModel}"`);
  });

  it("R-PPUI-15 a face names who has the card and never its area", () => {
    const face = renderToStaticMarkup(<CardFace c={{ ...review, agent: "cook-real-card" }} compact={false} />);
    expect([face.includes(">cook-real-card</span>"), face.includes(review.area), face.includes(">Cook<")]).toEqual([true, false, false]);
  });

  it("R-PPUI-14 a card with no priority shows a faint mark that opens the priorities", () => {
    const face = renderToStaticMarkup(<CardFace c={{ ...review, priority: null }} readOnly={false} onPriority={() => {}} />);
    expect(face).toMatch(/<button type="button" class="board-tool" aria-haspopup="menu" aria-expanded="false" aria-label="Priority: No priority"><span class="priority-badge none" title="No priority"><svg[^]*?<\/svg><\/span><\/button>/);
  });

  it("keeps an archived card off the lanes until the archive is shown", () => {
    const put: Card = { ...review, id: "PS-8", title: "Put away", archived: "2026-11-30T11:30:00Z" };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [put, base] }} write={async () => ({ ok: true })} />);
    expect(page).not.toContain('data-id="PS-8"');
  });

  it("counts automatic passes on the tile before the reviewed candidate lands", () => {
    const command = "bun test";
    const card: Card = { ...review, acceptance: [{ ...review.acceptance[0]!, how: "command", command, verified: null }] };
    const withRun = (tested: string) => laneOf(renderToStaticMarkup(<BoardView section={{ ...section, cards: [card], verification: {
      [card.id]: { card: card.id, slice: "S1", commit: "f".repeat(40), landed: false, checks: { a1: { command: tested, state: "passed" } } },
    } }} write={async () => ({ ok: true })} />), "review");
    expect(withRun(command)).toContain("1 of 1 checks passed");
    expect(withRun(command)).toContain("Awaiting landing");
    expect(withRun(command)).not.toContain("Ready for you to mark Done");
    expect(withRun("old test command")).toContain("0 of 1 checks passed");
  });

  it("shows a waiting card once, in its lane, with live cook status", () => {
    const copies = faces.filter((c) => c.includes('data-id="PS-5"'));
    expect(copies).toHaveLength(1);
    const card = copies[0]!;
    expect(card).toContain("Accents");
    expect(card).toContain("1 of 2 checks passed");
    expect(card).toContain("Stuck: fix the table");
    expect(card).toContain('aria-label="Move to column: Review"');
    expect(card).toContain('aria-label="PS-5 more"');
    expect(html).not.toContain("Pending decisions");
    const idea = faces.find((c) => c.includes('data-id="PS-1"'))!;
    expect(idea).toContain("No checks yet");
    expect(idea).toContain("Idea with &lt;b&gt;tags&lt;/b&gt;");
  });

  it("shows an independent failure on the tile without asking the chef to move it to Done", () => {
    const command = { ...review.acceptance[0]!, how: "command" as const, command: "bun test presets", text: "Preset tests pass" };
    const card = { ...review, acceptance: [command] };
    const page = renderToStaticMarkup(<BoardView section={{
      ...section, cards: [card],
      verification: { [card.id]: { card: card.id, slice: "PS5", commit: "c".repeat(40), checks: { a1: { command: command.command, state: "failed", detail: "Fixture mismatched" } } } },
    }} write={async () => ({ ok: true })} />);
    expect(laneOf(page, "review")).toContain("A check failed");
    expect(page).not.toContain("Ready for you to mark Done");
  });

  it("says a card's suggested checks wait on the chef, never that it has no checks", () => {
    const check = (id: string) => ({ id, by: "executive chef", at: "2026-11-30T10:00:00Z", kind: "check" as const, text: "t", state: "open" as const });
    const proposed: Card = { ...base, id: "KT-1", agent: "executive chef", suggestions: [check("s1"), check("s2"), { ...check("s3"), state: "rejected" }] };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [proposed] }} write={async () => ({ ok: true })} />);
    const lane = laneOf(page, "idea")!;
    expect(lane).not.toContain("No checks yet");
  });

  it("keeps station, independent verdict and count details in Overview rather than the Board", () => {
    expect(html).not.toContain("Work in progress");
    expect(html).not.toContain("Today’s numbers");
    const page = renderToStaticMarkup(<KitchenActivity activity={{
      ...section.line!, at: section.at, slices: [],
    }} />).replaceAll("<!-- -->", "");
    expect(page).toContain("Other cooks and roles (2)");
    expect(page).toContain("Coordinator");
    expect(page).toContain("The first screen answers the chef");
    expect(page).toContain("Stuck: fix the table");
    expect(page).toContain("Blocked · KB2 at 4ea598f · ln/KB2/verdict.md");
    expect(page).toContain("Found issues · TR1 at c539697 · ln/TR1/verdict.md");
    expect(page).toContain("Passed · MS1 · t/o.tsv:4");
    expect(page).toContain('<a href="#verify">Open Verify for card checks and evidence</a>');
    expect(page).toContain("<b>52</b> decisions today");
    expect(page).toContain("Hypotheses <b>not measured</b>: only one wave so far");
    expect(page).toMatch(/<strong>Missing<\/strong> missing<span>work\/faults.tsv<\/span>/);
  });
});

describe("board work items", () => {
  it("keeps unapproved menus in Ideas, and reserves Review for cards", () => {
    const idea: WorkMenu = { ...menu, id: "MP002", title: "Improve the flow", implementation: false, cards: [] };
    const locked: WorkMenu = { ...menu, id: "MP003", title: "Locked implementation", described: false, cards: [] };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [review], menus: [menu, idea, locked] }} write={async () => ({ ok: true })} />);
    expect(laneOf(page, "idea")).toContain('href="#board/MP001"');
    expect(laneOf(page, "idea")).toContain('href="#board/MP002"');
    expect(laneOf(page, "idea")).toContain('href="#board/MP003"');
    expect(laneOf(page, "review")).not.toContain('data-id="MP001"');
    expect(laneOf(page, "review")).toContain('data-id="PS-5"');
  });

  it("mixes an approved menu and its active card but does not put deferred cards up for approval", () => {
    const active: Card = { ...base, id: "PS-5", title: "Run the checks", status: "doing" };
    const blocked: Card = { ...base, title: "Try it again", acceptance: review.acceptance.map((check) => ({ ...check, claim: null, verified: null })) };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [active, blocked], menus: [{ ...menu, approved: true }] }} write={async () => ({ ok: true })} />);
    const doing = laneOf(page, "doing");
    expect(doing).toContain('data-id="MP001"');
    expect(doing).toContain('data-id="PS-5"');
    expect(doing).toContain('Menu <a href="#board/MP001">MP001</a>');
    expect(page).not.toContain('data-id="PS-1"');
  });

  it("keeps a slice blocker visible on its active card after the cook stops", () => {
    const line = section.line!;
    const cards: Card[] = [{ ...base, id: "PS-5", status: "doing" }];
    const plate = { slice: "PS-5-S1", title: "The lock loses a platform", verdict: "BLOCKED" as const, commit: "c539697", at: null, from: "work/trail/order.tsv:4" };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards, menus: [{ ...menu, approved: true }], line: { ...line, cooks: { ok: true, value: [] }, plates: { ok: true, value: [plate] } } }} write={async () => ({ ok: true })} />);
    expect(laneOf(page, "doing")).toContain("Independent check blocked");
  });

  it("finds exactly the requested identifier, or a slice by title", () => {
    const work = indexWork([menu], section.cards);
    expect(findWorkItems("ps-5-s1", work).map((match) => match.id)).toEqual(["PS-5-S1"]);
    expect(findWorkItems(" ps-5 ", work).map((match) => match.id)).toEqual(["PS-5"]);
    expect(findWorkItems("mp001", work).map((match) => match.id)).toEqual(["MP001"]);
    expect(findWorkItems("executable", work).map((match) => match.id)).toEqual(["PS-5-S10"]);
  });

  it("shows every card's slices in the List without a click or a deep link", () => {
    const work = indexWork([menu], section.cards);
    expect(renderToStaticMarkup(<WorkTree items={work.items} current={null} cards={work.cardsById} />)).toMatch(/href="#board\/PS-5-S1"[^]*href="#board\/PS-5-S10"/);
  });

  it("marks a deep-linked slice as current in the List", () => {
    const work = indexWork([menu], section.cards);
    expect(renderToStaticMarkup(<WorkTree items={work.items} current="PS-5-S1" cards={work.cardsById} />)).toContain('href="#board/PS-5-S1" data-work-link="PS-5-S1" aria-current="true"');
  });

  it("names only unfinished prerequisites on a List row", () => {
    const work = indexWork([{ ...menu, cards: [{ id: "PS-5", title: "Accents", slices: [], dependsOn: ["PS-6", "PS-1"] }] }], section.cards);
    expect(renderToStaticMarkup(<WorkTree items={work.items} current={null} cards={work.cardsById} />)).toContain("<small>Blocked by PS-1</small>");
  });

  it("names a prerequisite the card's own file declares on its List row", () => {
    const cards = section.cards.map((c) => c.id === "PS-5" ? { ...c, dependsOn: ["PS-1"] } : c);
    const work = indexWork([{ ...menu, cards: [{ id: "PS-5", title: "Accents", slices: [] }] }], cards);
    expect(renderToStaticMarkup(<WorkTree items={work.items} current={null} cards={work.cardsById} />)).toContain("<small>Blocked by PS-1</small>");
  });

  it("groups cards on no menu in the List's last well", () => {
    const work = indexWork([menu], section.cards);
    expect(renderToStaticMarkup(<WorkTree items={work.items} current={null} cards={work.cardsById} ordinary={[base]} />)).toMatch(/MP001[^]*On no menu[^]*1 card/);
  });

  it("offers no column picker for a card its approved menu has not moved to Ready", () => {
    const work = indexWork([{ ...menu, approved: true }], section.cards);
    const row = renderToStaticMarkup(<WorkTree items={work.items} current={null} cards={work.cardsById} onMove={async () => {}} />).split('data-work-link="PS-1"')[1]!.split("</li>")[0];
    expect(row).toMatch(/<span class="board-state">Blocked<\/span>(?![^]*Move to column)/);
  });

  it("groups declared slices for an upcoming card without exposing live card actions", () => {
    const work = indexWork([{ ...menu, approved: true }], []);
    const item = work.byId.get("PS-5")!;
    const page = renderToStaticMarkup(<><WorkItemHeader item={item} onClose={() => {}} /><WorkItemsPanel item={item} line={section.line} /></>);
    expect(page).toContain('href="#board/MP001"');
    expect(page).toMatch(/<h4>Bun<\/h4>.*?Freeze the setup.*?<h4>Go<\/h4>.*?Build the executable/);
    expect(page).toContain("This card has not been published.");
    expect(page).not.toContain("Done when");
  });
});

describe("a card face's priority and what it is for", () => {
  const words = "[MUD001 delivery menu](m.md)\n\nThe chef reads what the card is for first.\n\n## Slices\n\n- A: Do it";
  const face = (card: Partial<Card>, compact = false) =>
    renderToStaticMarkup(<CardFace c={{ ...review, body: words, ...card }} parent="MP001" blockedBy={["PS-1"]} compact={compact} />);

  it("R-PPUI-14 a card's priority shows as a coloured badge with its word", () => {
    // P0 Urgent in red, P1 High in orange, P2 Medium in yellow and P3 Low in grey (specifications/play-pen/screens.md);
    // one proposed in the card's words says so; no priority, no badge.
    const rows: [Card["priority"], string][] = [["P0", words], ["P1", words], ["P2", words], ["P3", words], [null, "Proposed priority: P1. The chef sets it."], [null, words]];
    const badges = rows.map(([priority, body]) =>
      /<span class="priority-badge[^"]*" role="img" data-priority="(P\d)" aria-label="([^"]+)"[^>]*><svg[^]*?<\/svg>(\w+)<\/span>/.exec(face({ priority, body }))?.slice(1) ?? null);
    expect(badges).toEqual([
      ["P0", "Priority P0: Urgent", "Urgent"], ["P1", "Priority P1: High", "High"], ["P2", "Priority P2: Medium", "Medium"],
      ["P3", "Priority P3: Low", "Low"], ["P1", "Proposed priority P1: High", "High"], null,
    ]);
  });

  it.each([
    ["its menu link alone", "[MUD001 delivery menu](m.md)", null],
    ["its proposed priority alone", "Proposed priority: P1. The chef sets it.", null],
    ["only its slices", "## Slices\n\n- A: Do it", null],
    ["no words", "", null],
    ["a heading before its words", "## Issue\n\nSaving drops the *last* note.", "Saving drops the last note."],
  ])("a face with %s says what the card is for only from its prose", (_, body, about) => {
    expect(/<p class="board-about">([^<]*)<\/p>/.exec(face({ body }))?.[1] ?? null).toBe(about);
  });

  it("R-PPUI-15 a face leads with its first prose paragraph, before its menu, blockers and checks", () => {
    expect(face({})).toMatch(/class="board-title"[^]*?<p class="board-about">The chef reads what the card is for first\.<\/p><p class="board-foot board-parent">[^]*board-blocked[^]*board-progress/);
  });

  it("R-PPUI-15 a compact face keeps what the card is for, in one line", () => {
    expect(face({}, true)).toContain('<p class="board-about one-line">The chef reads what the card is for first.</p>');
  });

  const about = (body: string) => /<p class="board-about">([^<]*)<\/p>/.exec(face({ body }))?.[1] ?? null;
  it.each([
    ["only who sets it", "The chef sets it.\n\nThe point.", "The point."],
    ["nothing, when the proposal says more", "Proposed priority: P0. Saving drops the last note.", "Proposed priority: P0. Saving drops the last note."],
  ])("R-PPUI-15 a face skips a line that only proposes a priority: %s", (_, body, expected) => {
    expect(about(body)).toBe(expected);
  });

  // Regression pins: the picker skipped these before R-PPUI-15 widened. UD-12's opening words, as this kitchen's Board
  // holds them.
  const ud12 = "\nProposed priority: P0.\n\nProblem: Chiperus can start, read the kitchen and record its decisions, but level 1 gives it no way to run a cook.\n\nOutcome: Chiperus opens a native Chipolata cook on a Ready card through jstack's launcher.";
  it.each([
    ["UD-12's proposal", ud12, "Problem: Chiperus can start, read the kitchen and record its decisions, but level 1 gives it no way to run a cook."],
    ["a proposal and who sets it", "Proposed priority: P1. The chef sets it.\n\nThe point.", "The point."],
  ])("regression pin: a face skips %s", (_, body, expected) => {
    expect(about(body)).toBe(expected);
  });

  it("gives a List row the face's badge and what the card is for", () => {
    const work = indexWork([{ ...menu, cards: [{ id: "PS-5", title: "Accents", slices: [] }] }], [{ ...review, body: words }]);
    expect(renderToStaticMarkup(<WorkTree items={work.items} current={null} cards={work.cardsById} compact={false} />))
      .toMatch(/data-priority="P0"[^]*?Urgent<\/span><a [^]*?Accents<\/a><\/span><p class="blist-about">The chef reads what the card is for first\.<\/p>/);
  });

  it("keeps what the card is for on a compact List row, in one line", () => {
    const work = indexWork([{ ...menu, cards: [{ id: "PS-5", title: "Accents", slices: [] }] }], [{ ...review, body: words }]);
    expect(renderToStaticMarkup(<WorkTree items={work.items} current={null} cards={work.cardsById} compact />))
      .toContain('<p class="blist-about one-line">The chef reads what the card is for first.</p>');
  });
});

describe("an open card's words", () => {
  it.each([
    ["a line of menu links", "[MUD001 delivery menu](m.md) · [Spec](s.md)\n\nThe point."],
    ["a bold menu link", "**[MUD001 delivery menu](m.md)**\n\nThe point."],
    ["a bare address", "https://example.com/menus/MUD001\n\nThe point."],
    ["a table", "| Part | Owner |\n|---|---|\n| a | b |\n\nThe point."],
    ["the proposed priority", "Proposed priority: P0.\n\nThe point."],
    ["only who sets the priority", "The chef sets it.\n\nThe point."],
    ["a heading", "## Issue\n\nThe point."],
    ["indented code", "    const limit = 5;\n\nThe point."],
  ])("R-PPUI-13 the brief skips %s for the first prose paragraph", (_, words) => {
    expect(readingOf(words).lead).toBe("The point.");
  });

  it("R-PPUI-13 the brief is never a paragraph under the slices", () => {
    expect(readingOf("[MUD001 delivery menu](m.md)\n\n## Slices\n\n- A: Do it\n\nUnder the slices.").lead).toBeNull();
  });

  it("gives the tile the brief as plain text", () => {
    expect(readingOf("The *save* button does [nothing](x.md).").about).toBe("The save button does nothing.");
  });

  it("puts what the card is for first, and the rest as written", () => {
    expect(readingOf("[MUD001 delivery menu](m.md)\n\nThe point.\n\nMore.").parts.map((p) => p.words)).toEqual(["The point.", "[MUD001 delivery menu](m.md)", "More."]);
  });

  it("keeps a brief under a heading in place, so the heading is never left empty", () => {
    const report = "## Issue\n\nSaving drops the last note.\n\n## Proposed fix\n\nRestore it.";
    expect(readingOf(report).parts).toEqual([{ label: null, words: report }]);
  });
});

// UD-15 and UD-12 as this kitchen's Board holds them: what Play Pen showed the chef when he opened them.
const UD15_WORDS = "\nProblem: every run so far used test keys and a disposable clone, so nothing shows Chiperus works with the real Keychain, a real binding and this repository's own board.\n\nOutcome: the chef signs the binding, the cutover and Chiperus's actor grant on the real install, and one card the chef chooses reaches Done on this repository with no person moving it.\n\nScope: one card. Every manual step is recorded by kind: the chef's signatures are expected, and a person moving the card fails the milestone. Needs UD-14 (Milestone MVP: one card to Done in a clone).\n\n## Slices\n\n- Bind this repository, run the chosen card to Done, and record every manual step\n\nProposed priority: P0. The chef sets it.\n";
const UD12_WORDS = "\nProposed priority: P0.\n\nProblem: Chiperus can start, read the kitchen and record its decisions, but level 1 gives it no way to run a cook.\n\nOutcome: Chiperus opens a native Chipolata cook on a Ready card through jstack's launcher.\n\n## Slices\n\n- Build level 2 on slice/level-2, scenario first\n";
const check = (id: string, text: string) => ({ id, text, how: "command" as const, command: "bun test", claim: null, verified: null });
const ud15: Card = {
  ...base, id: "UD-15", title: "Milestone: one real card to Done here", area: "unattended-delivery", status: "doing", owner: "spec-lead", agent: "cook-real-card",
  estimate: { range: "0.5-1", confidence: "2", why: "One card once the MVP passes", by: "spec-lead", at: "2026-12-08T12:00:00Z" },
  created: "2026-12-08T12:00:00Z", updated: "2026-12-08T12:00:00Z", body: UD15_WORDS,
  acceptance: [check("a1", "Chiperus starts on this repository with the real binding and Keychain"), check("a2", "main's check is green after the landing")],
};
const ud14: Card = { ...base, id: "UD-14", title: "Milestone MVP: one card to Done in a clone", status: "review" };
const properties = (card: Card, blockers = ["UD-14"]) => renderToStaticMarkup(<CardProperties c={card} chef="Ben" menu={{ id: "MUD001", title: "From approved spec to landed software" }}
  blockers={blockers} cards={new Map([["UD-14", ud14]])} act={async () => ({ ok: true })} readOnly={false} />);
const fields = (html: string) => Object.fromEntries([...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(([, term, value]) =>
  [term, value!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()]));
/** The context fields in view, and those under Show more, which the page draws hidden until it is pressed. */
const shown = (html: string) => {
  const [first, rest] = html.split(/<button[^>]*aria-expanded="false"[^>]*>Show more<\/button>/);
  return { first: fields(first!), more: /^<dl [^>]*hidden=""/.test(rest ?? "") ? fields(rest!) : null };
};
describe("an opened card, as an issue", () => {
  it("R-PPUI-16 the whole description shows with no <details> around it", () => {
    const html = renderToStaticMarkup(<CardDescription parts={readingOf(UD15_WORDS).parts} />);
    expect([!html.includes("<details"), ...["every run so far used test keys", "the chef signs the binding", "Every manual step is recorded by kind"].map((words) => html.includes(words))])
      .toEqual([true, true, true, true]);
  });

  it.each([["UD-15", UD15_WORDS], ["UD-12", UD12_WORDS]])("R-PPUI-16 the description never shows the proposed priority or its own list of slices: %s", (_, words) => {
    expect(readingOf(words).parts.map((p) => p.words).join("\n")).not.toMatch(/Proposed priority|Slices|Bind this repository|Build level 2/);
  });

  it("R-PPUI-16 labelled paragraphs become parts, Problem, Outcome and Scope first", () => {
    expect(readingOf("The point.\n\nNote: n.\n\n**Scope:** s.\n\nOutcome: o.\n\n- an outcome\n\nProblem: p.").parts).toEqual([
      { label: null, words: "The point.", lead: true }, { label: "Problem", words: "p." }, { label: "Outcome", words: "o.\n\n- an outcome" },
      { label: "Scope", words: "s." }, { label: "Note", words: "n." },
    ]);
  });

  it("R-PPUI-16 the context fields that matter show without a click, the rest under Show more", () => {
    expect(shown(properties(ud15))).toEqual({
      first: { State: "Doing", Priority: "Urgent", "Who has it": "cook-real-card", "Blocked by": "UD-14 Review Milestone MVP: one card to Done in a clone", "Done when": "0 of 2 checks passed" },
      more: {
        Menu: "MUD001 From approved spec to landed software", Size: "0.5–1% of the week Change", Owner: "spec-lead", Area: "unattended-delivery",
        Created: expect.stringMatching(/^\d+ Dec 2026 · /), Updated: expect.stringMatching(/^\d+ Dec 2026 · /),
      },
    });
  });

  it("R-PPUI-16 the context fields name who has the card, and hide a field with no value", () => {
    expect([properties(ud15), properties({ ...ud15, agent: null, acceptance: [] }, [])].map((html) => Object.keys(shown(html).first)))
      .toEqual([["State", "Priority", "Who has it", "Blocked by", "Done when"], ["State", "Priority"]]);
  });

  it("R-PPUI-16 a check's title leaves its requirement to a chip", () => {
    expect(checkWords("A silent cook exit is resumed with no model call (R-CHEF-14, level 2 part)")).toEqual({ title: "A silent cook exit is resumed with no model call", requirement: "R-CHEF-14, level 2 part" });
  });
});

describe("board dependencies", () => {
  const page = (menus: WorkMenu[], cards = section.cards, done = true, plan = "") => renderToStaticMarkup(<BoardDependencies menus={menus}
    cards={indexWork(menus, cards).cardsById} plan={plan} done={done} face={(c) => <CardFace key={c.id} c={c} tab />} onOpen={() => {}} />);
  const menuOf = (id: string, cards: WorkMenu["cards"]): WorkMenu => ({ ...menu, id, cards });
  /** Each row's name and the card ids in each of its columns. */
  const rows = (html: string) => html.split('class="board-map-band"').slice(1).map(band => [
    band.match(/class="board-map-band-name"[^>]*>([^<]*)</)![1],
    ...band.split('class="board-map-cell"').slice(1).map(cell => [...cell.matchAll(/data-node="([^"]+)"/g)].map(m => m[1]).join(",")),
  ]);

  const chain = [
    menuOf("MP001", [{ id: "PS-6", title: "Save progress", slices: [] }]),
    menuOf("MP002", [{ id: "PS-5", title: "Review colours", slices: [], dependsOn: ["PS-6"] }]),
    menuOf("MP003", [{ id: "PS-20", title: "Publish the next theme", slices: [], dependsOn: ["PS-5"] }]),
  ];
  const archived = section.cards.map(c => c.id === "PS-6" ? { ...c, archived: "2026-12-01" } : c);

  it("R-PPUI-12 puts each menu in a row and each card one column right of the last card it depends on, as the prototype's map", () => {
    expect(rows(page(chain))).toEqual([["MP001", "PS-6", "", ""], ["MP002", "", "PS-5", ""], ["MP003", "", "", "PS-20"]]);
  });

  it("draws one arrow for each link", () => {
    expect(page(chain).match(/marker-end="url/g)).toHaveLength(2);
  });

  it("tells a screen reader what each card depends on and unlocks", () => {
    expect(page(chain)).toMatch(/data-node="PS-5"[^]*Depends on PS-6\. Unlocks PS-20/);
  });

  it("keeps an archived Done card that the plan links to", () => {
    expect(page(chain, archived)).toMatch(/data-node="PS-6"[^]*Archived/);
  });

  it("draws a card a menu plans but no file holds yet as Planned", () => {
    expect(page(chain)).toMatch(/data-node="PS-20"[^]*Planned/);
  });

  it("shows a card once, however many links reach it", () => {
    expect(page(chain).match(/href="#board\/PS-5"/g)).toHaveLength(1);
  });

  describe("a cycle and a missing prerequisite", () => {
    const html = page([menuOf("MP002", [
      { id: "PS-1", title: "First", slices: [], dependsOn: ["PS-5", "PS-99"] },
      { id: "PS-5", title: "Second", slices: [], dependsOn: ["PS-1"] },
      { id: "PS-6", title: "Downstream", slices: [], dependsOn: ["PS-5"] },
    ])]);

    it("marks the cycle and every card after it", () => {
      expect(html.match(/Dependency cycle<\/p>/g)).toHaveLength(3);
    });

    it("files a prerequisite with no card under Not found", () => {
      expect(rows(html)).toEqual([["MP002", "", "PS-1,PS-5", "PS-6"], ["Not found", "PS-99", "", ""]]);
    });

    it("does not link a card that does not exist", () => {
      expect(html).not.toContain('href="#board/PS-99"');
    });
  });

  it("files a real card that no menu lists under On no menu, not Not found", () => {
    expect(rows(page([menuOf("MP002", [{ id: "PS-6", title: "Downstream", slices: [], dependsOn: ["PS-1"] }])]))).toEqual([["MP002", "", "PS-6"], ["On no menu", "PS-1", ""]]);
  });

  it("shows a menu's cards in its row when nothing links them", () => {
    expect(rows(page([menu]))).toEqual([["MP001", "PS-5,PS-1"]]);
  });

  it("says when no menu lists a card", () => {
    expect(page([])).toContain("No menu lists a card yet.");
  });

  it("R-PPUI-12 focuses Plan on one menu and every card linked to it, before and after", () => {
    const html = page([...chain, menuOf("MP004", [{ id: "PS-1", title: "Unrelated", slices: [] }])], section.cards, true, "MP002");
    expect(rows(html)).toEqual([["MP001", "PS-6", "", ""], ["MP002", "", "PS-5", ""], ["MP003", "", "", "PS-20"]]);
  });

  describe("with Done off", () => {
    const menus = [
      menuOf("MP001", [{ id: "PS-6", title: "Save progress", slices: [] }]),
      menuOf("MP002", [{ id: "PS-5", title: "Review colours", slices: [], dependsOn: ["PS-6"] }, { id: "PS-20", title: "Publish", slices: [], dependsOn: ["PS-5"] }]),
    ];
    const off = page(menus, section.cards, false);

    it("R-PPUI-12 hides finished cards when Done is off, as the prototype's map does", () => {
      expect(rows(off)).toEqual([["MP002", "", "PS-5", "PS-20"]]);
    });

    it("drops the arrows that led to a hidden card", () => {
      expect(off.match(/marker-end="url/g)).toHaveLength(1);
    });

    it("says every card is done when Done hides them all", () => {
      expect(page([menus[0]!], section.cards, false)).toContain("Every card here is done.");
    });
  });
});
