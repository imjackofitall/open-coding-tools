---
title: Display
summary: The executive chef's pane, where the chef talks to Chiperus. Chipolata's pane, with a kitchen's header, line and questions.
swipe: Display
type: contract
status: specified
availability: Specified, not built. In Play Pen this pane is a kitchen's Chat.
order: 42
related:
  - README.md
  - architecture.md
  - api-contract.md
  - ../chipolata/display.md
  - ../play-pen/screens.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==pane==

[Chiperus](README.md) uses [Chipolata's pane](../chipolata/display.md): the same header, chat, composer, status strip and Chip, the same keys and the same colours. Only the parts below differ. In [Play Pen](../play-pen/screens.md#kitchen-chat) the pane is the kitchen's Chat.

| Part | What it shows |
|---|---|
| **Header** | Chiperus, the kitchen's name and its checkout, and whether the kitchen is on or off, from `kitchen_status`. At jstack level 1 it always shows off, because nothing can start there. |
| **Chat** | The chef's messages on the right. On the left are Chiperus's replies, its questions and reports, and one line for each thing it did, such as **Opened** `STU-20-S1`, **Landed** `STU-20-S1`, **Reclaimed** `STU-13-S2` or `PS-7` **to Ready**. Refusals look like Chipolata's. |
| **Tasks** | What Chiperus is working through now, with the next step bold. |
| **Status strip** | The first row shows what Chiperus is doing (**Ready**, **Working**, **Needs you**) and **Executive chef**. Then it shows how many cooks are working and parked, from `kitchen_status`, with tokens and the usage estimate on the right. The second row shows context used and the model. |
| **Chip** | As in Chipolata's pane. |

The three pane checks on this page, R-CDISP-1 to R-CDISP-3, prove the pane. They are not evidence for the freeze of levels 1 to 3, as jstack's [overview](../jstack/README.md#after-the-freeze) sets out.

```requirements
story: As the chef, I want to see at a glance whether my kitchen is moving, so that I only read on when something needs me.
items:
  - { id: R-CDISP-1, when: "the pane is open", then: "the header says whether the kitchen is on or off, and the status strip shows how many cooks are working and how many are parked", status: planned }
```

## A ==question==

When Chiperus needs something only the chef can decide, it asks in a question card. It asks one question at a time, with at least three researched options. Its preference comes first with the reason, but it is not chosen for the chef. The last option is always **Something else**. The chef answers with an option's number, or in their own words.

```requirements
story: As the chef, I want every question to come ready to answer, so that I decide in seconds and am never handed a blank.
items:
  - { id: R-CDISP-2, when: "Chiperus asks the chef a question", then: "the card holds one question, at least three options with the preferred one first but not chosen, and Something else last", status: planned }
```

## A ==report==

When work is done or blocked, Chiperus reports in this order: pictures first, then what landed and what the chef can see now, then what is unverified, then what waits on the chef. It reports outcomes only, never activity on its own.

```requirements
story: As the chef, I want reports that start with what I can see, so that I know what changed without reading a log.
items:
  - { id: R-CDISP-3, when: "Chiperus reports finished or blocked work", then: "the report lists pictures, then what landed, then what is unverified, then what waits on the chef", status: planned }
```

## ==Commands==

Chipolata's `/read`, `/ls`, `/search`, `/status`, `/auth`, `/help` and `/quit` work the same here. Chiperus adds six. Each arrives with the jstack level that brings its route. Before that level, the pane refuses the command with jstack's code `level`, names the level, and writes nothing.

| Input | Result |
|---|---|
| `/line` | From jstack level 2. Show the line check from `line_check`, one row per [station](../jstack/architecture.md#station-leases), with its cook, commits, heartbeat, to-dos and spend. |
| `/trail [CARD]` | Show the [decision trail](../../jstack/trail/README.md), from `read_trail`, newest first, for one card or all of them. |
| `/kitchen off`, `/kitchen on` | From jstack level 2. Switch the kitchen off or on. macOS asks for the chef's key, and the switch is signed with it. |
| `/fault TEXT` | From jstack level 4. Record a correction the chef just gave as a fault row, for [Detective Chip's](../detective-chip/README.md#repeated-faults) fault review. The chef may pick its cause from the fixed list, or leave it for the fault review. |
| `/adopt P-ID R-ID` | From jstack level 4. Mark one of [Detective Chip's proposals](../detective-chip/architecture.md#proposed-requirements) adopted by a requirement already in the spec. |
| `/dismiss P-ID` | From jstack level 4. Dismiss one of her proposals. |

Plain text goes to Chiperus, as with Chipolata. `/line` and `/trail` authorise nothing. `/kitchen` and `/fault` are the chef's own actions, never the model's.
