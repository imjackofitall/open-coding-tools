---
title: Detective Chip
summary: Chipolata run as the investigator. She looks over finished work and repeated faults, read-only, and turns what she can prove into work or a proposed requirement.
swipe: Detective
type: overview
status: partial
availability: The report command, its checks and Board Ideas exist today, run from the executive chef's skill, and the fault log is kept by its fault-review playbook. The investigator mode, the fault records and the routing of findings are specified, not built. The build levels below say what is built first.
order: 55
related:
  - architecture.md
  - display.md
  - api-contract.md
  - ../chiperus/README.md
  - ../craft/README.md
mascot: detective-chip.svg
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What she ==is==

Detective Chip is [Chipolata](../chipolata/README.md) run in its investigator mode. A kitchen's [Chiperus](../chiperus/README.md) asks for her, and jstack starts her in a read-only station pinned to one landed commit. She proves what she finds from the code at that commit, hands in one report and stops. She never edits code, never talks to a cook and approves nothing. The [architecture](architecture.md) covers how she runs and where her findings go.

She has two jobs:

1. **After a feature lands**, if Chiperus marked its menu for investigation, she investigates the finished work against the [Craft](../craft/README.md) rules and the kitchen's specs at that commit.
2. **When a fault review is due**, she reviews the kitchen's fault log, groups faults by cause, and files the change that stops a shared cause coming back.

## Her part of the ==lifecycle==

She owns part 8 of [the lifecycle](../lifecycle/README.md), where her findings start the next turn. Her part starts and ends with the lifecycle's hand-offs, in the same words.

```sequence
title: Detective Chip's part, step by step
desc: Chiperus asks jstack to investigate what landed, and jstack starts her on that landing. She reads the code at the pinned commit and the kitchen's records, read-only, and hands in one report, which can be empty. jstack refuses a report whose patch touches a test path. It runs each covered finding's check in a scratch worktree, which must fail before her patch and pass after. jstack files covered findings as Ideas for Chiperus and the rest as proposed requirements for the chef.
cast:
  - { id: E, name: Chiperus, look: executive-chef }
  - { id: D, name: Detective Chip, look: session }
  - { id: J, name: jstack, look: audit }
  - { id: S, name: Scratch worktree, look: mac }
  - { id: C, name: Chef, look: chef }
bands:
  - title: "Chiperus asks, jstack starts her"
    layer: 1
    steps:
      - { from: E, to: J, say: Investigate what landed }
      - { from: J, to: D, say: Start her on the landing }
  - title: "She reads, read-only"
    layer: 2
    steps:
      - { from: D, to: J, say: "Read events, trail, fault rows" }
      - { from: J, to: D, say: "Snapshot rows, read-only", reply: true }
      - { from: D, to: D, say: Read code at pinned commit }
      - { from: D, to: D, say: "Name check, write her patch" }
      - { from: D, to: D, say: Mark each covered or proposed }
  - title: "jstack checks her report"
    layer: 3
    steps:
      - { from: D, to: J, say: Patch touches test paths, refused: true }
      - { from: J, to: D, say: "Refused whole, with reasons", reply: true }
      - { from: D, to: J, say: Report with findings, reply: true }
      - { from: J, to: S, say: "Run check, pinned commit" }
      - { from: S, to: J, say: Fails before her patch, reply: true }
      - { from: J, to: S, say: Run again with her patch }
      - { from: S, to: J, say: Passes after her patch, reply: true }
  - title: "jstack files her findings"
    layer: 4
    steps:
      - { from: J, to: J, say: "Covered become Ideas, rest proposals" }
      - { from: J, to: E, say: Ideas on the board, reply: true }
      - { from: J, to: C, say: Proposed requirements, reply: true }
```

## What she ==investigates==

| Category | What to look for |
| --- | --- |
| Architecture | Boundaries that disagree, incorrect assumptions and unnecessary functionality. |
| Performance | Measurable waste, and code that could be simpler and more functional, with fewer side effects, allocations or copies. |
| Tests | Missing behaviour coverage, incorrect assertions and redundant or costly checks. |
| Standards | New violations and older code that no longer meets the current rules. |
| Consolidation | Duplicate languages, conventions or implementation patterns where one will do. |
| Cleanup | Redundant fallbacks, legacy implementations, dead code, unused files and orphaned work. |
| Bug | A demonstrated user-visible failure or broken invariant. |
| Security | A defensive code finding with impact and a proposed mitigation. Keep evidence private. |

She starts with the landed diff and its direct callers. She judges them against the current standards, not style preference. She measures performance on the smallest representative input. A suspicion she cannot prove stays out of the report. She reviews local code only. She never exercises an exploit or probes a live target.

## From a finding to ==work==

Every finding names its category, its impact, its smallest correction, the cards or fault rows it came from, and its evidence. Evidence is a line at the pinned commit, or an event, trail row or fault row. Each piece of evidence says what it shows. Where a finding goes depends on what it breaks.

| The finding breaks | It becomes |
|---|---|
| A requirement the chef already approved, or a [Craft rule](../craft/README.md#code-style) by its ID, shown by a test that fails before her patch and passes after | An Idea that names that requirement or rule. Chiperus turns it into work like any Missing requirement. |
| Nothing already approved, or it can only be observed | A proposed requirement, with its story, *when* and *then*, waiting for the chef. No cook works on it until the chef adds it to the spec and approves its outcome. |

An empty report files no Ideas or proposals. Its plans commit holds only its report record, marked clear. Handing in the same report again files nothing new.

## Repeated ==faults==

A fault is something the chef corrected, or something the [gates](../jstack/architecture.md#review-and-land), a check after landing or a reviewing cook caught. jstack writes a fault row for each source in [the one list of fault sources](architecture.md#reviewing-faults). A failed gate, a review with issues and a red main are examples. jstack writes each row from its record before it appends the event. The chef records a correction with `/fault` in Chiperus's pane. Each row holds its date, where it came from, its cause from a short fixed list, the card, what happened, and the change that removes it. The change is empty until one is filed.

Nothing is fixed one fault at a time, because a fix for each fault hides the cause the faults share. When Detective Chip reviews the log, she gives a cause to each row she can place, and groups the rows. When faults on two or more cards share a cause, and one change would have stopped them all, she files that change to the kitchen. jstack routes it like any finding. A one-off needs nothing. The change goes as high up this list as it can:

1. architecture or data structures
2. a lint rule or a test
3. a hook or a script
4. a line in a skill

A person reading the diff is not on this list. A correction the chef gives twice is filed as a change to the kitchen. It is never kept in a coding agent's memory files. A change to something jstack ships is filed as a proposal for the chef. That change lands in jstack first, so every kitchen gets it. With each fault review, jstack lists a sample of recent landings for the chef to look at closely.

## Build ==levels==

Detective Chip is built in levels. Each level works on its own and is built on the one before. Until Chiperus asks for her, the chef starts a feature investigation with `jstack detective feature MENU`. From her level 3, the chef also starts a fault review with `jstack detective faults`.

| Level | What works | Needs | Requirements |
|---|---|---|---|
| 1. She investigates | The chef starts her in a read-only station at a pinned landing. She reads and measures, and hands in a report. jstack checks the report against that commit and accepts or refuses it whole. | jstack level 4's investigator launch and report check, and Chipolata's managed launch. | [R-DC-1](architecture.md#r-dc-1), [R-DC-2](architecture.md#r-dc-2), [R-DC-9](architecture.md#r-dc-9), [R-DCAPI-1](api-contract.md#r-dcapi-1), [R-DCAPI-2](api-contract.md#r-dcapi-2), [R-DCAPI-3](api-contract.md#r-dcapi-3), [R-DCAPI-4](api-contract.md#r-dcapi-4), [R-JSTK-9](../jstack/later-levels.md#r-jstk-9) |
| 2. Her findings become work | jstack files covered findings as Ideas and the rest as proposals, each once. Her pane shows where each went. The chef adopts or dismisses proposals. Today's `detective-chip.ts`, both `draft` and `publish`, is deleted. In the same level, the shipped skill and its tests move to the new route. The skill asks for a whole investigation with `jstack detective feature MENU`. There is no path for a report prepared elsewhere. The board and the evidence menus stay where they are in the plans, and the Plans writer files into them. | The Plans writer, the approvals and Craft rules to check against, and Chiperus's `/adopt` and `/dismiss` commands. | [R-DC-3](architecture.md#r-dc-3), [R-DC-4](architecture.md#r-dc-4), [R-DC-5](architecture.md#r-dc-5), [R-DC-11](architecture.md#r-dc-11), [R-DC-14](architecture.md#r-dc-14), [R-DC-15](architecture.md#r-dc-15), [R-DC-16](architecture.md#r-dc-16), [R-DCDISP-1](display.md#r-dcdisp-1) |
| 3. She reviews faults | jstack writes fault rows from events and from `/fault`. She gives each row its cause, groups the rows and files kitchen changes. The fault-review playbook and the executive chef skill's dispatch of it are deleted in the same level. So is the red-main playbook's line that says to log a fault, since jstack writes that row. | jstack level 4's fault rows, Chiperus level 3's gate, verdict and hand-in events, and its `/fault` command. | [R-DC-6](architecture.md#r-dc-6), [R-DC-7](architecture.md#r-dc-7), [R-DC-10](architecture.md#r-dc-10), [R-DC-12](architecture.md#r-dc-12), [R-DC-13](architecture.md#r-dc-13) |
| 4. Chiperus sends her | Chiperus asks for her through `send_detective` when a marked menu is finished, and when a fault review falls due on the kitchen's schedule. | Chiperus's level 4, which brings `send_detective` and publishes menus marked `investigate`. Both need jstack level 4. | [R-DC-8](architecture.md#r-dc-8) |
