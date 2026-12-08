---
title: Display
summary: Chipwarden's pane, where the chef talks to it about every kitchen. Chipolata's pane, with a machine's header, kitchens and order.
swipe: Display
type: contract
status: specified
availability: Specified, not built. In Play Pen this pane is Chipwarden's Chat; the Overview reads the kitchens' records directly.
order: 32
related:
  - README.md
  - architecture.md
  - api-contract.md
  - ../chiperus/display.md
  - ../play-pen/screens.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==pane==

[Chipwarden](README.md) uses [Chipolata's pane](../chipolata/display.md), with the same keys and colours, and Chiperus's [question cards and reports](../chiperus/display.md#a-question). Only the parts below differ. In [Play Pen](../play-pen/screens.md#chipwarden-chat) the pane is Chipwarden's Chat.

| Part | What it shows |
|---|---|
| **Header** | Chipwarden, and how many kitchens are on, off and unreadable. |
| **Chat** | Your messages on the right. On the left: Chipwarden's replies, questions and reports, and one line for each thing it did, such as **Directed** `studio`, **Answered** `studio` or **Limits** set. |
| **Status strip** | First row: what Chipwarden is doing (**Ready**, **Working**, **Needs you**), **Outer-loop supervisor**, then live cooks across this account's kitchens against the machine limit, such as `5 of 6`. Second row: context used and the model. |

A live cook is working when its heartbeat is under 10 minutes old, and quiet when it isn't. A parked cook is one Chiperus stopped at a safe point. Its process has stopped, and it still holds its card and station. Live cooks count against the limits. Parked ones don't.

```requirements
story: As the chef, I want to see at a glance how the whole machine is doing, so that I only open a kitchen when something needs me.
items:
  - { id: R-CWDISP-1, when: "the pane is open", then: "the header counts kitchens on, off and unreadable from the bindings and switch records, and the status strip shows live cooks across every kitchen against the machine's limit", status: planned }
```

## ==Commands==

Chipolata's `/status`, `/auth`, `/help` and `/quit` work the same here. Quitting leaves the cook limits Chipwarden last wrote in force. Chipwarden adds four.

| Level | Input | Result |
|---|---|---|
| 1 | `/kitchens` | One row per kitchen: on or off, working, quiet and parked cooks, its cook limit, any missing settings, and when its records were last read in full. |
| 1 | `/order KITCHEN …` | Set the kitchens' order, most important first. This is the chef's own setting; the model cannot change it. |
| 2 | `/kitchen NAME off`; `/kitchen NAME on` | Switch a kitchen, as in [Chiperus's pane](../chiperus/display.md#commands). macOS asks for the chef's key. |
| 2 | `/drift [KITCHEN]` | The drift signs for one kitchen or all, with their evidence and, from level 3, any open direction. |

```requirements
story: As the chef, I want to know when a kitchen can't be read, so that silence never looks like a kitchen doing fine.
items:
  - { id: R-CWDISP-2, when: "a kitchen's records can't be read, or haven't been read in full for 30 minutes", then: "/kitchens and /drift show it as unreadable or stale with the reason, never as having no drift", status: planned }
```

A kitchen is stale when its records haven't been read in full for 30 minutes.

```requirements
story: As the chef, I want the pane's counts to mean one thing, so that a quiet cook is never mistaken for a stopped one.
items:
  - { id: R-CWDISP-3, when: "a cook's process is running but its heartbeat is over 10 minutes old", then: "it counts as quiet and live, never as stopped, in the pane and against the limits", status: planned }
  - { id: R-CWDISP-4, when: "the chef runs /kitchen off or on and approves the macOS prompt", then: "jstack writes the switch signed with the chef's key and appends a kitchen event, and the model cannot run the command", status: planned }
```
