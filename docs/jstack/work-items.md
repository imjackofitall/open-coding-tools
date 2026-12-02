---
title: Work items
swipe: items
nav: Work items
summary: Every piece of work in a kitchen is one of three work item types, a menu, a card or a slice, each inside the one above it. This page says what each is, where ideas come from, and how a big feature goes from your first words to done.
order: 2.5
dog: sitting
---

```doc-meta
author: { by: Executive chef, model: anthropic/claude-opus-5-5, effort: high }
written: "2026-12-02 14:05"
```

## In one ==paragraph==

Every piece of work starts as an idea in the Ideas lane, wherever it came from. An idea that fits one card goes the
way cards always have. An idea too big for one card becomes a **menu**: it gets a **spec sheet**, a page you read
until you understand every point, and you approve it by moving it to Ready. Then the executive chef splits it into
cards, each card into slices, and cooks build the slices. The menu follows its cards across the board and is done
when its last card is.

## The three ==types==

| Type | What it is | Who decides | Lives in |
|---|---|---|---|
| **Menu** | A big feature: more than one thing you'd sign off on its own. It always has a spec sheet. | You, alone, decide whether it's built | An idea card, with its spec sheet beside it |
| **Card** | One piece of work you sign off on its own, with its checks. | You approve it and sign it off | One file on the board, in its area |
| **Slice** | One cook's part of a card, built at its own station. | The executive chef splits the card, a cook builds the slice, tasters check it | Inside its card, never a card of its own |

A slice's finished work is a **plate**, handed in at **the pass** and tasted before it lands, as
[How work moves](/jstack/executive-chef/) explains. A plate isn't a work item: it's what a slice produces.

Menus are new, and jstack has no command for them yet. For now a menu is an idea card with its spec sheet rendered by
`jstack doc` beside it, and the executive chef splits it into cards by hand.

```mermaid
flowchart TD
  accTitle: How the work item types nest
  accDescr: One of your goals sits above everything. A menu serves a goal and holds cards. Each card holds slices. Each slice produces a plate, which is tasted and then lands.
  G[One of your goals] --> M[Menu, with its spec sheet]
  M --> C1[Card]
  M --> C2[Card]
  C1 --> S1[Slice]
  C1 --> S2[Slice]
  S1 --> P[Plate: tasted, then lands]
```

Your goals sit above every menu, but they aren't work items: nothing on the board tracks them. A menu says which goal
it serves.

## Where ideas ==come from==

Every idea arrives in the Ideas lane, whoever had it. Nothing is built from an idea until it's in Ready.

| From | How it reaches the Ideas lane |
|---|---|
| You | You say it. The executive chef writes it up as an idea card in your words, marked as yours. |
| The executive chef | It proposes the card itself: why and what, its slices, a priority, a size and the checks it researched. |
| A cook | It proposes one from its station with `jstack card propose`, for the executive chef to refine. |
| The sous chef | When the same fault keeps coming back in the fault log, it proposes the change that stops it. |
| Outside the kitchen | Bug reports, issues and chat. The executive chef writes each up as an idea card and says where it came from. |

A card moves to Ready when you approve it, or when the executive chef moves it once its checks are complete, which
shows in your History with an Undo. **A menu moves to Ready only when you move it.** It's too big to approve on your
behalf.

## When an idea ==becomes== a menu

An idea becomes a menu when it holds more than one thing you'd sign off on its own. The test is yours, not a size:
if you'd want to see one part land and say yes before the next part starts, they're separate cards, and the idea is
a menu.

The plan that stops the executive chef writing scripts is a menu. It holds six cards: the chef tool, the sealed
launcher, chef commands that only the chef tool can run, the read-only chef, the scripts cheatsheet in every agent's
instructions, and deleting the old scratch scripts. Each lands and gets your yes on its own.

## From your words to ==done==

```sequence
title: A menu from your first words to done
desc: Ideas, in mint. You say what you want. The executive chef writes it up as an idea in your words, adds a spec sheet, and the board shows it to you to read. Ready, in sky. You move it to Ready, and the executive chef splits it into cards. Doing, in lilac. The executive chef briefs a cook for each slice, and the cook hands its plate in at the pass. Review and Done, in apricot. The executive chef moves each card to Review, you move it to Done, and when the last card is done, so is the menu.
cast:
  - { id: Y, name: You, look: chef }
  - { id: E, name: Executive chef, look: executive-chef }
  - { id: B, name: Board, look: board }
  - { id: K, name: Cook, look: cook }
bands:
  - title: "Ideas: written down, then read"
    layer: 1
    steps:
      - { from: Y, to: E, say: "no scripts, ever" }
      - { from: E, to: B, say: idea in your words }
      - { from: E, to: B, say: spec sheet on it }
      - { from: B, to: Y, say: read until clear, reply: true }
  - title: "Ready: you approve it"
    layer: 2
    steps:
      - { from: Y, to: B, say: move to Ready }
      - { from: E, to: B, say: split into cards }
  - title: "Doing: cooks build the slices"
    layer: 3
    steps:
      - { from: E, to: K, say: brief for a slice }
      - { from: K, to: E, say: plate at the pass, reply: true }
  - title: "Review and Done: you sign off"
    layer: 4
    steps:
      - { from: E, to: B, say: card to Review }
      - { from: Y, to: B, say: card to Done }
      - { from: B, to: Y, say: "last card done, menu done", reply: true }
```

Each band is one stretch of the board's lanes. A grey dotted arrow is an answer. Nothing is built until you move the
menu to Ready, and the menu is done only when its last card is.

## Three ==routes== for a menu

The kind of change decides what you see before you approve it. The route is picked while the menu is still an idea.

| Kind of change | Route | Before you move it to Ready, you see |
|---|---|---|
| Something you'll look at: a screen, a page, a layout | **Plating test** | A working prototype you can click, at real window sizes, on its spec sheet |
| How the system behaves: who can do what, what stops what | **Walkthrough** | Diagrams that show it: the layers, and each try step by step with the cast |
| Something nobody knows how to do yet | **Test kitchen** | A research note with what's known to work and what isn't, then the spec sheet |

A menu can take more than one route. A new screen with new rules behind it gets a plating test and a walkthrough.

## What a spec sheet ==holds==

Every spec sheet has the same sections, in the same order, so you always know where to look.

| Section | What it says |
|---|---|
| Header | Its stage in the lanes, who wrote it, when, and what changed each time it was revised |
| In one paragraph | The whole thing, short enough to read first |
| The problem | What goes wrong today, with real examples |
| The design | How it works, with the route's prototype or diagrams |
| What changes for you | What you'll see and do differently |
| Changeover | The steps, in order, and what changes in the same step |
| How we'll know it works | The tests, each one something that can fail |
| What this doesn't cover | Anything it leaves alone, so nobody assumes it's handled |
| What we're deliberately not building yet | Each thing left out, and why |

<div class="tone-good">

| Every spec sheet | For example |
|---|---|
| Says only what's true now, or says plainly that it's true after the change | "Today the chef can run bash. After this, `jstack chef` starts it without bash." |
| Names what does each thing | "The launcher takes bash away", never "once sealed" |
| Uses plain words, and explains any it can't avoid | "Your Mac refuses the save, like a locked USB stick" |
| Draws each part as what it is | The cast's characters in a sequence, not five identical boxes |
| Colours only what means something | A red arrow for a refused request, a heading swiped in its layer's colour |
| Takes every picture from the component library | A `layers` or `sequence` block, never a hand-drawn `<svg>` |
| Puts paired things in a table | Each thing left out beside why it's left out |

</div>

<div class="tone-bad">

| Never in a spec sheet | Do this instead |
|---|---|
| A developer appendix | Put what you need to know in the section it belongs to, or leave it for the card |
| Links to cards | Name what the work does |
| Links to old reviews | Say what changed, in the header's history |
| A claim that's only true after the change, written as if it's true now | Say "after this" |
| Words that add nothing, like "plainly" or "simply" | Cut them |

</div>

## In Jira's ==terms==

If you've used Jira, this is the same idea with fewer levels.

| Jira's term | What it means | Here |
|---|---|---|
| Work item types (issue types) | The kinds of work item there are | Menu, card and slice |
| Work item hierarchy (issue hierarchy) | The parent and child levels, such as Initiative, Epic, Story, Sub-task. Jira now calls its top levels "Plans" hierarchy levels | Goal, menu, card, slice. Goals aren't tracked as work items |
| Work breakdown structure | The project management term for splitting work into a hierarchy of deliverables | Splitting a menu into cards, and a card into slices |
| Issue type scheme | The set of types a Jira project is allowed to use | The same three in every kitchen. No kitchen picks its own |
| Taxonomy | The informal word for designing the whole set: types, hierarchy, labels | This page |

## ==Names== to settle

Menus, spec sheets and the three routes are new, and their names aren't settled yet. Each has a kitchen name first and
alternates after it. Card, slice, plate, the pass and the lanes are already settled.

| Proposed | Alternates | Why this one |
|---|---|---|
| Menu | Course, Big idea, Epic | A menu is a set of dishes that launch together |
| Spec sheet | Plan, Menu plan | A kitchen's spec sheet is the exact build of a dish. "Recipe" is taken: it's the glossary's word for a pstack playbook. "Brief" is taken too: it's what a cook is opened with |
| Plating test | Prototype first, Mock plate | Chefs plate a new dish to see it before it goes on the menu |
| Walkthrough | Diagram first, Run-through | The kitchen walks through service before the doors open |
| Test kitchen | Research first, R&D | Where a kitchen tries what it hasn't cooked before |
