---
title: Work items
nav: Work items
summary: You shape and approve a menu with the executive chef. The agent splits it up, runs the work and shows you the results.
order: 2.5
dog: sitting
---

A **menu** is where you work with the executive chef. You bring what you want to change. Together you refine
what should happen, what to leave alone and how you'll know it worked. You approve the menu; the agent works
out how to deliver it.

## Shape the menu together

Start with a problem, an idea or a sketch. The agent can also bring you a suggestion from a cook, the sous
chef or a bug report. Work it through in the menu doc: try an option, ask what it would change, and revise
the doc as you decide.

The menu stays in Ideas while you're shaping it. When the outcome, scope and checks are clear to you, move
it to Ready. Only you can give that go-ahead. You don't need to write the cards or approve them one at a time.

```sequence
title: From your menu to finished work
desc: You bring an idea. The executive chef brings options, and you refine the menu together. You approve the menu. The executive chef splits it into cards, briefs the cooks, lands the work that passes its checks and shows you the results.
cast:
  - { id: Y, name: You, look: chef }
  - { id: E, name: Executive chef, look: executive-chef }
  - { id: K, name: Cooks, look: cook }
bands:
  - title: Shape it together
    layer: 1
    steps:
      - { from: Y, to: E, say: What I want }
      - { from: E, to: Y, say: Draft and options, reply: true }
      - { from: Y, to: E, say: Revise the menu }
  - title: You give the go-ahead
    layer: 2
    steps:
      - { from: Y, to: E, say: Approve the menu }
  - title: The agent runs the work
    layer: 3
    steps:
      - { from: E, to: E, say: Split into cards }
      - { from: E, to: K, say: Brief each slice }
      - { from: K, to: E, say: Hand in the work, reply: true }
      - { from: E, to: E, say: Land what passes }
  - title: You see the result
    layer: 4
    steps:
      - { from: E, to: Y, say: Results and checks, reply: true }
```

## See what you're approving

The executive chef picks a route based on what you need to learn before you approve the menu.

| What you need to judge | Route | What the agent brings |
|---|---|---|
| Does this feel right to use? | Plating test | A working prototype you can click at real window sizes |
| Do the rules work in the cases we care about? | Walkthrough | A step-by-step diagram with the people and systems involved |
| Is this possible, and what's the risk? | Test kitchen | A research note that answers the open question, then the revised design |

Use more than one route when it helps. A new screen with new rules can need both a prototype and a walkthrough.

## How the agent splits the work

After you approve the menu, the executive chef turns it into cards. A **card** is a piece of the menu with
its own result and checks. A **slice** is one cook's part of a card, built at its own station. Slices that
serve the same result stay on the same card.

```mermaid
flowchart TB
  accTitle: How the agent splits a Results menu
  accDescr: The menu Find past results splits into two cards, Search by title and Filter by date. Search by title has slices for matching titles and building the search box. Filter by date has a slice for adding the date picker.
  M["Menu: Find past results"] --> S["Card: Search by title"]
  M --> F["Card: Filter by date"]
  S --> A["Slice: Match titles"]
  S --> B["Slice: Build search box"]
  F --> C["Slice: Add date picker"]
  class M chef
  class A,B,C cook
```

A cook hands in finished work as a **plate**. [Tasters check it](/jstack/executive-chef/#the-tastings) before
the executive chef lands it. The menu moves to Doing when its first card starts and to Done when its last
card is done. If the work turns up a choice that changes the menu, the agent brings that choice back to you,
not a queue of cards to manage.

The executive chef shows you [the results](/jstack/dashboard/#results) against the checks you agreed on and
updates the relevant docs to explain how the finished work behaves.

## What's in the menu doc

The executive chef can put the doc on your canvas with `jstack doc show <file.md>`. Use the Sketchbook
layout: one highlighted word per heading, diagrams where they explain the design, and tables for paired
facts or decisions. Keep these sections in order so you can find what you need without rereading the doc.

Give each plan a short, unique `key`, such as `M-01`. Keep it when the title or file name changes.
Whenever you name a model, include its effort. If the setting isn't known, say `unrecorded`.

| Section | What it says |
|---|---|
| Header | A title, one-line summary and quiet status line showing who it's for and who wrote it. Open Details for the plan key, lifecycle and revision history. |
| In one paragraph | What you want to change and why |
| The problem | What goes wrong today, with real examples |
| The design | How it will work, with the prototype, walkthrough or research that informed it |
| What changes for you | What you'll see and do differently |
| Changeover | How you get from the old way to the new one |
| How we'll know it works | Checks that can fail if the outcome isn't met |
| What this doesn't cover | What stays as it is |
| What we're deliberately not building yet | What's deferred and why |

## If you know Jira

| In Jira | In jstack | What it is |
|---|---|---|
| Initiative | Goal | A bigger aim. The board doesn't track goals. |
| Epic | Menu | The work you shape and approve with the executive chef. |
| Story | Card | A result the agent delivers and checks within a menu. |
| Sub-task | Slice | One cook's part of a card. |
| Acceptance criteria | Checks | What proves the work meets the outcome. |
| Workflow statuses | Lanes | Ideas, Ready, Doing, Review and Done. |

All kitchens use these same types. See [The board](/jstack/board/) for how cards and lanes are tracked.
