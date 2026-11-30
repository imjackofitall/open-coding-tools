// What can mislead the human: a card in the wrong lane, a card waiting on them not counted, an agent's
// work said wrongly. The sample kitchen's cards are read with the real command, so the argv and the
// parser agree with what the page shows.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Card } from "../../core/cards";
import { agentLine, board } from "./index";

const root = path.join(import.meta.dirname, "../../fixtures/kitchen");
const { module, commands } = board({ dir: ".plans", chef: "Ben" });
const [cmd, ...args] = commands.cards!.argv;
const stdout = execFileSync(cmd!, args, { cwd: root, encoding: "utf8" });
const s = module.derive({ cards: { done: true, code: 0, stdout, stderr: "", at: 1 } });

describe("board derive", () => {
  it("puts each sample card in its lane, newest change first, and counts what waits on the human", () => {
    if (!s.ok) throw new Error(s.why);
    expect(s.problems).toEqual([]);
    expect(s.cards.map((c) => [c.id, c.status])).toEqual([
      ["PS-5", "review"],
      ["PS-4", "doing"],
      ["PS-3", "ready"],
      ["PS-2", "shaping"],
      ["LN-1", "idea"],
      ["PS-1", "idea"],
      ["PS-6", "done"],
    ]);
    // PS-5 is back for review; PS-2 has a suggestion open.
    expect(module.badge?.(s)).toBe(2);
    expect(module.tile?.(s)).toMatchObject({ value: 2, tone: "warn", metric: { value: 1, unit: "ready" } });
    expect(module.text(s)[0]).toEqual(["Idea", "LN-1", "Stations show who's cooking", "", "0 of 0 passed", ""]);
  });

  it("says a missing folder, never an empty board", () => {
    const gone = module.derive({ cards: { done: true, code: 1, stdout: "", stderr: "find: .plans: No such file or directory\n", at: 1 } });
    expect(gone).toMatchObject({ ok: false, pending: false, why: "find: .plans: No such file or directory" });
    expect(module.badge?.(gone)).toBe("missing");
  });
});

describe("agentLine", () => {
  const card = (c: Partial<Card>): Card => ({
    id: "PS-9", title: "t", area: "studio", status: "doing", owner: "Ben", agent: "claude", size: null, created: "", updated: "",
    acceptance: [], suggestions: [], log: [], body: "", file: "", ...c,
  });
  const claimed = (result: "pass" | "fail") => ({ id: "a", text: "t", how: "look" as const, command: null, claim: { result, evidence: "e", by: "claude", at: "", note: null }, verified: null });

  it("says in plain words who is on it and what waits on the human", () => {
    expect(agentLine(card({}))).toBe("claude is on it.");
    // A human moved it to Doing: no agent is named, so none is claimed.
    expect(agentLine(card({ agent: null }))).toBe("No agent has it yet.");
    expect(agentLine(card({ status: "review", acceptance: [claimed("pass"), claimed("fail")] }))).toBe("claude says it's done. 2 to check, 1 failing.");
    expect(agentLine(card({ status: "ready", agent: null }))).toBe("Ready for an agent to take.");
    expect(agentLine(card({ status: "shaping", agent: null }))).toBeNull();
  });
});
