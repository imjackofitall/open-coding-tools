---
title: Display
summary: The executive chef's pane, where the chef talks to Chiperus. Chipolata's pane, with a kitchen's header, line and questions.
swipe: Display
type: contract
status: specified
availability: Specified, not built. In Dog Pen this pane is a kitchen's Chat.
order: 42
related:
  - README.md
  - architecture.md
  - api-contract.md
  - ../chipolata/display.md
  - ../dog-pen/screens.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==pane==

[Chiperus](README.md) uses [Chipolata's pane](../chipolata/display.md): the same header, chat, composer, status strip and Chip, the same keys and the same colours. Only the parts below differ. In [Dog Pen](../dog-pen/screens.md#kitchen-chat) the pane is the kitchen's Chat.

| Part | What it shows |
|---|---|
| **Header** | Chiperus, the kitchen's name and its checkout, and whether the kitchen is on or off. |
| **Chat** | Your messages on the right. On the left: Chiperus's replies, its questions and reports, and one line for each thing it did, such as **Opened** `STU-20-S1`, **Landed** `STU-20-S1`, **Reclaimed** `STU-13-S2` or `PS-7` **to Ready**. Refusals look like Chipolata's. |
| **Tasks** | What Chiperus is working through now, with the next step bold. |
| **Status strip** | First row: what Chiperus is doing (**Ready**, **Working**, **Needs you**), **Executive chef**, then how many cooks are working and parked, with tokens and the usage estimate on the right. Second row: context used and the model. |
| **Chip** | As in Chipolata's pane. |

```requirements
story: As the chef, I want to see at a glance whether my kitchen is moving, so that I only read on when something needs me.
items:
  - { id: R-CDISP-1, when: "the pane is open", then: "the header says whether the kitchen is on or off, and the status strip shows how many cooks are working and how many are parked", test: the_pane_says_the_kitchen_is_on_and_none_parked_as_level_1_defaults_and_counts_working_cooks }
```

## A ==question==

When Chiperus needs something only the chef can decide, it asks in a question card. One question at a time, with at least three researched options. Its preference comes first with the reason, but is not chosen for you. The last option is always **Something else**. You answer with an option's number, or in your own words.

```requirements
story: As the chef, I want every question to come ready to answer, so that I decide in seconds and am never handed a blank.
items:
  - { id: R-CDISP-2, when: "Chiperus asks the chef a question", then: "the card holds one question, at least three options with the preferred one first but not chosen, and Something else last", test: a_question_card_offers_three_options_preferred_first_and_something_else_last }
```

## A ==report==

When work is done or blocked, Chiperus reports in this order: pictures first, then what landed and what you can see now, then what is unverified, then what waits on you. It never reports activity on its own, only outcomes.

```requirements
story: As the chef, I want reports that start with what I can see, so that I know what changed without reading a log.
items:
  - { id: R-CDISP-3, when: "Chiperus reports finished or blocked work", then: "the report lists pictures, then what landed, then what is unverified, then what waits on the chef", test: a_report_is_shown_pictures_landed_unverified_then_what_waits_on_the_chef_whatever_order_it_was_written_in }
```

## ==Commands==

Chipolata's `/read`, `/ls`, `/search`, `/status`, `/auth`, `/help` and `/quit` work the same here. Chiperus adds four.

| Input | Result |
|---|---|
| `/line` | Show the line check: one row per [station](../jstack/architecture.md#station-leases), with its cook, commits, heartbeat, to-dos and spend. |
| `/trail [CARD]` | Show the [decision trail](../../jstack/trail/README.md), newest first, for one card or all of them. |
| `/kitchen off`; `/kitchen on` | Switch the kitchen off or on. macOS asks for the chef's key, and the switch is signed with it. |
| `/fault TEXT` | Record a correction the chef just gave as a fault row, for [Detective Chip's](../detective-chip/README.md#repeated-faults) fault review. The chef may pick its cause from the fixed list, or leave it for the fault review. |
| `/adopt P-ID R-ID` | Mark one of [Detective Chip's proposals](../detective-chip/architecture.md#proposed-requirements) adopted by a requirement already in the spec. |
| `/dismiss P-ID` | Dismiss one of her proposals. |

Plain text goes to Chiperus, as with Chipolata. `/line` and `/trail` authorise nothing; `/kitchen` and `/fault` are the chef's own actions, never the model's.
