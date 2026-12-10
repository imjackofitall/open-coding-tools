---
title: Chiperus
summary: Chipolata run as the executive chef. It manages one kitchen's cooks and has another cook review each hand-in.
swipe: Chiperus
type: overview
status: partial
availability: Chipolata's executive chef mode starts in a bound kitchen, manages cooks and takes command-checked cards through local landing and verification. Turning specs into cards is specified separately.
order: 40
related:
  - ../chipolata/README.md
  - spec-to-cards.md
  - milestones.md
  - authority.md
  - decisions/0001-no-menu-approval.md
  - ../jstack/README.md
  - ../chipwarden/README.md
  - ../play-pen/README.md
mascot: chiperus.svg
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What it ==is==

Chiperus is Chipolata run in its executive chef mode. It looks after one kitchen and has an executive chef's tools. It acts only inside the kitchen's [checkout grant](authority.md). The [architecture](architecture.md) covers how it runs and the path each slice takes from a cook to main.

## Its part of the ==lifecycle==

The host keeps admitted work moving from jstack's events without starting model turns. See [the lifecycle](../lifecycle/README.md) for the kitchen's other hand-offs.

```sequence
title: Chiperus takes an admitted card to Done
desc: Chiperus's host reads the board, opens a cook and takes its sealed hand-in through gates, review and landing. jstack refuses to replace a cook whose process is not confirmed stopped. When every slice has landed, Chiperus verifies the card's command checks and moves the verified card to Done.
cast:
  - { id: C, name: Chef, look: chef }
  - { id: E, name: Chiperus, look: executive-chef }
  - { id: K, name: Cooks, look: cook }
  - { id: J, name: jstack, look: audit }
bands:
  - title: "1. The chef approves the outcome"
    layer: 1
    steps:
      - { from: C, to: J, say: Signed outcome and grant }
  - title: "2. A cook builds a slice"
    layer: 2
    steps:
      - { from: E, to: J, say: Read the board }
      - { from: J, to: E, say: Cards that can start, reply: true }
      - { from: E, to: E, say: Host builds the stock brief }
      - { from: E, to: J, say: Open a cook on a slice }
      - { from: J, to: K, say: Brief and launch }
      - { from: K, to: J, say: Ready, reply: true }
      - { from: J, to: K, say: Baseline and go }
      - { from: J, to: E, say: Launch confirmed, reply: true }
      - { from: E, to: J, say: Check the line }
      - { from: J, to: E, say: One cook quiet too long, reply: true }
      - { from: E, to: J, say: Replace the quiet cook, refused: true }
      - { from: J, to: E, say: Process not confirmed stopped, reply: true }
      - { from: E, to: C, say: The cook is stuck }
      - { from: K, to: J, say: Hand-in, reply: true }
      - { from: J, to: E, say: Hand-in sealed, reply: true }
  - title: "3. The gates, another cook's review, and landing"
    layer: 3
    steps:
      - { from: E, to: J, say: Run the gates }
      - { from: J, to: E, say: Gates passed, reply: true }
      - { from: E, to: J, say: Review this candidate }
      - { from: J, to: K, say: Candidate to review }
      - { from: K, to: J, say: Signed verdict, reply: true }
      - { from: J, to: E, say: "Verdict: pass", reply: true }
      - { from: E, to: J, say: Land it }
      - { from: J, to: E, say: Landed, reply: true }
      - { from: J, to: E, say: Main is green, reply: true }
  - title: "4. Verify the card"
    layer: 4
    steps:
      - { from: J, to: E, say: Last slice landed and card is in Review, reply: true }
      - { from: E, to: J, say: Verify the card's checks }
      - { from: J, to: E, say: Verification passed, reply: true }
      - { from: E, to: J, say: Move the card to Done }
```

## What counts as ==done==

A cook hands in work. It never decides that the work passed. The gates check the candidate first. Then a reviewing cook, a Chipolata that did not write it, gives the verdict. jstack lands the candidate only after checking that it is the exact one reviewed. A card is done when every slice has landed and every check has a verified pass. Missing evidence never counts as a pass. The [architecture](architecture.md#from-hand-in-to-main) has each step.

### When a ==repair== fails

Chiperus asks for a correction against the failure record of a failed gate, review with issues or red check on main. jstack allows at most two corrections per budget key, however many failures share it, and charges each once when its cook confirms launch. A replay, moved base, unavailable runner, expired lease or launch that never started costs nothing. Renaming a card or opening a fresh cook does not reset the budget. Once it is spent, the slice stays blocked, Chiperus shows the chef a notice, and other work carries on. The broker's [gate, review and landing contract](../jstack/api-contract.md#level-3-gates-review-and-landing) defines the keys.

```requirements
story: As the chef, I want corrections to stop at their budget while other work carries on.
items:
  - { id: R-CHEF-21, when: "a failure event is replayed or jstack refuses a correction because its budget is spent", then: "Chiperus uses the same correction operation ID on replay and shows a budget refusal once per failure record", test: each_failure_asks_once_for_a_correction_and_past_the_budget_tells_the_chef }
```

## Build ==levels==

Levels 1 to 3 cover the running host. See [jstack's build levels](../jstack/README.md#build-levels) for broker requirements.

| Level | What works | Requirements |
|---|---|---|
| 1. It runs and talks | Starts in a kitchen, checks tool calls, confines its shell, shows questions and reports, and recovers its decisions after a restart. | [Refuse an unapproved checkout (R-CAPI-1)](api-contract.md#r-capi-1), [Refuse a second executive chef (R-CAPI-2)](api-contract.md#r-capi-2), [Refuse malformed calls (R-CAPI-3)](api-contract.md#r-capi-3), [Refuse actions outside the grant (R-CHEF-1)](architecture.md#r-chef-1), [Confine the shell (R-CHEF-2)](architecture.md#r-chef-2), [Never push, tag, release or rewrite (R-CHEF-3)](architecture.md#r-chef-3), [Recover decisions and events (R-CHEF-6)](architecture.md#r-chef-6), [Catch up on the tick (R-CHEF-16)](architecture.md#r-chef-16), [Show switch and cook counts (R-CDISP-1)](display.md#r-cdisp-1), [Show options in a question (R-CDISP-2)](display.md#r-cdisp-2), [Start reports with pictures (R-CDISP-3)](display.md#r-cdisp-3) |
| 2. It runs cooks | Opens, parks, resumes and replaces cooks, admits work from the board, and holds when the chef switches the kitchen off. | [Park when switched off (R-CHEF-7)](architecture.md#r-chef-7), [Replace only a stopped cook (R-CHEF-10)](architecture.md#r-chef-10), [Settle scope inside the grant (R-CHEF-12)](architecture.md#r-chef-12), [Ask once about scope outside it (R-CHEF-13)](architecture.md#r-chef-13), [Park a cook near its limit (R-CHEF-18)](architecture.md#r-chef-18), [Replace a quiet cook (R-CHEF-19)](architecture.md#r-chef-19), [Choose what starts next (R-CHEF-20)](architecture.md#r-chef-20) |
| 3. It lands work | Takes hand-ins through gates and review, lands, requests bounded corrections and verifies cards. | [Land a hand-in without the chef (R-CHEF-5)](architecture.md#r-chef-5), [Refuse a candidate on a moved base (R-CHEF-8)](architecture.md#r-chef-8), [Require evidence for Done (R-CHEF-9)](architecture.md#r-chef-9), [Keep work moving without a model (R-CHEF-14)](architecture.md#r-chef-14), [Replace a stopped reviewer on restart (R-CHEF-15)](architecture.md#r-chef-15), [Report a review that stopped (R-CHEF-17)](architecture.md#r-chef-17), [Stop corrections at the budget (R-CHEF-21)](#r-chef-21) |
| 4. It turns specs into cards | Specified: compares a spec, writes a menu with milestone cards and admits cards to Ready. | [Spec to cards](spec-to-cards.md), [Milestones](milestones.md) |

jstack admits an existing board card when its first cook starts. It checks that:

- it is in Ready on the board, or in Doing under an admission record that names this executive chef
- every check on it names an entry in the kitchen's [check list](api-contract.md#the-check-list)
- every owned path is inside the grant, and its slice list holds the slice
- the kitchen's signed checkout grant and outcome approval allow it

A card that fails stays in its lane and `read_board` says why it cannot be admitted.

## Asking the ==chef==

Chiperus asks the chef only for decisions that belong to the chef. A [question card](display.md#a-question) puts its preference first, with the reason, and lets the chef pick another option or say something else.

## Its ==boundary==

Chiperus talks only to its own cooks and the chef. It does not set priorities across kitchens, run cook processes or change stations itself. Only the chef can widen its authority or change an outcome.

The [executive chef skill](../../jstack/executive-chef/SKILL.md) and [How work moves](../../docs/jstack/executive-chef.md) describe the skill-based workflow.
