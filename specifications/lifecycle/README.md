---
title: Lifecycle
summary: How work moves from an approved spec to an outcome its users love, which Chip owns each step, and how Detective Chip's findings start the next turn of the cycle.
swipe: Lifecycle
type: overview
status: specified
availability: "Partly built. The chef's approval, cards and the level 1 records work today. Cooks launched by jstack, landing by Chiperus, Chipwarden and milestone cards are specified, not built."
order: 15
related:
  - ../architecture/README.md
  - ../chiperus/milestones.md
  - ../chiperus/README.md
  - ../chipolata/README.md
  - ../chipwarden/README.md
  - ../detective-chip/README.md
  - ../jstack/README.md
updated: "2026-12-08"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What the chef ==does==

1. Approve the outcome: the requirements in a spec that the work must meet, and which folders, branches and actions the work may use.
2. Sign each look check that asks for your judgement. The last one is the MLP: whether you would keep using the result.
3. Decide each proposed requirement that Detective Chip files.

You approve outcomes and decide proposed requirements in Chiperus's pane, which [Play Pen](../play-pen/README.md) shows as Kitchen Chat. You sign look checks on the kitchen display's Verify page. Everything else on this page happens without you.

## The ==cycle==

This page shows only the hand-offs, where work passes from one part to another. Each Chip's own spec has a detailed diagram of its part. That diagram starts with the hand-off that reaches the Chip here and ends with the hand-off it sends on, in the same words.

```sequence
title: One turn of the cycle, from spec to outcome met
desc: The chef approves an outcome. Chipwarden sets cook limits and directions through jstack. Chiperus compares the spec and writes the menu with its milestone cards. jstack launches a cook for each slice, seals its hand-in, runs the gates and has another cook review it, then lands it. Chiperus runs each milestone. The chef signs the MLP. Detective Chip investigates what landed, and her findings start the next turn.
cast:
  - { id: C, name: Chef, look: chef }
  - { id: W, name: Chipwarden, look: board }
  - { id: E, name: Chiperus, look: executive-chef }
  - { id: K, name: Cooks, look: cook }
  - { id: J, name: jstack, look: audit }
  - { id: D, name: Detective Chip, look: session }
bands:
  - title: "1. The chef approves the outcome"
    layer: 1
    steps:
      - { from: C, to: J, say: Signed outcome and grant }
  - title: "2. Chipwarden shares the cooks"
    layer: 2
    steps:
      - { from: W, to: J, say: Cook limits and a direction }
      - { from: J, to: E, say: Direction }
      - { from: E, to: J, say: Working on it, reply: true }
  - title: "3. Chiperus writes the menu"
    layer: 3
    steps:
      - { from: E, to: J, say: Compare the spec }
      - { from: E, to: J, say: Menu with its milestone cards }
  - title: "4. A cook builds a slice"
    layer: 4
    steps:
      - { from: E, to: J, say: Open a cook on a slice }
      - { from: J, to: K, say: Brief and launch }
      - { from: K, to: J, say: Ready, reply: true }
      - { from: J, to: K, say: "Baseline and go" }
      - { from: K, to: J, say: Hand-in, reply: true }
      - { from: J, to: E, say: Hand-in sealed, reply: true }
  - title: "5. The gates, another cook's review, and landing"
    layer: 1
    steps:
      - { from: E, to: J, say: Run the gates }
      - { from: J, to: E, say: Gates passed, reply: true }
      - { from: E, to: J, say: Review this candidate }
      - { from: J, to: K, say: Candidate to review }
      - { from: K, to: J, say: Signed verdict, reply: true }
      - { from: E, to: J, say: Land it }
      - { from: J, to: E, say: Landed, reply: true }
      - { from: J, to: E, say: Main is green, reply: true }
  - title: "6. Chiperus runs a milestone"
    layer: 2
    steps:
      - { from: E, to: J, say: Run the milestone card's check }
      - { from: J, to: E, say: Milestone passed, reply: true }
  - title: "7. The chef signs the MLP"
    layer: 3
    steps:
      - { from: C, to: J, say: "Signed look check: keep it" }
      - { from: E, to: C, say: Outcome met, reply: true }
  - title: "8. Detective Chip starts the next turn"
    layer: 4
    steps:
      - { from: E, to: J, say: Investigate what landed }
      - { from: J, to: D, say: Start her on the landing }
      - { from: D, to: J, say: Report with findings, reply: true }
      - { from: J, to: E, say: Ideas on the board, reply: true }
      - { from: J, to: C, say: Proposed requirements, reply: true }
```

Parts 4 and 5 repeat for every slice, and part 6 for every milestone card, until the MLP in part 7. In part 8, an Idea goes to part 3 as new work, and a proposed requirement goes to part 1 for the chef to decide.

Detective Chip's second job, a scheduled review of repeated faults, follows part 8's hand-offs too. Chiperus asks for it instead of an investigation.

A card for anything the chef will look at reaches part 4 only once it is ready to build, as [Ready to build](../craft/README.md#ready-to-build) sets out. Its requirements are written in his words with their checks, reviewed by someone else, and checked against the standing rules before any cook starts. Chipwarden counts how often the chef sends work back, across every kitchen.

## Who owns each ==step==

| Part | Owner | Detail |
|---|---|---|
| 1. The chef approves the outcome | The chef | [Delegated authority](../chiperus/authority.md) |
| 2. Chipwarden shares the cooks | Chipwarden, across every kitchen. The order of kitchens is the chef's own setting. | [Chipwarden](../chipwarden/README.md) |
| 3. Chiperus writes the menu | Chiperus, through jstack's Plans writer | [Spec to cards](../chiperus/spec-to-cards.md), [Milestones](../chiperus/milestones.md) |
| 4. A cook builds a slice | A Chipolata cook, launched by jstack | [Chipolata](../chipolata/README.md), [jstack allocations](../jstack/architecture.md#allocations) |
| 5. The gates, another cook's review, and landing | jstack, and a second Chipolata cook | [Review and land](../jstack/architecture.md#review-and-land) |
| 6. Chiperus runs a milestone | Chiperus | [Milestones](../chiperus/milestones.md) |
| 7. The chef signs the MLP | The chef | [Milestones](../chiperus/milestones.md#mvp-and-mlp) |
| 8. Detective Chip starts the next turn | Detective Chip, read-only, started by jstack | [Detective Chip](../detective-chip/README.md) |

jstack sits under every part. It records each request before it acts, checks every signature and grant, and refuses anything it cannot prove. No Chip writes to the kitchen's records or to main except through jstack, and no Chip sends work to another except through jstack.

## The ==hand-offs==

Each Chip's detailed diagram uses these hand-offs, word for word, where its part starts and ends. Steps the Chip takes on its own sit between them.

| Part | Hand-off | From | To |
|---|---|---|---|
| 1 | Signed outcome and grant | The chef | jstack |
| 2 | Cook limits and a direction | Chipwarden | jstack |
| 2 | Direction | jstack | Chiperus |
| 2 | Working on it | Chiperus | jstack |
| 3 | Compare the spec | Chiperus | jstack |
| 3 | Menu with its milestone cards | Chiperus | jstack |
| 4 | Open a cook on a slice | Chiperus | jstack |
| 4 | Brief and launch | jstack | A cook |
| 4 | Ready | A cook | jstack |
| 4 | Baseline and go | jstack | A cook |
| 4 | Hand-in | A cook | jstack |
| 4 | Hand-in sealed | jstack | Chiperus |
| 5 | Run the gates | Chiperus | jstack |
| 5 | Gates passed | jstack | Chiperus |
| 5 | Review this candidate | Chiperus | jstack |
| 5 | Candidate to review | jstack | A reviewing cook |
| 5 | Signed verdict | A reviewing cook | jstack |
| 5 | Land it | Chiperus | jstack |
| 5 | Landed | jstack | Chiperus |
| 5 | Main is green | jstack | Chiperus |
| 6 | Run the milestone card's check | Chiperus | jstack |
| 6 | Milestone passed | jstack | Chiperus |
| 7 | Signed look check: keep it | The chef | jstack |
| 7 | Outcome met | Chiperus | The chef |
| 8 | Investigate what landed | Chiperus | jstack |
| 8 | Start her on the landing | jstack | Detective Chip |
| 8 | Report with findings | Detective Chip | jstack |
| 8 | Ideas on the board | jstack | Chiperus |
| 8 | Proposed requirements | jstack | The chef |

## Open ==questions==

1. Play Pen has no screen yet for approving an outcome, signing a look check or deciding a proposed requirement. Today these happen in Chiperus's pane and on the kitchen display's Verify page.
2. A failed milestone run: [Milestones](../chiperus/milestones.md) makes it a new card that the milestone card depends on, while Chiperus's [When a card is done](../chiperus/architecture.md) makes a failed card check a correction slice on the same card. One rule must win.
3. A milestone card has no slices of its own to land, so its move to Review needs its own trigger.
