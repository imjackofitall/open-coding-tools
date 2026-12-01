// What can mislead the chef: a card in the wrong lane, a card waiting on them missed or one that isn't, an agent's
// work said wrongly, a typed id that goes nowhere, or the board not opening as the board. The sample kitchen's
// cards are read with the real command, so the argv and the parser agree with what the page shows.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it, test } from "vitest";
import type { Card } from "../../core/cards";
import own, { modules as ownModules } from "../../dash.config";
import sampleConfig, { modules as sampleModules } from "../../fixtures/kitchen/dash.config";
import { agentLine, asksOf, cardIdOf, DEFAULT_PREFS, forYou, liveOf, readPrefs, typedId, waitingOnYou } from "./face";
import { board } from "./index";

const root = path.join(import.meta.dirname, "../../fixtures/kitchen");
const { module, commands } = board({ dir: ".plans", chef: "Ben" });
const [cmd, ...args] = commands.cards!.argv;
const stdout = execFileSync(cmd!, args, { cwd: root, encoding: "utf8" });
const s = module.derive({ cards: { done: true, code: 0, stdout, stderr: "", at: 1 }, now: 1 } as never);

const card = (c: Partial<Card>): Card => ({
  id: "PS-9", title: "t", area: "studio", status: "doing", owner: "Ben", agent: "claude", size: null, priority: null, created: "", updated: "",
  acceptance: [], suggestions: [], log: [], body: "", file: "", ...c,
});
const claimed = (id: string, result: "pass" | "fail" = "pass") => ({ id, text: "t", how: "look" as const, command: null, claim: { result, evidence: "e", by: "claude", at: "", note: null }, verified: null });
const open = (id: string) => ({ id, by: "claude", at: "", text: "maybe", state: "open" as const });

describe("board derive", () => {
  it("puts each sample card in its lane, newest change first", () => {
    if (!s.ok) throw new Error(s.why);
    expect(s.problems).toEqual([]);
    expect(s.cards.map((c) => [c.id, c.status])).toEqual([
      ["PS-5", "review"],
      ["PS-4", "doing"],
      ["PS-3", "ready"],
      ["PS-2", "idea"],
      ["LN-1", "idea"],
      ["PS-1", "idea"],
      ["PS-6", "done"],
    ]);
    expect(s.line).toBeNull();
  });

  it("says a missing folder, never an empty board", () => {
    const gone = module.derive({ cards: { done: true, code: 1, stdout: "", stderr: "find: .plans: No such file or directory\n", at: 1 }, now: 1 } as never);
    expect(gone).toMatchObject({ ok: false, pending: false, why: "find: .plans: No such file or directory" });
    expect(module.badge?.(gone)).toBe("missing");
  });
});

test("BOARD-1 the strip holds cards to mark Ready or Done, checks to sign off and suggestions to answer, and nothing else", () => {
  const cards = [
    card({ id: "A-1", status: "ready", agent: null, acceptance: [claimed("a1")].map((i) => ({ ...i, claim: null })) }),
    card({ id: "A-2", status: "idea", agent: null, acceptance: [{ ...claimed("a1"), claim: null }] }),
    card({ id: "A-3", status: "doing", suggestions: [open("s1"), open("s2")] }),
    card({ id: "A-4", status: "review", acceptance: [claimed("a1"), claimed("a2")] }),
    card({ id: "A-5", status: "done", agent: null }),
    card({ id: "A-6", status: "idea", agent: null }),
  ];
  expect(waitingOnYou(cards).map((c) => [c.id, asksOf(c).map((a) => a.what), forYou(c)])).toEqual([
    ["A-4", ["mark Done", "2 checks to sign off"], 3],
    ["A-3", ["2 suggestions to answer"], 2],
    ["A-2", ["mark Ready"], 1],
  ]);

  // The sample: PS-5 is back for review with a check to sign off, PS-4 has a claimed check, PS-2 a suggestion.
  if (!s.ok) throw new Error(s.why);
  expect(waitingOnYou(s.cards).map((c) => [c.id, forYou(c)])).toEqual([
    ["PS-5", 2],
    ["PS-4", 1],
    ["PS-2", 2],
  ]);
  expect(module.badge?.(s)).toBe(3);
  expect(module.tile?.(s)).toMatchObject({ value: 3, tone: "warn", metric: { value: 1, unit: "ready" } });
  expect(module.text(s)[0]).toEqual(["waiting on you", "PS-5", "Preset names keep their accents", "mark Done; 1 check to sign off"]);
});

test("BOARD-5 the board opens as lanes with Compact on and Done and the list off, and keeps the chef's choices", () => {
  expect([own.modules[0], sampleConfig.modules[0], ownModules[0]?.id, sampleModules[0]?.id]).toEqual(["board", "board", "board", "board"]);
  expect(DEFAULT_PREFS).toEqual({ view: "board", sort: "changed", area: "", needs: false, compact: true, done: false });
  expect(readPrefs(null)).toEqual(DEFAULT_PREFS);
  expect(readPrefs("not json")).toEqual(DEFAULT_PREFS);
  expect(readPrefs(JSON.stringify({ view: "list", sort: "title", area: "studio", needs: true, compact: false, done: true }))).toEqual({ view: "list", sort: "title", area: "studio", needs: true, compact: false, done: true });
  // A saved value the board doesn't know falls back, never to the list.
  expect(readPrefs(JSON.stringify({ view: "table", sort: "priority" }))).toEqual(DEFAULT_PREFS);
});

test("BOARD-6 the live line says the card's cook, lane verdict and last logged step, from records only", () => {
  const c = card({ id: "PS-4", body: "typed by a human, never shown live", log: [{ at: "2026-11-30T10:00:00Z", by: "claude", text: "claimed a1 pass" }], acceptance: [claimed("a1")] });
  const cook = { name: "PS-4", state: "working" as const, since: 1, doing: "Write the parser", done: 1, total: 3 };
  const plate = { slice: "PS-4", verdict: "ISSUES" as const, commit: null, at: null, from: "work/lanes/PS-4/verdict.md" };
  expect(liveOf(c, [cook], [plate])).toEqual({ text: "PS-4 working: Write the parser (1 of 3) · lane issues at no commit named", last: c.log[0] });
  // No cook named for it: what its claims say.
  expect(liveOf(c, [{ ...cook, name: "line-1" }], [])).toEqual({ text: "claude is on it. 1 to check.", last: c.log[0] });
  expect(liveOf(card({ status: "idea", agent: null }), [], [])).toEqual({ text: null, last: null });

  expect(agentLine(card({}))).toBe("claude is on it.");
  expect(agentLine(card({ agent: null }))).toBe("No agent has it yet.");
  expect(agentLine(card({ status: "review", acceptance: [claimed("a1"), claimed("a2", "fail")] }))).toBe("claude says it's done. 2 to check, 1 failing.");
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
