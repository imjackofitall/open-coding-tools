import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Card, serialiseCard } from "../dashboard/core/cards/card.ts";
import { applyCall } from "./plans-apply.ts";
import { readBoard } from "./plans-board.ts";

const dir = ".plans/pilot";
const at = "2026-12-08T10:00:00Z";
const card = (over: Partial<Card> = {}): Card => ({
  id: "PI-1",
  title: "Read the board",
  area: "pilot",
  status: "ready",
  owner: "Ben",
  agent: null,
  estimate: null,
  priority: "P1",
  created: at,
  updated: at,
  archived: null,
  acceptance: [
    { id: "a1", text: "It reads", how: "command", command: "bun test", check: "board-reads", claim: null, verified: null },
    { id: "a2", text: "It is fast", how: "command", command: "bun bench", claim: null, verified: null },
    { id: "a3", text: "It looks right", how: "look", command: null, why: "Only the chef can say", claim: null, verified: null },
  ],
  suggestions: [],
  log: [],
  body: "Every card, in one read.\n",
  file: `${dir}/cards/PI-1.md`,
  ...over,
});

describe("plans-board", () => {
  test("lists the implicit slice of a card without slices, its named checks and a bad card beside the rest", () => {
    const one = card();
    const two = card({
      id: "PI-2",
      file: `${dir}/cards/PI-2.md`,
      status: "doing",
      agent: "cook-1",
      owns: ["jstack/cli"],
      dependsOn: ["PI-1"],
      slices: [
        { id: "left", title: "Left", words: "The left half", state: "taken", allocation: "alloc-1" },
        { id: "right", title: "Right", words: "The right half", state: "open", allocation: null },
      ],
      acceptance: [{ id: "a1", text: "Right reads", how: "command", command: "bun test", check: "right-reads", slice: "right", claim: null, verified: null }],
    });
    const board = readBoard({
      dir,
      records: {
        [two.file]: { text: serialiseCard(two), blob: "b2" },
        [`${dir}/cards/PI-10.md`]: { text: "not a card", blob: "b10" },
        [one.file]: { text: serialiseCard(one), blob: "b1" },
      },
    });
    assert.ok("cards" in board);
    assert.deepEqual(board.cards.map((c) => c.id), ["PI-1", "PI-2", "PI-10"]);
    assert.deepEqual(board.cards[0], {
      id: "PI-1",
      area: "pilot",
      version: "b1",
      title: "Read the board",
      words: "Every card, in one read.\n",
      lane: "ready",
      priority: "P1",
      created: at,
      archived: null,
      agent: null,
      depends_on: [],
      slices: [{ id: "PI-1", title: "Read the board", words: "Every card, in one read.\n", state: "open", allocation: null }],
      slices_declared: false,
      checks: [{ id: "board-reads", slice: "PI-1", item: "a1" }],
      unnamed_checks: ["a2"],
      unchecked_items: ["a2", "a3"],
      owned_paths: [],
    });
    assert.deepEqual(board.cards[1], {
      id: "PI-2",
      area: "pilot",
      version: "b2",
      title: "Read the board",
      words: "Every card, in one read.\n",
      lane: "doing",
      priority: "P1",
      created: at,
      archived: null,
      agent: "cook-1",
      depends_on: ["PI-1"],
      slices: two.slices,
      slices_declared: true,
      checks: [{ id: "right-reads", slice: "right", item: "a1" }],
      unnamed_checks: [],
      unchecked_items: [],
      owned_paths: ["jstack/cli"],
    });
    assert.deepEqual(board.cards[2], { id: "PI-10", version: "b10", unreadable: "does not start with a --- line" });
    // The implicit slice is taken while a cook works the card in Doing.
    const taken = readBoard({ dir, records: { [one.file]: { text: serialiseCard(card({ status: "doing", agent: "cook-1" })), blob: "b1" } } });
    assert.ok("cards" in taken && "slices" in taken.cards[0]! && taken.cards[0].slices[0]!.state === "taken");
  });

  test("refuses a record outside the namespace's cards", () => {
    assert.deepEqual(readBoard({ dir, records: { ".plans/other/cards/PI-1.md": { text: "", blob: "b" } } }), {
      refused: { code: "bad-record", message: ".plans/other/cards/PI-1.md is not a card of .plans/pilot" },
    });
  });

  test("plans-apply applies jstack's take, and still acts as the human when a mutation names no actor", () => {
    const one = card();
    const call = (actor?: "jstack") => applyCall({
      dir,
      at,
      areas: {},
      records: { [one.file]: serialiseCard(one) },
      mutations: [{ kind: "card", card: "PI-1", version: "b1", by: "jstack", ...(actor ? { actor } : {}), actions: [{ do: "take", slice: "PI-1", holder: "cook-1", allocation: "alloc-1" }] }],
    });
    const took = call("jstack");
    assert.ok("files" in took);
    assert.match(took.files[0]!.text, /\nstatus: doing\nowner: Ben\nagent: cook-1\n/);
    assert.deepEqual(call(), { refused: { code: "actor", message: "only jstack takes a slice, for the cook it launches" } });
  });
});
