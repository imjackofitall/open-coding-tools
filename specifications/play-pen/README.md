---
title: Play Pen
summary: The macOS app for directing coding agents across projects, from each kitchen's plan to the cook doing the work.
swipe: Play Pen
type: overview
status: partial
availability: Native process supervision exists.
order: 20
related:
  - screens.md
  - ../chipwarden/README.md
  - ../chiperus/README.md
  - ../chipolata/README.md
  - ../detective-chip/README.md
  - ../jstack/README.md
  - ../prep/README.md
  - ../dashboard/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==app==

Play Pen is the chef's macOS app for directing coding agents across projects. It opens on Chipwarden's Overview, which shows whether each kitchen's executive chef is working to its plan. From there you open any kitchen, its board, or the cook working a slice, without looking up an ID or switching to a terminal.

## Where things ==live==

| In the sidebar | What it shows |
|---|---|
| **Chipwarden** · Overview and Chat | Every kitchen's plan, its executive chef's state and its cooks. Chat is a terminal to [Chipwarden](../chipwarden/README.md). |
| **A kitchen** · Overview and Chat | That kitchen's plan, its [Chiperus](../chiperus/README.md) state and cooks. Chat is a terminal to Chiperus. |
| **A kitchen** · Board | The kitchen's menus, cards and slices as Kanban, a list, or a dependency map. |
| **A kitchen** · Cooks | Each [Chipolata](../chipolata/README.md) cook by its slice. A cook's Overview shows its brief, activity, changes and station; its Chat is a terminal to that cook. |

You switch a kitchen on or off from its card on the Overview. [Play Pen screens](screens.md) has a working prototype of every screen.

## What it ==does not== do

Play Pen shows the existing roles and records. It is not a second scheduler, approval store, board, verifier or release tool. [jstack](../jstack/README.md) keeps the records, and the [kitchen display](../dashboard/README.md) remains a separate way to see them.
