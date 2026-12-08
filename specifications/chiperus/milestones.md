---
title: Milestones
summary: A milestone is a card whose check runs the whole path end to end. It depends on the cards that must be done first, so it sits on the menu and in the dependency view like any card. The first is the MVP, the last the MLP.
swipe: Milestones
order: 46
type: contract
status: specified
availability: "Not built. Milestone cards are written by hand today. The menu From approved spec to landed software (MUD001) holds the first three."
related:
  - spec-to-cards.md
  - ../glossary/README.md
  - ../craft/stable-ids.md
updated: "2026-12-08"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What the chef ==does==

1. Approve the outcome: the requirements in a spec that the work must meet. You also approve which folders, branches and actions the work may use. You approve nothing else up front.
2. Sign a milestone's look check when it asks for your judgement, such as whether you would keep using the work.
3. Read progress as milestone cards in Done out of the total, for example "1 of 3 milestones done".

Chiperus, the executive chef, does everything else on this page.

## What a milestone ==is==

A milestone is a card whose check runs the whole path end to end. End to end means the installed programs carry the outcome from its first input to its last record, with no test double standing in for a program the outcome depends on. Its `dependsOn` names the cards that must be done before the run can happen. Its title starts with "Milestone".

Because a milestone is a card, it needs nothing new:

| A milestone needs | A card already has |
|---|---|
| A stable ID | Its card ID, kept for good, always written with its short title as [stable IDs](../craft/stable-ids.md) sets out |
| Evidence before it passes | Its checks. A card reaches Done only with a passed check at one commit. |
| An order, and the work that must come first | `dependsOn`, which can name cards on other menus |
| A place in the plan | The menu and its dependency view |
| Progress | Lanes. Progress is milestone cards in Done out of the total. |
| The chef's judgement | A look check, which passes only when the chef signs it on the Verify page |

## MVP and ==MLP==

The method borrows from The Lean Startup (Ries, 2011): build, measure, learn, and after each milestone the choice to persevere with the plan or pivot. Every outcome's menu has at least two milestone cards:

- **The MVP**, minimum viable product, comes first. Its check runs the smallest version end to end in a disposable clone with test credentials. It proves the work can be done at all.
- **The MLP**, minimum lovable product, comes last. Its checks come from the intended users' real use, and its look check is their verdict on whether they choose it over the way they work today. The outcome is met only when the MLP card is Done.

## The ==rules==

1. A milestone card's check runs the whole path end to end. A unit test is never a milestone check.
2. Each outcome's menu holds an MVP milestone card, an MLP milestone card, and any others between them, linked by `dependsOn`.
3. A milestone card is never reworded, nor its checks changed, to make it pass. When its run fails, the first failure becomes a new card, and the milestone card gains it in `dependsOn`. That is the pivot.
4. Progress is milestone cards in Done out of the total. It is never a time estimate.

## Where milestones ==fit==

```sequence
title: An outcome in Play Pen, from spec to met
desc: The chef approves an outcome once. Chiperus writes the menu with its milestone cards, builds the cards each milestone depends on, runs each milestone card's check end to end, and asks the chef to sign the MLP's look check.
cast:
  - { id: C, name: Chef, look: chef }
  - { id: D, name: Play Pen, look: screen }
  - { id: E, name: Chiperus, look: executive-chef }
  - { id: J, name: jstack, look: audit }
  - { id: K, name: Cook, look: cook }
  - { id: R, name: Reviewer, look: session }
bands:
  - title: "1. The chef approves the outcome"
    layer: 1
    steps:
      - { from: C, to: D, say: Approve outcome and grant }
      - { from: D, to: J, say: Record the signed approval }
  - title: "2. Chiperus writes the menu"
    layer: 2
    steps:
      - { from: E, to: J, say: Cards, with MVP and MLP milestone cards }
      - { from: E, to: D, say: "Dependency view, 0 of N milestones", reply: true }
  - title: "3. Chiperus builds the cards a milestone depends on"
    layer: 3
    steps:
      - { from: E, to: J, say: Launch a cook on a card }
      - { from: K, to: J, say: Sealed hand-in, reply: true }
      - { from: R, to: J, say: Verdict, reply: true }
      - { from: E, to: J, say: Land it, card to Done }
  - title: "4. Chiperus runs the milestone card's check"
    layer: 4
    steps:
      - { from: E, to: J, say: Run the whole path end to end }
      - { from: J, to: E, say: Check passed, reply: true }
      - { from: E, to: D, say: "1 of N milestones", reply: true }
  - title: "5. The MLP's look check"
    layer: 1
    steps:
      - { from: C, to: D, say: Use it for real work }
      - { from: C, to: D, say: Sign the verdict }
      - { from: E, to: D, say: "N of N, outcome met", reply: true }
```

Parts 3 and 4 repeat for each milestone card. A failed run in part 4 becomes a new card that the milestone card depends on, and part 3 builds it.

## ==Why==

The first build of jstack and Chiperus ran in this order: specs written and frozen, two review rounds, two agents building two halves in parallel, then one end-to-end run. The run came last, so its findings came last:

- Both agents had copied the same shared files, and merging their work gave 32 conflicts.
- A Go function called `/usr/bin/security` by its full path, so the fake `security` on `PATH` that the tests relied on never ran. A real test run could have read the chef's Keychain.

A first plan kept milestones as a separate table with its own IDs, columns and to-do list. Making each milestone a card does the same job with the board the kitchen already has.

## ==Requirements==

```requirements
story: As the chef, I want an outcome's menu to hold a few milestone cards that each run the whole path, so that the most damaging failures show up first and the dependency view shows the plan.
items:
  - { id: R-MS-1, when: "Chiperus writes the menu for an outcome", then: "the menu holds an MVP milestone card whose check runs end to end in a disposable clone, and an MLP milestone card with a look check for the chef's verdict, linked to the cards they need by dependsOn", status: planned }
  - { id: R-MS-2, when: "a milestone card's run fails", then: "the first failure becomes a new card that the milestone card depends on, and the milestone card's words and checks are unchanged", status: planned }
  - { id: R-MS-3, when: "the chef asks how far along an outcome is", then: "the answer gives milestone cards in Done out of the total, and no time estimate", status: planned }
```

## Open ==questions==

1. Whether a card needs a `milestone: true` field, or whether the "Milestone" title prefix is enough for the dependency view to draw them differently.
2. Whether the MLP's look check should prove the outcome's top requirement, since a card's checks must each prove an approved requirement or a Craft rule.
