---
title: Detective Chip
summary: A terminal coding agent that does the investigator's job. She looks over finished work and repeated faults, read-only, and turns what she can prove into work or a proposed requirement.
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

Detective Chip is [Chipolata](../chipolata/README.md) run in its investigator mode. A kitchen's [Chiperus](../chiperus/README.md) asks for her, and jstack starts her in a read-only station pinned to one landed commit. She proves what she finds from the code at that commit, hands in one report, and stops. She never edits code, never talks to a cook, and approves nothing. The [architecture](architecture.md) covers how she runs and where her findings go.

She has two jobs:

1. **After a feature lands**, when Chiperus marked its menu for investigation, she investigates the finished work against the [Craft](../craft/README.md) rules and the kitchen's specs at that commit.
2. **Every so often**, she reviews the kitchen's fault log, groups faults by cause, and files the change that stops a shared cause coming back.

## What she ==investigates==

| Category | What to look for |
| --- | --- |
| Architecture | Boundaries that disagree, incorrect assumptions and unnecessary functionality. |
| Performance | Measurable waste and simpler functional code: fewer side effects, allocations or copies. |
| Tests | Missing behaviour coverage, incorrect assertions and redundant or costly checks. |
| Standards | New violations and older code that no longer meets the current rules. |
| Consolidation | Duplicate languages, conventions or implementation patterns where one will do. |
| Cleanup | Redundant fallbacks, legacy implementations, dead code, unused files and orphaned work. |
| Bug | A demonstrated user-visible failure or broken invariant. |
| Security | A defensive code finding with impact and a proposed mitigation. Keep evidence private. |

She starts with the landed diff and its direct callers, and compares with current standards, not style preference. She measures performance on the smallest representative input. A suspicion she cannot prove stays out of the report. She reviews local code only: she never exercises an exploit or probes a live target.

## From a finding to ==work==

Every finding names its category, impact, smallest correction, the cards or fault rows it came from, and evidence: a line at the pinned commit, or an event, trail row or fault row, and what it shows. Where it goes depends on what it breaks.

| The finding breaks | It becomes |
|---|---|
| A requirement the chef already approved, or a [Craft rule](../craft/README.md#code-style) by its ID, shown by a test that fails before her patch and passes after | An Idea that names that requirement or rule. Chiperus turns it into work like any Missing requirement. |
| Nothing already approved, or it can only be observed | A proposed requirement, with its story, *when* and *then*, waiting for the chef. Nothing is worked until the chef adds it to the spec and approves its outcome. |

An empty report is recorded as clear and files nothing. Handing in the same report again files nothing new.

## Repeated ==faults==

A fault is something the chef corrected, or the [gates](../jstack/architecture.md#review-and-land) or a reviewing cook caught. jstack writes a fault row for each failed gate, review with issues and refused hand-in, and the chef records a correction with `/fault` in Chiperus's pane. Each row has its date, where it came from, its cause from a short fixed list, the card, what happened, and the change that removes it, empty until one is filed.

Nothing is fixed one fault at a time, because a fix per fault hides the cause they share. When Detective Chip reviews the log, she gives each row its cause and groups them. When a cause shows up on two or more cards, she files one change to the kitchen, routed like any finding. A one-off needs nothing. The change goes as high up this list as it can:

1. architecture or data structures
2. a lint rule or a test
3. a hook or a script
4. a line in a skill

A person reading the diff is not a rung. A correction the chef gives twice becomes a rule in the kitchen, never agent memory. A change to something jstack ships is filed as a proposal for the chef, because it lands in jstack first, so every kitchen gets it. She also lists a sample of landed hand-ins for the chef to look at closely.

## Build ==levels==

Detective Chip is built in levels. Each level works on its own and is built on the one before. Until Chiperus asks for her, the chef starts a feature investigation with `jstack detective feature MENU`, and from level 3 a fault review with `jstack detective faults`.

| Level | What works | Needs | Requirements |
|---|---|---|---|
| 1. She investigates | The chef starts her in a read-only station at a pinned landing. She reads and measures, and hands in a report that jstack checks against that commit and refuses or accepts whole. | jstack level 3's investigator launch and report check, and Chipolata's managed launch. | [R-DC-1](architecture.md#r-dc-1), [R-DC-2](architecture.md#r-dc-2), [R-DC-9](architecture.md#r-dc-9), [R-DCAPI-1](api-contract.md#r-dcapi-1), [R-DCAPI-2](api-contract.md#r-dcapi-2), [R-DCAPI-3](api-contract.md#r-dcapi-3), [R-DCAPI-4](api-contract.md#r-dcapi-4), [R-JSTK-9](../jstack/api-contract.md#r-jstk-9) |
| 2. Her findings become work | jstack files covered findings as Ideas and the rest as proposals, once, and her pane shows where each went. The chef adopts or dismisses proposals. Only the publication route of today's `detective-chip.ts`, which writes Ideas straight to the board, is deleted. The board and the evidence menus stay where they are in the plans, and the Plans writer files into them. | The Plans writer, the approvals and Craft rules to check against, and Chiperus's `/adopt` and `/dismiss` commands. | [R-DC-3](architecture.md#r-dc-3), [R-DC-4](architecture.md#r-dc-4), [R-DC-5](architecture.md#r-dc-5), [R-DC-11](architecture.md#r-dc-11), [R-DCDISP-1](display.md#r-dcdisp-1) |
| 3. She reviews faults | jstack writes fault rows from events and from `/fault`, and she gives each its cause, groups them and files kitchen changes. | jstack level 4's fault rows, Chiperus level 3's gate, verdict and hand-in events, and its `/fault` command. | [R-DC-6](architecture.md#r-dc-6), [R-DC-7](architecture.md#r-dc-7), [R-DC-10](architecture.md#r-dc-10), [R-DC-12](architecture.md#r-dc-12) |
| 4. Chiperus sends her | Chiperus asks for her through `send_detective`, when a marked menu is finished and on the kitchen's fault-review schedule. | Chiperus level 4, which publishes menus marked `investigate`. | [R-DC-8](architecture.md#r-dc-8) |
