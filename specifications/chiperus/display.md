---
title: Display
summary: The executive chef's pane, where the chef talks to Chiperus. Chipolata's pane, with a kitchen's header, line and questions.
swipe: Display
type: contract
status: partial
availability: The executive chef pane shows kitchen status, questions, reports and host notices.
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
| **Header** | Chiperus, the kitchen's name and its checkout, and whether the kitchen is on or off, from `kitchen_status`. |
| **Chat** | The chef's messages on the right. On the left are Chiperus's replies, questions and reports. The host shows scope questions and blocked-work notices as **Chiperus** messages, once per record. Routine actions go to the decision trail, not the chat. Refusals look like Chipolata's. |
| **Tasks** | What Chiperus is working through now, with the next step bold. |
| **Status strip** | The first row shows what Chiperus is doing (**Ready**, **Working**, **Needs you**) and **Executive chef**. Then it shows how many cooks are working and parked, from `kitchen_status`, with tokens and the usage estimate on the right. The second row shows context used and the model. |
| **Chip** | As in Chipolata's pane. |

```requirements
story: As the chef, I want to see at a glance whether my kitchen is moving, so that I only read on when something needs me.
items:
  - { id: R-CDISP-1, when: "the pane is open", then: "the header says whether the kitchen is on or off, and the status strip shows how many cooks are working and how many are parked", test: the_pane_shows_the_kitchen_s_switch_and_cooks_as_kitchen_status_reports_them }
```

## A ==question==

When Chiperus asks through `ask_chef`, it shows a question card with at least three options. Its preference comes first with the reason, but it is not chosen for the chef. The last option is always **Something else**. The chef answers with an option's number, or in their own words.

```requirements
story: As the chef, I want every question to come ready to answer, so that I decide in seconds and am never handed a blank.
items:
  - { id: R-CDISP-2, when: "Chiperus asks the chef a question", then: "the card holds one question, at least three options with the preferred one first but not chosen, and Something else last", test: a_question_card_offers_three_options_preferred_first_and_something_else_last }
```

## A ==report==

When work is done or blocked, Chiperus reports in this order: pictures first, then what landed and what the chef can see now, then what is unverified, then what waits on the chef. It reports outcomes only, never activity on its own.

```requirements
story: As the chef, I want reports that start with what I can see, so that I know what changed without reading a log.
items:
  - { id: R-CDISP-3, when: "Chiperus reports finished or blocked work", then: "the report lists pictures, then what landed, then what is unverified, then what waits on the chef", test: a_report_is_shown_once_pictures_landed_unverified_then_what_waits_on_the_chef }
```

## ==Commands==

Chipolata's `/read`, `/ls`, `/search`, `/status`, `/auth`, `/help` and `/quit` work the same here. Plain text goes to Chiperus. While a question card waits for an answer, slash commands still work without answering it.

The chef switches the kitchen with `jstack kitchen off` or `jstack kitchen on`, not in the pane.
