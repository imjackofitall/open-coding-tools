// What can mislead the chef: a card in the wrong lane, a card waiting on them missed or one that isn't, an agent's
// work said wrongly, a typed id that goes nowhere, or the board not opening as the board. The sample kitchen's
// cards are read with the real command, so the argv and the parser agree with what the page shows.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, test } from "vitest";
import { type Card, waiting } from "../../core/cards";
import own, { modules as ownModules } from "../../dash.config";
import sampleConfig, { modules as sampleModules } from "../../fixtures/kitchen/dash.config";
import { agentLine, asksOf, cardIdOf, DEFAULT_PREFS, forYou, latest, liveOf, plainLog, priorityOf, proposer, readPrefs, sortCards, todoOf, typedId, waitingOnYou } from "./face";
import { type Change, newSince, pressOf, readHistory, refusal, said, stateOf, words } from "./history";
import { livePlans } from "../../core/cards/plans.testkit";
import { board } from "./index";

const root = path.join(import.meta.dirname, "../../fixtures/kitchen");
const { module, commands } = board({ dir: ".plans", chef: "Ben" });
const [cmd, ...args] = commands.cards!.argv;
const stdout = execFileSync(cmd!, args, { cwd: root, encoding: "utf8" });
const noRun = { ok: false, why: "missing", file: module.sources.verification.path } as const;
const noFactory = { ok: false, why: "missing", file: module.sources.factory.path } as const;
// Outside Git: no binding, so the board reads its in-repo cards.
const unbound = { done: true, code: 128, stdout: "", stderr: "", at: 1 } as const;
const s = module.derive({ cards: { done: true, code: 0, stdout, stderr: "", at: 1 }, binding: unbound, menus: { done: false }, history: { done: false }, now: 1, verification: noRun, factory: noFactory });

const card = (c: Partial<Card>): Card => ({
  id: "PS-9", title: "t", area: "studio", status: "doing", owner: "Ben", agent: "claude", estimate: null, priority: null, created: "", updated: "", archived: null,
  acceptance: [], suggestions: [], log: [], body: "", file: "", ...c,
});
const claimed = (id: string, result: "pass" | "fail" = "pass") => ({ id, text: "t", how: "look" as const, command: null, claim: { result, evidence: "e", by: "claude", at: "", note: null }, verified: null });
const open = (id: string) => ({ id, by: "claude", at: "", text: "maybe", state: "open" as const });

test("BOARD-10 a card a write returned is drawn until the stream's copy is as new", () => {
  const idea = card({ id: "PS-7", status: "idea", updated: "2026-12-01T04:00:00Z" });
  const approved = card({ id: "PS-7", status: "ready", updated: "2026-12-01T04:00:05Z" });
  const made = card({ id: "PS-8", status: "idea", updated: "2026-12-01T04:00:06Z" });
  const fresh = new Map([approved, made].map((c) => [c.id, c]));
  // The stream still holds the idea and has not seen the new card: the write's copies are drawn.
  expect(latest([idea], fresh).map((c) => [c.id, c.status])).toEqual([["PS-7", "ready"], ["PS-8", "idea"]]);
  // The stream has caught up, then moved on: its copy is drawn.
  const moved = card({ id: "PS-7", status: "doing", updated: "2026-12-01T04:00:09Z" });
  expect(latest([moved, { ...made }], fresh).map((c) => [c.id, c.status])).toEqual([["PS-7", "doing"], ["PS-8", "idea"]]);
  const streamedCopy = { ...approved };
  expect(latest([streamedCopy], fresh)[0]).toBe(streamedCopy);
});

const row = (sha: string, at: string, subject: string, body: string) => `${sha}\x1f${at}\x1f${subject}\x1f${body}\x1e\n`;
const ran = (...rows: string[]) => ({ done: true, code: 0, stdout: rows.join(""), stderr: "", at: 1 }) as never;
const BY = "Card-Write: 1 2 3 x\nCard-Chef: 1 2 3 x\nCard-By: executive-chef\n";

test("BOARD-11 History lists the executive chef's changes newest first, an undone one marked", () => {
  const history = readHistory(
    ran(
      row("c".repeat(40), "2026-12-01T05:00:00+10:00", "card: PS-3 undid aaaaaaa (PS-4 archived)", "Card-Write: 1 2 3 x\nCard-Owner: 1 2 3 x\n"),
      row("b".repeat(40), "2026-12-01T04:00:00+10:00", "card: PS-3 merged PS-5 into it; PS-5 archived; merged into PS-3", BY),
      row("a".repeat(40), "2026-12-01T03:00:00+10:00", "card: PS-4 archived", BY),
    ),
  );
  expect(history.map((c) => [c.sha[0], c.by, c.what, c.live, c.live ? pressOf(c) : stateOf(c)])).toEqual([
    ["c", null, "PS-3 undid aaaaaaa (PS-4 archived)", true, "Put back"],
    ["b", "executive-chef", "PS-3 merged PS-5 into it; PS-5 archived; merged into PS-3", true, "Undo"],
    ["a", "executive-chef", "PS-4 archived", false, "Undone"],
  ]);
  // Not a git repo, or still reading: nothing to list, never a made-up change.
  expect(readHistory({ done: true, code: 128, stdout: "", stderr: "fatal: not a git repository", at: 1 } as never)).toEqual([]);
});

test("BOARD-11 a change an undo put back is in force again, and each undo reads as one short row", () => {
  const cards = [card({ id: "PS-3", title: "Board and cooks" }), card({ id: "PS-8", title: "Show the cooks" })];
  const split = "PS-3 edited the words; split into PS-8; PS-8 created";
  const undid = `PS-3 undid 4444444 (${split}); PS-8 undid 4444444 (${split})`;
  // As the reviewer made them before undo named the change itself: an undo of an undo, nested.
  const nested = `card: PS-3 undid 5555555 (${undid}); PS-8 undid 5555555 (${undid})`;
  const rows = [row("6".repeat(40), "2026-12-01T05:00:00+10:00", nested, BY), row("5".repeat(40), "2026-12-01T04:00:00+10:00", `card: ${undid}`, BY), row("4".repeat(40), "2026-12-01T03:00:00+10:00", `card: ${split}`, BY)];
  const shown = (h: Change[]) => h.map((c) => [said(c, cards), c.live ? pressOf(c) : stateOf(c)]);
  const told = "“Board and cooks”: edited the words, split into “Show the cooks”";
  expect(shown(readHistory(ran(...rows)))).toEqual([
    [`Put back: ${told}`, "Undo again"],
    [`Undid: ${told}`, "Put back since"],
    [told, "Undo"],
  ]);
  // The chef's own undo of the put back, as undo writes it now: naming the split itself, never the undo.
  const again = row("7".repeat(40), "2026-12-01T06:00:00+10:00", `card: PS-3, PS-8 undid 4444444 (${split})`, "Card-Write: 1 2 3 x\nCard-Owner: 1 2 3 x\n");
  expect(shown(readHistory(ran(again, ...rows)))).toEqual([
    [`Undid: ${told}`, "Put back"],
    [`Put back: ${told}`, "Undone"],
    [`Undid: ${told}`, "Put back since"],
    [told, "Undone"],
  ]);
  const back = row("8".repeat(40), "2026-12-01T07:00:00+10:00", `card: PS-3, PS-8 put back 4444444 (${split})`, BY);
  expect(shown(readHistory(ran(back, again, ...rows)))).toEqual([
    [`Put back: ${told}`, "Undo again"],
    [`Undid: ${told}`, "Put back since"],
    [`Put back: ${told}`, "Undone"],
    [`Undid: ${told}`, "Put back since"],
    [told, "Undo"],
  ]);
});

test("BOARD-11 the chef's own undo is listed as his, with Put back, and is not counted as new", () => {
  const cards = [card({ id: "PS-4", title: "Sign in with a passkey" })];
  const OWNER = "Card-Write: 1 2 3 x\nCard-Owner: 1 2 3 x\n";
  const history = readHistory(
    ran(
      // An undo neither the chef nor the executive chef signed is no row of his.
      row("e".repeat(40), "2026-12-01T06:00:00+10:00", "card: PS-4 undid ddddddd (PS-4 set the priority to P1)", "Card-Write: 1 2 3 x\n"),
      row("b".repeat(40), "2026-12-01T05:00:00+10:00", "card: PS-4 undid aaaaaaa (PS-4 set the size to 0.3–0.7% of the week)", OWNER),
      row("a".repeat(40), "2026-12-01T04:00:00+10:00", "card: PS-4 set the size to 0.3–0.7% of the week", BY),
    ),
  );
  expect(history.map((c) => [c.by, said(c, cards), c.live ? pressOf(c) : stateOf(c)])).toEqual([
    [null, "Undid: “Sign in with a passkey”: set the size to 0.3–0.7% of the week", "Put back"],
    ["executive-chef", "“Sign in with a passkey”: set the size to 0.3–0.7% of the week", "Undone"],
  ]);
  // Opened before both: only the executive chef's change is new to him.
  expect(newSince(history, Date.parse("2026-12-01T03:00:00+10:00"))).toBe(1);
});

test("BOARD-11 a row says what changed once: a title's words, a check's metric, a split or merge", () => {
  // PS-5's look check was a1 until a2 was added; its log says so, and a row naming a1 still finds it.
  const passkeys = card({
    id: "PS-5",
    title: "Passkeys",
    acceptance: [{ ...claimed("a2"), text: "A passkey signs in" }, { ...claimed("a3"), text: "Errors are logged" }],
    log: [{ at: "", by: "exec-chef", text: "added a2; renumbered a1 as a3" }],
  });
  const cards = [card({ id: "PS-7", title: "Robots", acceptance: [{ ...claimed("a1"), text: "Count the robots" }] }), card({ id: "PS-2", title: "Lanes" }), passkeys];
  expect(
    [
      "PS-7 edited the title from “Old robots; v1” to “Robots”",
      "PS-7 changed how a1 is checked from a look to `npm test -- a1 PS-2; echo`",
      "PS-2 edited the words; split into PS-7; PS-7 created",
      "PS-2 merged PS-7 into it; PS-7 archived; merged into PS-2",
      "PS-5 added a1",
      "PS-5 added a2; renumbered a1 as a3",
    ].map((w) => words(w, cards)),
  ).toEqual([
    "“Robots”: edited the title from “Old robots; v1” to “Robots”",
    "“Robots”: changed how “Count the robots” is checked from a look to `npm test -- a1 PS-2; echo`",
    "“Lanes”: edited the words, split into “Robots”",
    "“Lanes”: merged “Robots” into it; “Robots”: archived",
    "“Passkeys”: added “Errors are logged”",
    "“Passkeys”: added “A passkey signs in”",
  ]);
});

test("BOARD-11 a refused Undo names the change to undo first as its row reads", () => {
  const cards = [card({ id: "PS-1", title: "Sign in with a passkey" })];
  const history = readHistory(ran(row("d".repeat(40), "2026-12-01T05:00:00+10:00", "card: PS-1 set the priority to P0", BY), row("b".repeat(40), "2026-12-01T04:00:00+10:00", "card: PS-1 set the priority to P1", BY)));
  const why = "PS-1's priority changed again after bbbbbbb, in ddddddd (PS-1 set the priority to P0); undo ddddddd first";
  expect(refusal(why, { first: "ddddddd", what: "PS-1 set the priority to P0" }, history, cards)).toBe("it was changed again later. Undo this first: “Sign in with a passkey”: set the priority to P0");
  // A later change History does not list, such as the chef's own: named in words, with nothing to undo here.
  expect(refusal(why, { first: "fffffff", what: "PS-1 set the priority to P2" }, history, cards)).toBe(
    "it was changed again later, by a change History does not list: “Sign in with a passkey”: set the priority to P2",
  );
  expect(refusal("PS-1 is archived; bring it back from the archive first", undefined, history, cards)).toBe("PS-1 is archived; bring it back from the archive first");
});

test("BOARD-11 History says each change in words, with the card's title and the suggestion's text", () => {
  const s = (id: string, text: string) => ({ ...open(id), kind: "check" as const, how: "look" as const, command: null, text });
  const cards = [
    card({ id: "PS-7", title: "Robots", suggestions: [s("s1", "Name the robots"), s("s2", "Count the robots"), s("s3", "Paint the robots")], acceptance: [{ ...claimed("a1"), text: "Count the robots" }] }),
    card({ id: "PS-2", title: "Lanes" }),
  ];
  expect(
    ["PS-7 rejected s3", "PS-7 accepted s2 as a1", "PS-7 removed a1", "PS-2 approved, accepting s1 as a1, s2 as a2; moved to ready", "PS-2 set the priority to P1", "PS-9 archived"].map((w) => words(w, cards)),
  ).toEqual([
    "“Robots”: rejected “Paint the robots”",
    "“Robots”: accepted “Count the robots” as a check",
    "“Robots”: removed “Count the robots”",
    "“Lanes”: approved, accepting 2 checks, moved to Ready",
    "“Lanes”: set the priority to P1",
    "PS-9: archived",
  ]);
});

describe("board derive", () => {
  it("puts each sample card in its lane, newest change first", () => {
    if (!s.ok) throw new Error(s.why);
    expect(s.problems).toEqual([]);
    expect(s.cards.map((c) => [c.id, c.status])).toEqual([
      ["PS-7", "idea"],
      ["PS-5", "review"],
      ["PS-4", "doing"],
      ["PS-3", "ready"],
      ["PS-2", "idea"],
      ["LN-1", "idea"],
      ["PS-8", "doing"],
      ["PS-1", "idea"],
      ["PS-6", "done"],
    ]);
    expect(s.line).toBeNull();
  });

  it("says a missing folder, never an empty board", () => {
    const gone = module.derive({ cards: { done: true, code: 1, stdout: "", stderr: "find: .plans: No such file or directory\n", at: 1 }, binding: unbound, menus: { done: false }, history: { done: false }, now: 1, verification: noRun, factory: noFactory });
    expect(gone).toMatchObject({ ok: false, pending: false, why: "find: .plans: No such file or directory" });
    expect(module.badge?.(gone)).toBe("missing");
  });

  it("R-PLANS-25 draws no retired in-repo card in a bound kitchen: its cards come from the plans tip with the owner key", () => {
    const { code } = livePlans(`${path.join(import.meta.dirname, "../../../../.scratch/test/board-bound")}/`, ["PS-3"], ["PS-5"]);
    const ran = (stdout: string) => ({ done: true, code: 0, stdout, stderr: "", at: 1 }) as const;
    const retired = execFileSync(cmd!, args, { cwd: code, encoding: "utf8" });
    const [git, ...gitArgs] = commands["plans-binding"]!.argv;
    const common = execFileSync(git!, gitArgs, { cwd: code, encoding: "utf8" });
    const derive = () => module.derive({ cards: ran(retired), binding: ran(common), menus: { done: false }, history: { done: false }, now: 1, verification: noRun, factory: noFactory });
    expect(derive()).toMatchObject({ ok: true, bound: true, cards: [] });
    // Until the binding is read, the board is reading, never the in-repo cards.
    expect(module.derive({ cards: ran(retired), binding: { done: false }, menus: { done: false }, history: { done: false }, now: 1, verification: noRun, factory: noFactory })).toMatchObject({ ok: false, pending: true });
    fs.rmSync(path.join(code, ".git/jstack/binding.json"));
    const unbound = derive();
    expect(unbound.ok && unbound.cards.map((c) => c.id)).toEqual(["PS-5"]);
  });
});

test("BOARD-1 the strip holds only cards with a pending decision", () => {
  const cards = [
    card({ id: "A-1", status: "ready", agent: null, acceptance: [claimed("a1")].map((i) => ({ ...i, claim: null })) }),
    card({ id: "A-2", status: "idea", agent: null, acceptance: [{ ...claimed("a1"), claim: null }] }),
    card({ id: "A-3", status: "doing", suggestions: [open("s1"), open("s2")] }),
    card({ id: "A-4", status: "review", acceptance: [claimed("a1"), claimed("a2")] }),
    card({ id: "A-5", status: "done", agent: null }),
    card({ id: "A-6", status: "idea", agent: null }),
    // An agent proposed it; once the chef gives it a priority it is theirs, and no longer waits.
    card({ id: "A-7", status: "idea", agent: "executive chef" }),
    card({ id: "A-8", status: "idea", agent: "executive chef", priority: "P1" }),
    // Its agent's suggested checks wait to be accepted; the proposal itself asks nothing more on top.
    card({ id: "A-9", status: "idea", agent: "executive chef", suggestions: [{ ...open("s1"), kind: "check" }, { ...open("s2"), kind: "check" }, { ...open("s3"), kind: "check", state: "replaced" }] }),
    // Archived: put away, so it asks nothing, even back for review.
    card({ id: "A-10", status: "review", acceptance: [claimed("a1")], archived: "2026-11-30T12:00:00Z" }),
    card({ id: "A-11", status: "review", agent: "executive-chef", acceptance: [{ ...claimed("a1"), verified: { result: "pass", by: "Ben", at: "", note: null } }] }),
  ];
  expect(waitingOnYou(cards).map((c) => [c.id, asksOf(c).map((a) => a.what), forYou(c)])).toEqual([
    ["A-11", ["mark Done"], 1],
    ["A-4", ["2 checks to sign off"], 2],
    ["A-9", ["2 checks to accept"], 2],
    ["A-3", ["2 suggestions to answer"], 2],
    ["A-2", ["approve the idea"], 1],
    ["A-7", ["proposed by executive chef, to refine or approve"], 1],
  ]);
  expect(todoOf(cards)).toBe(
    "Mark 1 card Done, sign off 2 checks, accept or reject 2 suggested checks, answer 2 suggestions, approve 1 idea and refine or approve 1 proposed card",
  );
  expect(todoOf([cards[0]!])).toBeNull();

  // The sample: PS-5 is back for review with a check to sign off, the executive chef proposed PS-7 with five checks
  // to accept, and PS-2 has a suggestion and a check, to approve. PS-4's claimed check is a command check: its
  // command verifies it, so it waits on nobody here (VERIFY-3).
  if (!s.ok) throw new Error(s.why);
  expect(waitingOnYou(s.cards).map((c) => [c.id, forYou(c)])).toEqual([
    ["PS-5", 1],
    ["PS-7", 5],
    ["PS-2", 2],
  ]);
  expect(module.badge?.(s)).toBe(3);
  // The Overview's tile says the count and what it is, never "waiting on you" over another number.
  expect(module.tile?.(s)).toEqual({
    label: "Sign off 1 check, accept or reject 5 suggested checks, answer 1 suggestion and approve 1 idea",
    value: 3,
    tone: "warn",
    metric: { value: 3, unit: "cards need the executive chef" },
  });
  expect(module.tile?.({ ...s, cards: [] })).toMatchObject({ label: "Nothing needs the executive chef", value: 0, tone: "ok", metric: { value: 0 } });
  expect(module.text(s)[0]).toEqual(["needs executive chef", "PS-5", "Preset names keep their accents", "1 check to sign off"]);
});

test("VERIFY-3 only a claimed look check waits on the chef, never a claimed command check", () => {
  const command = { ...claimed("a1"), how: "command" as const, command: "npm test" };
  const look = claimed("a2");
  expect(waiting(card({ acceptance: [command, look] })).map((i) => i.id)).toEqual(["a2"]);
});

test("VERIFY-5 the human only closes the executive chef's own fully verified cards", () => {
  const command = { ...claimed("a1"), how: "command" as const, command: "npm test" };
  const signed = { ...command, verified: { result: "pass" as const, by: "taster", at: "", note: null } };
  const cards = [
    card({ id: "C-1", status: "review", acceptance: [command, claimed("a2")] }),
    card({ id: "C-2", status: "review", acceptance: [signed] }),
    card({ id: "C-3", status: "review", acceptance: [signed, { ...claimed("a2"), claim: null }] }),
    card({ id: "C-4", status: "review", acceptance: [signed, claimed("a2")] }),
    card({ id: "C-5", status: "review", agent: "executive-chef", acceptance: [signed] }),
    card({ id: "C-6", status: "review", agent: "executive-chef", acceptance: [command] }),
    card({ id: "C-7", status: "review", acceptance: [{ ...signed, claim: { ...claimed("a1").claim, by: "executive-chef" } }] }),
  ];
  const run = { slice: "C4", commit: "b".repeat(40), card: "C-4", checks: { a1: { command: "npm test", state: "running" as const } } };
  const runs = { "C-4": run };
  expect(waitingOnYou(cards, runs).map(c => [c.id, asksOf(c, runs).map(a => a.what)])).toEqual([
    ["C-5", ["mark Done"]],
    ["C-7", ["mark Done"]],
    ["C-3", ["1 check to sign off"]],
  ]);
  expect(todoOf(cards, runs)).toBe("Mark 2 cards Done and sign off 1 check");
});

test("a matching automatic failure takes precedence over a signed pass, but a failure for a changed command does not", () => {
  const command = { ...claimed("a1"), how: "command" as const, command: "npm test", verified: { result: "pass" as const, by: "taster", at: "", note: null } };
  const review = card({ id: "C-1", status: "review", agent: "executive-chef", acceptance: [command] });
  const run = { slice: "C1", commit: "b".repeat(40), card: review.id, checks: { a1: { command: command.command, state: "failed" as const } } };
  expect(asksOf(review, { [review.id]: run })).toEqual([]);
  expect(asksOf(review, { [review.id]: { ...run, checks: { a1: { ...run.checks.a1, command: "npm test -- old" } } } })).toMatchObject([{ what: "mark Done" }]);
});

test("BOARD-5 Kanban starts with Done visible and respects an explicit saved preference", () => {
  expect(own.modules.slice(0, 2)).toEqual(["overview", "board"]);
  expect(ownModules.some((module) => module.id === "board")).toBe(true);
  expect(sampleModules.some((module) => module.id === "board") && sampleConfig.modules.includes("board")).toBe(true);
  expect(DEFAULT_PREFS).toEqual({ view: "board", sort: "priority", area: "", needs: false, compact: true, done: true, archived: false });
  expect(readPrefs(null)).toEqual(DEFAULT_PREFS);
  expect(readPrefs("not json")).toEqual(DEFAULT_PREFS);
  const all = { view: "list", sort: "title", area: "studio", needs: true, compact: false, done: false, archived: true };
  expect(readPrefs(JSON.stringify(all))).toEqual(all);
  // A saved value the board doesn't know falls back, never to the list.
  expect(readPrefs(JSON.stringify({ view: "table", sort: "urgency" }))).toEqual(DEFAULT_PREFS);
  // P0 first; a priority proposed in the card's words counts until the chef sets one; none comes last.
  const proposed = card({ id: "B-2", body: "Why it matters.\n\nProposed priority: P1. The chef sets it." });
  const byPriority = [card({ id: "B-1" }), proposed, card({ id: "B-3", priority: "P2" }), card({ id: "B-4", priority: "P0" })];
  expect(sortCards(byPriority, DEFAULT_PREFS.sort).map((c) => c.id)).toEqual(["B-4", "B-2", "B-3", "B-1"]);
  expect([priorityOf(proposed), priorityOf({ ...proposed, priority: "P3" }), priorityOf(card({}))]).toEqual([{ p: "P1", proposed: true }, { p: "P3", proposed: false }, null]);
  // Waiting on you follows the same order: of ten proposals, P0 first, then by id in number order (KT-2 before KT-10).
  const proposals = ["KT-10", "KT-2", "KT-1"].map((id, n) => card({ id, status: "idea", agent: "executive chef", body: `Proposed priority: P${n ? 0 : 1}.` }));
  expect(waitingOnYou(proposals).map((c) => c.id)).toEqual(["KT-1", "KT-2", "KT-10"]);
});

test("BOARD-6 the tile shows current work or an exception, not a replay of card history", () => {
  const c = card({ id: "PS-4", status: "doing", body: "typed by a human, never shown live", log: [{ at: "2026-11-30T10:00:00Z", by: "claude", text: "claimed a1: pass" }], acceptance: [claimed("a1")] });
  const cook = { name: "PS-4", title: null, state: "working" as const, since: 1, doing: "Write the parser", done: 1, total: 3 };
  const plate = { slice: "PS-4", title: null, verdict: "ISSUES" as const, commit: "c539697", at: null, from: "work/lanes/PS-4/verdict.md" };
  expect(liveOf(c, [cook], [plate])).toBe("Independent check found issues");
  expect(liveOf(c, [cook], [])).toBe("Write the parser");
  expect(liveOf(c, [{ ...cook, state: "ended" }], [])).toBeNull();
  expect(liveOf({ ...c, agent: "PS-4-S1" }, [], [{ ...plate, slice: "PS-4-S1", verdict: "BLOCKED" }]))
    .toBe("Independent check blocked");
  const lines = ["suggested s1", "verified a2: fail", "added a3", "accepted s1", "moved to review", "suggested check s3", "suggested checks s1, s2", "accepted s2 as a1", "accepted s3 as a2, edited", "suggested checks s6, s7, s8, s9, s10; replaced s1, s3"];
  expect(lines.map(plainLog)).toEqual([
    "suggested a change",
    "failed a check",
    "added a check",
    "accepted a suggestion",
    "moved to review",
    "suggested a check",
    "suggested 2 checks",
    "accepted a check",
    "accepted a check, reworded",
    "suggested 5 checks, in place of 2 still open",
  ]);
  expect(agentLine(card({}))).toBe("claude is on it.");
  // An idea an agent proposed says so until it is the chef's: approved, or its words edited or accepted by him.
  const proposed = card({ status: "idea", agent: "executive chef" });
  expect([agentLine(proposed), proposer(proposed)]).toEqual(["Proposed by executive chef. Nobody is on it yet.", "executive chef"]);
  expect(proposer({ ...proposed, log: [{ at: "", by: "Ben", text: "edited the words" }] })).toBeNull();
  expect(proposer({ ...proposed, log: [{ at: "", by: "Ben", text: "accepted s3 as the words" }] })).toBeNull();
  expect(proposer({ ...proposed, status: "ready", agent: null })).toBeNull();
  expect(agentLine(card({ agent: null }))).toBe("No agent has it yet.");
  expect(agentLine(card({ status: "review", acceptance: [claimed("a1"), claimed("a2", "fail")] }))).toBe("claude handed it back. 1 reported failing.");
  expect(agentLine(card({ status: "ready", agent: null }))).toBe("Ready for an agent to take.");
});

test("BOARD-7 a typed id finds its card, waits while a longer id could follow, and leaves other keys alone", () => {
  const ids = ["PS-1", "PS-12", "LN-1"];
  expect(typedId("p", ids)).toEqual({ id: null, more: true, begins: true });
  expect(typedId("ps1", ids)).toEqual({ id: "PS-1", more: true, begins: true });
  expect(typedId("PS-12", ids)).toEqual({ id: "PS-12", more: false, begins: true });
  expect(typedId("ln1", ids)).toEqual({ id: "LN-1", more: false, begins: true });
  // A digit alone or a word that starts no id is the display's (a digit opens a module).
  expect(typedId("3", ids).begins).toBe(false);
  expect(typedId("x", ids).begins).toBe(false);
  expect([cardIdOf(" ps-12 ", ids), cardIdOf("PS12", ids), cardIdOf("PS-2", ids), cardIdOf("", ids)]).toEqual(["PS-12", "PS-12", null, null]);
});
