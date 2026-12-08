---
title: Architecture
summary: How Play Pen, Chipwarden, Chiperus, Chipolata and jstack fit together, and who talks to whom.
swipe: Architecture
type: overview
order: 10
related:
  - ../README.md
  - ../detective-chip/README.md
  - ../play-pen/README.md
  - ../play-pen/screens.md
  - ../jstack/README.md
updated: "2026-12-07"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## How the ==parts== fit

{% drawing "play-pen-architecture.svg" %}

The [specifications](../README.md) say what each part owns. The [lifecycle](../lifecycle/README.md) shows how work moves through the parts over time. After a large feature lands, [Detective Chip](../detective-chip/README.md) investigates it and files what it finds: Ideas for Chiperus, or proposed requirements for the chef.

## Three terminal coding ==agents==

At the core, Chipwarden, Chiperus and Chipolata are all terminal coding agents. Each wraps a model in a native app, gives it a fixed set of tools, and checks every tool call against its grant. They differ in three bounds: their scope, who they talk to, and what they may approve.

| Who | Role | Scope | Talks to | May approve |
|---|---|---|---|---|
| [Chipolata](../chipolata/README.md) | Cook | One slice | Nobody; it hands in to Chiperus | A verdict on a candidate it did not write, when it is the reviewing cook. |
| [Chiperus](../chiperus/README.md) | Executive chef | One kitchen | Its cooks | Nothing. It opens another cook to review each candidate, then asks jstack to land the ones that pass. |
| [Chipwarden](../chipwarden/README.md) | Outer-loop supervisor | Every kitchen | Each kitchen's Chiperus | Nothing. It sets what comes first. |

Each talks only to the level it looks after: Chipwarden to each Chiperus, and Chiperus to its cooks. Chipwarden never talks to a cook: to move a cook between kitchens, it tells one Chiperus to free it and another to take it. Chipwarden also reads every kitchen's records through jstack, so it can see drift for itself rather than take an executive chef's word for it.

You can talk to any of them at any time, through its Chat in [Play Pen](../play-pen/README.md).

Only the chef approves outcomes and grants, and only the chef publishes.

Only Chipolata is built as a native app today. Chiperus runs as the [executive chef skill](../../jstack/executive-chef/SKILL.md) inside an agent harness, and Chipwarden is not built yet.

## The Play Pen ==app==

The [Play Pen specification](../play-pen/README.md) describes the complete native app and its process supervision. [Try the full desktop prototype](../play-pen/screens.md#the-prototype) or see [every screen sketched](../play-pen/screens.md).

## Who ==cleans== up a worktree

{% drawing "play-pen-cleanup.svg" %}

Chipwarden, Chiperus and cooks never clean up a worktree. The [station recovery contract](../jstack/architecture.md#station-recovery) says what is kept, removed or reported.
