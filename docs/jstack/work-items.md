---
title: Work items
nav: Work items
summary: You write the spec. The executive chef turns it into a menu and cards, runs the work and shows you the results.
order: 2.5
dog: sitting
---

You write the **spec**: what part of your project must do. The executive chef turns it into the work. It compares the spec with the code and the cards, writes a **menu** for each outcome, and fills it with **cards** for whatever is missing. You approve what the spec should achieve and what the work may touch, once. You never write a menu or a card, and never approve one.

## From your spec to finished work

```sequence
title: From your spec to finished work
desc: You write the spec. The executive chef finds the missing work and writes the menu and cards. You approve the outcome and the checkout grant once. The executive chef splits the cards into slices, briefs the cooks, lands the work that passes and shows you the results.
cast:
  - { id: Y, name: You, look: chef }
  - { id: E, name: Executive chef, look: executive-chef }
  - { id: K, name: Cooks, look: cook }
bands:
  - title: You write the spec
    layer: 1
    steps:
      - { from: Y, to: E, say: The spec changes }
      - { from: E, to: Y, say: The outcome and what it touches, reply: true }
  - title: You give the go-ahead once
    layer: 2
    steps:
      - { from: Y, to: E, say: Approve the outcome and grant }
  - title: The kitchen runs the work
    layer: 3
    steps:
      - { from: E, to: E, say: Write the menu and cards }
      - { from: E, to: K, say: Brief each slice }
      - { from: K, to: E, say: Hand in the work, reply: true }
      - { from: E, to: E, say: Land what passes }
  - title: You see the result
    layer: 4
    steps:
      - { from: E, to: Y, say: Results and checks, reply: true }
```

Your approval covers the outcome at that version of the spec, and the locations, branches and actions the work may use. A changed requirement needs its outcome approved again; unchanged ones keep their approval. A spec edit alone never starts work.

## See it before you approve

When a spec needs more than words to judge, the executive chef brings one of these before you approve the outcome.

| What you need to judge | Route | What the agent brings |
|---|---|---|
| Does this feel right to use? | Plating test | A working prototype you can click at real window sizes |
| Do the rules work in the cases we care about? | Walkthrough | A step-by-step diagram with the people and systems involved |
| Is this possible, and what's the risk? | Test kitchen | A research note that answers the open question, then the revised spec |

Use more than one route when it helps. A new screen with new rules can need both a prototype and a walkthrough.

## How the work is split

A **menu** is how the kitchen writes the plan down: the cards that deliver one outcome. A **card** is one result on a menu, with its own checks. A **slice** is one cook's part of a card, built at its own station. Slices that serve the same result stay on the same card.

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

A cook hands in finished work. [The gates and a reviewing cook check it](/jstack/executive-chef/#gates-and-review) before the executive chef lands it. The menu moves to Doing when its first card starts and to Done when its last card is done. If the work turns up a choice that changes what the spec should achieve, the agent brings that choice back to you, not a queue of cards to manage.

The executive chef shows you [the results](/jstack/dashboard/#results) against the checks and updates the relevant docs to explain how the finished work behaves.

## What's in a menu

The executive chef keeps each menu's Markdown and rendered HTML together in `.plans/menus/`, both named `ID-shortname`, for example `MBT001-faster-scripts.md` and `MBT001-faster-scripts.html`. It can show a menu on your screen with `jstack doc show .plans/menus/MBT001-faster-scripts.md`.

Each menu has a short, unique ID, such as `MBT001`: `M` for menu, two letters for the topic, then three digits. Cards have stable IDs such as `BT-3`, and slices such as `BT-3-S1`. All three keep their IDs when the work is reworded or reordered. Wherever a menu names a model, it includes its effort, or `unrecorded`.

| Section | What it says |
|---|---|
| Header | The title and one-line summary, then the status, menu ID and author. Details holds the lifecycle and revision history. |
| In one paragraph | What changes and why, from the spec |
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
| Requirements doc | Spec | What you write: what part of the project must do. |
| Epic | Menu | How the kitchen writes the plan down: the cards for one outcome. |
| Story | Card | One result on a menu, with its own checks. |
| Sub-task | Slice | One cook's part of a card. |
| Acceptance criteria | Checks | What proves the work meets the outcome. The agent chooses them; you refine them. |
| Workflow statuses | Lanes | Ideas, Ready, Doing, Review and Done. |

All kitchens use these same types. See [The board](/jstack/board/) for how cards and lanes are tracked.
