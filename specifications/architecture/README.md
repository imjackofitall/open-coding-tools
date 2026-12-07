---
title: Architecture
summary: How Dog Pen, Chipwarden, Chiperus, Chipolata and jstack fit together, and who talks to whom.
swipe: Architecture
type: overview
order: 10
related:
  - ../README.md
  - ../detective-chip/README.md
  - ../dog-pen/README.md
  - ../dog-pen/screens.md
  - ../jstack/README.md
updated: "2026-12-07"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## How the ==parts== fit

{% drawing "dog-pen-architecture.svg" %}

The [specifications](../README.md) say what each part owns. After a large feature lands, [Detective Chip](../detective-chip/README.md) investigates it and files what it finds: Ideas for Chiperus, or proposed requirements for the chef.

## Three terminal coding ==agents==

At the core, Chipwarden, Chiperus and Chipolata are all terminal coding agents. Each wraps a model in a native app, gives it a fixed set of tools, and checks every tool call against its grant. They differ in three bounds: their scope, who they talk to, and what they may approve.

| Who | Role | Scope | Talks to | May approve |
|---|---|---|---|---|
| [Chipolata](../chipolata/README.md) | Cook | One slice | Nobody; it hands in to Chiperus | A verdict on a candidate it did not write, when it is the reviewing cook. |
| [Chiperus](../chiperus/README.md) | Executive chef | One kitchen | Its cooks | Nothing. It opens another cook to review each candidate, then asks jstack to land the ones that pass. |
| [Chipwarden](../chipwarden/README.md) | Outer-loop supervisor | Every kitchen | Each kitchen's Chiperus | Nothing. It sets what comes first. |

Each talks only to the level it looks after: Chipwarden to each Chiperus, and Chiperus to its cooks. Chipwarden never talks to a cook: to move a cook between kitchens, it tells one Chiperus to free it and another to take it. Chipwarden also reads every kitchen's records through jstack, so it can see drift for itself rather than take an executive chef's word for it.

You can talk to any of them at any time, through its Chat in [Dog Pen](../dog-pen/README.md).

Only the chef approves outcomes and grants, and only the chef publishes.

Only Chipolata is built as a native app today. Chiperus runs as the [executive chef skill](../../jstack/executive-chef/SKILL.md) inside an agent harness, and Chipwarden is not built yet.

## The Dog Pen ==app==

The [Dog Pen specification](../dog-pen/README.md) describes the complete native app and its process supervision. [Try the full desktop prototype](../dog-pen/screens.md#the-prototype) or see [every screen sketched](../dog-pen/screens.md).

## Who ==cleans== up a worktree

{% drawing "dog-pen-cleanup.svg" %}

Chipwarden, Chiperus and cooks never clean up a worktree. The [station recovery contract](../jstack/architecture.md#station-recovery) says what is kept, removed or reported.
