---
title: jstack
nav: Overview
summary: The abstract kitchen. jstack is the interface every repo's Michelin kitchen is built from, and its source of truth is this site. A kitchen copies jstack's files and adds its own knives, map and dashboard modules behind the interface. What one kitchen sharpens moves back into jstack, so every kitchen in the restaurant group gets it.
order: 0
---

jstack takes [pstack](/pstack/)'s way of working and turns it into an interface: a fixed set of parts, verbs and rules that any repo can implement. The words are Lauren Tan's. A kitchen is not a factory: it keeps the volume and adds craft, and the chef's name stays on every plate.

## From one kitchen to a group

Built up one step at a time. First, a single kitchen:

```mermaid
flowchart TB
  Chef[The chef] -->|the order| EC[Executive chef]
  EC -->|a brief per slice| Cooks[Cooks at stations]
```

Then the plate comes back through tasting before the chef sees it:

```mermaid
flowchart TB
  Chef[The chef] -->|the order| EC[Executive chef]
  EC -->|a brief per slice| Cooks[Cooks at stations]
  Cooks -->|the plate| Lanes[Verification lanes]
  Lanes -->|passed plates| Chef
```

Then the restaurant group: every kitchen is built from jstack, and feeds what it learns back:

```mermaid
flowchart LR
  J[jstack: the interface] -->|copied into| K1[Kitchen one]
  J -->|copied into| K2[Kitchen two]
  K1 -->|sharpened knives| J
  K2 -->|sharpened knives| J
```

## The kitchen's words

| Lauren's word | In jstack |
|---|---|
| Michelin kitchen | one repo's kitchen, built from jstack; it runs on an orchestrator and agent harnesses, and is neither |
| The pass | the orchestrator: opens, wakes and shows the cooks, such as nodeterm or Grok Bot |
| The cook's kit | the agent harness a cook runs in, such as Claude Code, Codex or omp |
| Chef | the human: sets the intent and the standard, tastes, owns the result |
| Executive chef | the coordinator agent: splits the order, briefs cooks, checks plates, cooks nothing itself |
| Cooks | worker agents, one slice each, each at its own prepared station (a worktree with a lease) |
| Knives | skills, small CLIs and verification tools. "With a dull knife everything takes a long time" |
| The chef's own knives | the chef's personal skills, carried into every kitchen |
| Kitchen layout and prep | the codebase, its types, lint rules and invariants: the narrow, correct path |
| Orders from the floor | the outer loop: the kitchen's board, issues and plans |
| Hands and eyes | the verification skill: launch, drive and observe the real app |
| The map | the Feature Map: every feature, how a user reaches it, how to drive it, its traps |
| Tasting | the chef sampling finished work, on the kitchen display and in the morning report |
| Sous chef | Lauren's gardener: keeps the fault log, groups faults by cause and changes the kitchen |
| Restaurant group | several kitchens at once, each with its own executive chef |
| Trust ladder | each rung is a tool that lets cooks prove their own work |
| Meat proxy | the chef carrying results between tools by hand. Every kitchen removes this first |

## The pages

| Page | What it holds |
|---|---|
| [Orchestrator and agent harness](/jstack/orchestrator/) | the two layers under every kitchen, and what jstack asks of each |
| [The interface](/jstack/interface/) | what a kitchen must provide: layout and prep, knives, the kitchen rules, gates, budgets |
| [Where cooking happens](/jstack/where-to-cook/) | sandboxes, build servers on your own machines, when to use the cloud, how a plate reaches main, CI local and remote |
| [Executive chef and cooks](/jstack/executive-chef/) | the loop, the verification lanes, and statecharts of a plate's life and a station |
| [The sous chef](/jstack/sous-chef/) | the fault log, the order for changing the kitchen, the trust ladder |
| [Diagrams of state](/jstack/diagrams/) | Lauren's rules for showing application and architecture state |
| [The kitchen display](/jstack/dashboard/) | the chef's view of the kitchen, its dashboard: one core, modules, speed budgets |
| [Building a kitchen](/jstack/adopting/) | how a repo builds from jstack, and how kitchens improve it |

jstack replaced the older planning and review skills in this repo. They are archived in their simplest form in `archive/`.
