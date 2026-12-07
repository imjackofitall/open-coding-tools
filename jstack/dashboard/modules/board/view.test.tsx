// The board as the chef first sees it: Waiting on you above five lanes, Done behind its toggle, the card waiting
// on them marked with what is for them, the live line from records, the kitchen line beside the lanes in plain
// words, a part it cannot read as Missing, and a card's words never taken as HTML.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Card } from "../../core/cards";
import type { Board } from "./index";
import { KitchenActivity } from "../overview/kitchen-activity";
import BoardView from "./view";
import { findWorkItems, indexWork, WorkItemHeader, WorkItemsPanel, WorkTree } from "./work-items-view";
import type { WorkMenu } from "./work-items";
import { BoardDependencies } from "./dependencies";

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

  it("shows the Overview decision link and all five Kanban lanes on first visit", () => {
    expect(html).toContain('href="#overview">Overview decisions <span class="count">1</span>');
    expect(html.indexOf("Overview decisions")).toBeLessThan(html.indexOf('id="board-idea"'));
    for (const [lane, name, n] of [["idea", "Ideas", 1], ["ready", "Ready", 0], ["doing", "Doing", 0], ["review", "Review", 1], ["done", "Done", 1]] as const) {
      expect(html).toContain(`id="board-${lane}">${name} <span class="count">${n}</span>`);
    }
    expect(laneOf(html, "done")).toContain("Saved");
    expect(html).not.toContain("board-card-list");
    expect(html).toMatch(/href="#board\/dependencies"[^>]*>.*?Dependency map<\/a>/s);
    expect(html).toMatch(/aria-label="Board layout"[^>]*>.*?aria-pressed="true">Kanban.*?aria-pressed="false">List<\/button><\/div>/s);
  });

  it.each(["anthropic/claude-opus-5-5", "openai-codex/gpt-6.2-sol"])("shows the cook role and keeps Chip and %s in its tooltip", (agentModel) => {
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [{ ...review, agent: "Chip", agentModel }] }} write={async () => ({ ok: true })} />);
    const lane = laneOf(page, "review");
    expect(lane).toContain('alt="Chipolata"');
    expect(lane).toContain(">Cook</span>");
    expect(lane).toContain(`data-tip="Chip · ${agentModel}"`);
  });

  it("keeps an archived card off the lanes and out of Waiting on you until the archive is shown", () => {
    const put: Card = { ...review, id: "PS-8", title: "Put away", archived: "2026-11-30T11:30:00Z" };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [put, base] }} write={async () => ({ ok: true })} />);
    expect(page).not.toContain('data-id="PS-8"');
    expect(page).toContain('href="#overview">Overview decisions <span class="count">0</span>');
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
    expect(page).toContain('href="#overview">Overview decisions <span class="count">0</span>');
    expect(page).not.toContain("Ready for you to mark Done");
  });

  it("says a card's suggested checks wait on the chef, never that it has no checks", () => {
    const check = (id: string) => ({ id, by: "executive chef", at: "2026-11-30T10:00:00Z", kind: "check" as const, text: "t", state: "open" as const });
    const proposed: Card = { ...base, id: "KT-1", agent: "executive chef", suggestions: [check("s1"), check("s2"), { ...check("s3"), state: "rejected" }] };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [proposed] }} write={async () => ({ ok: true })} />);
    const lane = laneOf(page, "idea")!;
    expect(page).toContain('href="#overview">Overview decisions <span class="count">1</span>');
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
  it("keeps unapproved menus in Ideas, asks for plan approval, and reserves Review for cards", () => {
    const idea: WorkMenu = { ...menu, id: "MP002", title: "Improve the flow", implementation: false, cards: [] };
    const locked: WorkMenu = { ...menu, id: "MP003", title: "Locked implementation", described: false, cards: [] };
    const page = renderToStaticMarkup(<BoardView section={{ ...section, cards: [review], menus: [menu, idea, locked] }} write={async () => ({ ok: true })} />);
    expect(laneOf(page, "idea")).toContain('href="#board/MP001"');
    expect(laneOf(page, "idea")).toContain('href="#board/MP002"');
    expect(laneOf(page, "idea")).toContain('href="#board/MP003"');
    expect(laneOf(page, "review")).not.toContain('data-id="MP001"');
    expect(laneOf(page, "review")).toContain('data-id="PS-5"');
    expect(page).toContain('href="#overview">Overview decisions <span class="count">2</span>');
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
    expect(page).toContain('href="#overview">Overview decisions <span class="count">0</span>');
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

  it("expands the List branch for a deep-linked slice", () => {
    const work = indexWork([menu], section.cards);
    const page = renderToStaticMarkup(<WorkTree items={work.items} current="PS-5-S1" searching={false} />);
    expect(page).toContain('href="#board/PS-5-S1" data-work-link="PS-5-S1" aria-current="true"');
    expect(page).toContain('href="#board/PS-5-S10"');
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

describe("board dependencies", () => {
  const page = (menus: WorkMenu[], cards = section.cards) => renderToStaticMarkup(<BoardDependencies menus={menus}
    cards={indexWork(menus, cards).cardsById} onOpen={() => {}} />);
  const menuOf = (id: string, cards: WorkMenu["cards"]): WorkMenu => ({ ...menu, id, cards });

  it("keeps archived work, the current card and the planned successor in one cross-plan chain", () => {
    const html = page([
      menuOf("MP001", [{ id: "PS-6", title: "Save progress", slices: [] }]),
      menuOf("MP002", [{ id: "PS-5", title: "Review colours", slices: [], dependsOn: ["PS-6"] }]),
      menuOf("MP003", [{ id: "PS-20", title: "Publish the next theme", slices: [], dependsOn: ["PS-5"] }]),
    ], section.cards.map(c => c.id === "PS-6" ? { ...c, archived: "2026-12-01" } : c));
    expect(html).toMatch(/Done · Archived.*href="#board\/PS-6".*href="#board\/MP001".*Unlocks PS-5/s);
    expect(html).toMatch(/href="#board\/PS-5".*href="#board\/MP002".*Depends on PS-6\. Unlocks PS-20/s);
    expect(html).toMatch(/Planned.*href="#board\/PS-20".*href="#board\/MP003".*Depends on PS-5/s);
    expect(html.match(/href="#board\/PS-5"/g)).toHaveLength(1);
    expect(html.match(/marker-end="url/g)).toHaveLength(2);
  });

  it("shows both a cyclic chain and a missing prerequisite without making the missing card a link", () => {
    const html = page([menuOf("MP002", [
      { id: "PS-1", title: "First", slices: [], dependsOn: ["PS-5", "PS-99"] },
      { id: "PS-5", title: "Second", slices: [], dependsOn: ["PS-1"] },
      { id: "PS-6", title: "Downstream", slices: [], dependsOn: ["PS-5"] },
    ])]);
    expect(html.match(/(?:Dependency cycle|Cycle · Missing link)<\/span>/g)).toHaveLength(3);
    expect(html).toMatch(/PS-99<\/code><span>Not found<\/span>.*Missing card/s);
    expect(html).not.toContain('href="#board/PS-99"');
  });

  it("says when menus declare no dependencies", () => {
    expect(page([menu])).toContain("No dependencies recorded yet.");
  });
});
