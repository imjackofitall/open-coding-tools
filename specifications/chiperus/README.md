---
title: Chiperus
summary: Chipolata run as the executive chef. It plans one kitchen's work, directs its cooks and has another cook review each hand-in.
swipe: Chiperus
type: overview
status: partial
availability: Runs today as the executive chef skill inside a host coding agent. Chipolata's executive chef mode is specified, not built.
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

This shows what Chiperus does in each part of [the lifecycle](../lifecycle/README.md), between the hand-offs that page names. Its host takes each routine step from jstack's events, so the model wakes only for what needs judgement.

```sequence
title: Chiperus's part, from approved outcome to the next turn
desc: Chiperus takes Chipwarden's direction through jstack, compares the spec, writes the menu and admits its cards. Its host reads the board, opens cooks, checks the line and takes each sealed hand-in through the gates, review and landing from jstack's events. jstack refuses to replace a cook whose process is not confirmed stopped. Chiperus runs each milestone card's check, moves finished cards to Done, tells the chef when the outcome is met, and sends Detective Chip once the menu is finished.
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
      - { from: E, to: E, say: Open no cook above it }
      - { from: E, to: J, say: Planned row in the trail }
      - { from: E, to: J, say: Working on it, reply: true }
  - title: "3. Chiperus writes the menu"
    layer: 3
    steps:
      - { from: E, to: J, say: Compare the spec }
      - { from: J, to: E, say: Each requirement's finding, reply: true }
      - { from: E, to: J, say: Findings in the kitchen's trail }
      - { from: E, to: J, say: Menu with its milestone cards }
      - { from: J, to: E, say: Card IDs and snapshots, reply: true }
      - { from: E, to: J, say: Admit each card to Ready }
  - title: "4. A cook builds a slice"
    layer: 4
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
  - title: "5. The gates, another cook's review, and landing"
    layer: 1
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
  - title: "6. Chiperus runs a milestone"
    layer: 2
    steps:
      - { from: E, to: J, say: Run the milestone card's check }
      - { from: J, to: E, say: Milestone passed, reply: true }
      - { from: E, to: J, say: Move the card to Done }
      - { from: E, to: C, say: "Card done, pictures first" }
  - title: "7. The chef signs the MLP"
    layer: 3
    steps:
      - { from: C, to: J, say: "Signed look check: keep it" }
      - { from: J, to: E, say: Look check passed, reply: true }
      - { from: E, to: J, say: Move the MLP card to Done }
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

## The ==project loop==

The [lifecycle](../lifecycle/README.md) shows how work reaches Chiperus and where it goes next. These are the steps Chiperus itself takes on each card. Briefs and decisions stay with the project, so another cook can take over a slice without inventing new scope.

1. **Say what done is.** Before anyone cooks, name the command or observation that is true when the work is done. Read the docs of every tool the work touches, and look for an existing way. Then no slice builds what is already there.
2. **Split the work.** Cut each card into slices that can each land on their own, with one cook per slice. [What starts next](architecture.md#what-starts-next) sets out the order, and why one card's slices run one after another.
3. **Check the line.** Judge each cook by what it did, not by what it says. [Checking the line](architecture.md#checking-the-line) sets out when, and what happens to a cook that stays quiet too long.
4. **Record every decision.** Each one is a row in the [decision trail](../../jstack/trail/README.md). A decision with no row did not happen.
5. **Report.** When a card is done, run the first check again, then report: pictures first, then what landed, what is unverified, and what waits on the chef.

Chiperus also does the research before anything is cooked. At the last build level below, it prepares releases for the chef to publish.

## What counts as ==done==

A cook hands in work. It never decides that the work passed. The gates check the candidate first. Then a reviewing cook, a Chipolata that did not write it, gives the verdict. jstack lands the candidate only after checking that it is the exact one reviewed. A card is done when every slice has landed and every check has a verified pass. Missing evidence never counts as a pass. The [architecture](architecture.md#from-hand-in-to-main) has each step.

### When a ==repair== fails

After a failed gate, review, card check or check on main, jstack writes one failure record, with its budget key. Chiperus asks for each correction against a failure record. jstack allows at most two corrections per budget key, however many failure records share it. Both keep the slice's approach and fix what failed. jstack charges each correction once, when its launch is confirmed. At levels 1 to 3 the key is the card and slice, the card and check, or the hold on main, as jstack's [level 3 routes](../jstack/api-contract.md#level-3-gates-review-and-landing) set out. Each key is stable. From level 4 it is the approved outcome and the requirement still unmet. Some failures cost nothing. They are a replay, a moved base, an unavailable runner, an expired lease and a launch that never started. Renaming, a new cook, a new commit or a restart does not reset the count. When both corrections are spent, no cook may write on that approach again. The slice stays blocked, and Chiperus tells the chef. Other work carries on.

A diagnosis and a trial of a different approach come after the freeze of levels 1 to 3. Before they return they need two things, a rule for who picks the new approach, and a way to authorise the check that tells the two approaches apart. jstack's [overview](../jstack/README.md#after-the-freeze) sets this out.

## Build ==levels==

Chiperus is built in levels. Each level works on its own and is built on the one before. Requirements carry the level they belong to.

| Level | What works | Requirements |
|---|---|---|
| 1. It runs and talks | The executive chef mode starts in a kitchen, checks every tool call, has its confined shell and its pane, and asks and tells the chef in the pane. It reads the kitchen's status, trail and events, records its decisions, and recovers them after a restart. | [R-CAPI-1](api-contract.md#r-capi-1), [R-CAPI-2](api-contract.md#r-capi-2), [R-CAPI-3](api-contract.md#r-capi-3), [R-CHEF-1](architecture.md#r-chef-1), [R-CHEF-2](architecture.md#r-chef-2), [R-CHEF-3](architecture.md#r-chef-3), [R-CHEF-6](architecture.md#r-chef-6), with [R-CAPI-5](api-contract.md#r-capi-5) folded into it. Accepted with jstack's [R-JSTK-37](../jstack/api-contract.md#r-jstk-37). The pane checks, [R-CDISP-1](display.md#r-cdisp-1), [R-CDISP-2](display.md#r-cdisp-2) and [R-CDISP-3](display.md#r-cdisp-3), are not freeze evidence. |
| 2. It runs cooks | It reads the board, opens, parks, resumes and replaces cooks on cards jstack can admit, checks the line, picks what starts next, and holds when the chef switches the kitchen off. | [R-CHEF-7](architecture.md#r-chef-7), [R-CHEF-10](architecture.md#r-chef-10), [R-CHEF-12](architecture.md#r-chef-12), [R-CHEF-13](architecture.md#r-chef-13), [R-JSTK-1](../jstack/api-contract.md#r-jstk-1), [R-JSTK-2](../jstack/api-contract.md#r-jstk-2), [R-JSTK-4](../jstack/api-contract.md#r-jstk-4), [R-JSTK-5](../jstack/api-contract.md#r-jstk-5), [R-JSTK-6](../jstack/api-contract.md#r-jstk-6), [R-JSTK-7](../jstack/api-contract.md#r-jstk-7), [R-JSTK-13](../jstack/api-contract.md#r-jstk-13). Accepted with jstack's [R-JSTK-38](../jstack/api-contract.md#r-jstk-38). |
| 3. It lands work | It takes each hand-in through the gates and review, lands it, asks for bounded corrections, reacts to jstack's check on main and its hold, and finishes cards. | [R-CAPI-6](api-contract.md#r-capi-6), [R-CHEF-4](architecture.md#r-chef-4), [R-CHEF-5](architecture.md#r-chef-5), [R-CHEF-8](architecture.md#r-chef-8), [R-CHEF-9](architecture.md#r-chef-9), [R-CHEF-14](architecture.md#r-chef-14). Accepted with jstack's [R-JSTK-39](../jstack/api-contract.md#r-jstk-39). |
| 4. It turns specs into cards | It compares a spec, writes cards, including its [milestone cards](milestones.md), and admits them to Ready. It splits, merges and undoes cards, and sends Detective Chip. | [R-STC-1](spec-to-cards.md#r-stc-1), [R-STC-2](spec-to-cards.md#r-stc-2), [R-STC-3](spec-to-cards.md#r-stc-3), [R-STC-4](spec-to-cards.md#r-stc-4), [R-STC-5](spec-to-cards.md#r-stc-5), [R-STC-6](spec-to-cards.md#r-stc-6), [R-STC-7](spec-to-cards.md#r-stc-7), [R-MS-1](milestones.md#r-ms-1), [R-MS-2](milestones.md#r-ms-2), [R-MS-3](milestones.md#r-ms-3) |
| 5. It prepares releases | It checks a release, walks its checklist, drafts the notes and asks the chef to publish. | [R-CREL-1](api-contract.md#r-crel-1), [R-CREL-2](api-contract.md#r-crel-2), [R-CREL-3](api-contract.md#r-crel-3) |
| With Chipwarden | It answers Chipwarden's directions, once jstack's level 5 carries them. | [R-CHEF-11](architecture.md#r-chef-11) |
| Later | It wakes when a spec changes, and Play Pen takes over starting it. Its questions and reports reach the chef's phone. A failed repair gets a diagnosis and a trial. | [R-CAPI-4](api-contract.md#r-capi-4) |

Until level 4, cards come from the board as they do today, copied as they are by jstack's cutover. jstack admits a card when its first cook starts, and checks then that all of these hold:

- it is in Ready on the board, or in Doing under an admission record that names this executive chef
- every check on it names an entry in the kitchen's [check list](api-contract.md#the-check-list)
- every owned path is inside the grant, and its slice list holds the slice
- the kitchen's signed checkout grant and outcome approval, in today's one-spec form, allow it

A card that fails stays on the board as it is, and `read_board` says why it cannot be admitted. A card already in Doing or Review when jstack's level 2 ships is checked the same way once. One that fails stays unadmitted in its lane, with its reasons, until the chef fixes them and re-admits it in place, without moving its lane. So levels 2 and 3 can be built and tested without level 4.

## Asking the ==chef==

Chiperus asks the chef only what is the chef's to decide. It asks one question at a time, with at least three researched options. It puts its preference first, with the reason. It does not choose for the chef. It always offers "Something else". It never nags or says "still waiting".

It makes every other choice itself, and picks the one that can be undone. It never waits on the chef for a step a cook can do. It brings the chef finished work to look at, never a blank to fill in.

Once phone delivery ships, after the freeze, the chef's phone buzzes only for a question, an approval request, or work that is done or blocked. Until then, all of these wait in the pane. Cooks never notify the chef.

## Its ==boundary==

Chiperus talks only to its own cooks. It takes direction from Chipwarden and the chef. It does not set priorities across kitchens, run operating-system processes or change stations itself. Those jobs belong to [Chipwarden](../chipwarden/README.md), [Play Pen](../play-pen/README.md) and [jstack](../jstack/README.md). Only the chef can widen its authority or change an outcome.

The [executive chef skill](../../jstack/executive-chef/SKILL.md) and [How work moves](../../docs/jstack/executive-chef.md) describe how the executive chef works today.
