// The executive chef skill carries the chef's ask and card rules in his own words, so every kitchen a sync reaches
// gets them. Run: node --test jstack/executive-chef/skill-rules.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// The chef's card decisions (open-coding-tools' plans/kitchen-and-team-order.md, "Card decisions") that are ask or
// card rules, each with the words the skill must say them in. Decisions 7 to 11 and 17 are about screens, docs,
// cooks retiring and the canvas, not cards or asks.
const DECISIONS: [string, string, string[]][] = [
  ["1", "who creates cards", ["card propose", "he approves, he never writes", "accepted words are his"]],
  ["2", "the lanes", ["Ideas → Ready → Doing → Review → Done"]],
  ["3", "priority", ["proposed priority", "cards to Ready or Done, their checks and priority"]],
  [
    "4",
    "asks",
    [
      "one question at a time",
      "at least three options",
      "each researched",
      "your preference goes first",
      "not pre-selected",
      "never strawmen",
      'always "something else"',
      "writes his own answer or sets his own question",
    ],
  ],
  ["5", "no nagging", ["never nag", "remind him of an open question", "still waiting"]],
  ["6", "one card per piece of work", ["one card per piece of work, its slices and their commits inside it"]],
  ["12 and 15", "the agent sizes work", ["your estimate of its size", "--confidence <1-5>"]],
  ["13", "every check carries its metric", ["a metric is a command that runs without him", "(the chef looks) is the last resort"]],
  ["14", "an agent suggests new words", ['card suggest <id> --words "<new body>"', "accepted words are his"]],
  [
    "16",
    "five researched checks",
    ["five checks you thought up and researched, each with its metric", "closes your open ones as replaced", "never ask him to reject them"],
  ],
  [
    "18",
    "executive chefs edit the board",
    ["merge, split, archive, reword", "sees every one in the board's history and can undo it there", "cooks only take, claim and hand back", "done still needs every check passed"],
  ],
  ["19", "executive chefs move a card to Ready", ["move a card to ready yourself only once its checks are complete", "he stops the work by undoing it"]],
];

// Line breaks and case don't change the words.
const skill = fs.readFileSync(new URL("SKILL.md", import.meta.url), "utf8").replace(/\s+/g, " ").toLowerCase();

for (const [n, what, words] of DECISIONS)
  test(`the executive chef skill states card decision ${n}, ${what}, in the chef's words`, () => {
    assert.deepEqual(
      words.filter((w) => !skill.includes(w.toLowerCase())),
      [],
    );
  });

test("the executive chef skill has no Shaping lane (card decision 2)", () => {
  assert.doesNotMatch(skill, /shaping/);
});
