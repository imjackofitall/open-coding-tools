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

## Its part of the ==lifecycle==

You take part in [the lifecycle](../lifecycle/README.md) in three places. You approve outcomes and decide proposed requirements in Chiperus's pane, which Play Pen shows as Kitchen Chat. You sign look checks on the kitchen display's Verify page, which Play Pen does not show yet. jstack keeps every record, and Play Pen holds no approval of its own.

```sequence
title: Your part of the cycle, through Play Pen
desc: Chiperus asks for your approval in Kitchen Chat, and you sign the outcome and grant to jstack. While the kitchen works, the Board shows jstack's lanes and Chiperus reports in Chat. Chiperus asks you to sign the MLP. Its look check waits on the kitchen display's Verify page, where you sign it to jstack. Chiperus tells you the outcome is met. Detective Chip's proposed requirements then come to you to decide.
cast:
  - { id: C, name: Chef, look: chef }
  - { id: P, name: Play Pen, look: screen }
  - { id: V, name: Verify page, look: board }
  - { id: E, name: Chiperus, look: executive-chef }
  - { id: J, name: jstack, look: audit }
bands:
  - title: "1. The chef approves the outcome"
    layer: 1
    steps:
      - { from: E, to: P, say: Approval request in Kitchen Chat }
      - { from: C, to: J, say: Signed outcome and grant }
  - title: "2 to 6. The kitchen works without you"
    layer: 2
    steps:
      - { from: J, to: P, say: Lanes and cards for the Board, reply: true }
      - { from: E, to: P, say: Reports in Kitchen Chat }
  - title: "7. The chef signs the MLP"
    layer: 3
    steps:
      - { from: E, to: P, say: Sign-off question in Kitchen Chat }
      - { from: J, to: V, say: The MLP look check waits, reply: true }
      - { from: C, to: J, say: "Signed look check: keep it" }
      - { from: E, to: C, say: Outcome met, reply: true }
  - title: "8. Detective Chip starts the next turn"
    layer: 4
    steps:
      - { from: J, to: C, say: Proposed requirements, reply: true }
```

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
