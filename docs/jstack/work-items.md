---
title: Work items
nav: Work items
summary: Every piece of work in a kitchen is one of three work item types, a menu, a card or a slice, each inside the one above it. What each is, where ideas come from, and how a big feature goes from your first words to done.
order: 2.5
dog: sitting
---

Every piece of work in a kitchen is a work item, and there are three types. A **card** is one piece of work you sign
off on its own. A **slice** is one cook's part of a card. A **menu** is a big feature, too big for one card: it has a
**spec sheet** you read before you approve it, and it splits into cards.

## The three types

| Type | What it is | Who decides | Lives in |
|---|---|---|---|
| **Menu** | A big feature: more than one thing you'd sign off on its own. It always has a spec sheet. | You, and only you, approve it | An idea card on the board, with its spec sheet beside it |
| **Card** | One piece of work you sign off on its own, with its checks. | You approve it and sign it off | One file on the board, in its area |
| **Slice** | One cook's part of a card, built at its own station. | The executive chef splits the card, a cook builds the slice, tasters check it | Inside its card, never a card of its own |

A slice's finished work is a **plate**, handed in at **the pass** and tasted before it lands, as
[How work moves](/jstack/executive-chef/) explains. A plate isn't a work item: it's what a slice produces.

```mermaid
flowchart TB
  accTitle: Each work item type inside the one above it
  accDescr: One of your goals, in blue because it's yours, points to a menu: a big feature with its spec sheet. Inside the menu are two cards, each one something you sign off. Inside the first card are two slices and inside the second card one slice, each in tan because one cook builds it. Each slice gives a plate, in teal because it's tasted before it lands.
  G([One of your goals])
  subgraph M[Menu: a big feature, with its spec sheet]
    subgraph C1[Card: you sign it off]
      S1[Slice: one cook] --> P1[Plate: tasted]
      S2[Slice: one cook] --> P2[Plate: tasted]
    end
    subgraph C2[Card: you sign it off]
      S3[Slice: one cook] --> P3[Plate: tasted]
    end
  end
  G --> M
  class G chef
  class S1,S2,S3 cook
  class P1,P2,P3 check
```

Each box sits inside the one above it. Blue is yours, tan is a cook's work and teal is checked work, as on every
diagram in these docs.

Your goals sit above every menu, but they aren't work items: nothing on the board tracks them. A menu's spec sheet
says which goal it serves.

## Where ideas come from

Every idea arrives in the Ideas lane, whoever had it. Nothing is built from an idea until it's in Ready.

| From | How it reaches the Ideas lane |
|---|---|
| You | You say it. The executive chef writes it up as an idea card in your words, marked as yours. |
| The executive chef | It proposes the card itself: why and what, its slices, a priority, a size and the checks it researched. |
| A cook | It proposes one from its station with `jstack card propose`, for the executive chef to refine. |
| The sous chef | When the same fault keeps coming back in the fault log, it proposes the change that stops it. |
| Outside the kitchen | Bug reports, issues and chat. The executive chef writes each up as an idea card and says where it came from. |

A card moves to Ready when you approve it, or when the executive chef moves it once its checks are complete, which
shows in your History with an Undo. A menu moves to Ready only when you move it.

## When an idea is a menu

An idea is a menu when it holds more than one thing you'd sign off on its own. The test is yours, not a size: if
you'd want to see one part land and say yes before the next part starts, they're separate cards, and the idea is a
menu. A new screen on the kitchen display, the data behind it and a gate that checks the data are three cards, so
together they're a menu.

## A menu from your words to done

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
      - { from: Y, to: E, say: what you want }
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

Each band is one stretch of the board's lanes. A grey dotted arrow is an answer.

The menu stays in Ideas while the executive chef fixes its spec sheet until you understand every point. Moving it to
Ready is your approval of the spec sheet. The executive chef then splits it into cards with `jstack card split`, and
each card goes Doing, Review and Done as any card does. The menu is in Doing once its first card starts, and Done
when its last card is.

## Three routes for a menu

The kind of change decides what you see before you approve it. The route is picked while the menu is still an idea.

| Kind of change | Route | Before you move it to Ready, you see |
|---|---|---|
| Something you'll look at: a screen, a page, a layout | **Plating test** | A working prototype you can click, at real window sizes, on its spec sheet |
| How the system behaves: who can do what, what stops what | **Walkthrough** | Diagrams that show it: the layers, and each try step by step with the cast |
| Something nobody knows how to do yet | **Test kitchen** | A research note with what's known to work and what isn't, then the spec sheet |

A menu can take more than one route. A new screen with new rules behind it gets a plating test and a walkthrough.

## What a spec sheet holds

Every spec sheet has the same sections, in the same order, so you always know where to look. `jstack doc show`
renders it in the docs' look and puts it on your canvas.

| Section | What it says |
|---|---|
| Header | Its lane, who wrote it, when, and what changed each time it was revised |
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
| Says only what's true now, or says it's true only after the change | "Today the chef can run bash. After this, `jstack chef` starts it without bash." |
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

## In Jira's terms

If you've used Jira, this is the same idea with fewer levels.

| Jira's term | What it means | Here |
|---|---|---|
| Work item types (issue types) | The kinds of work item there are | Menu, card and slice |
| Work item hierarchy (issue hierarchy) | The parent and child levels, such as Initiative, Epic, Story, Sub-task. Jira now calls its top levels "Plans" hierarchy levels | Goal, menu, card, slice. A menu is an epic, a card a story, a slice a sub-task |
| Work breakdown structure | The project management term for splitting work into a hierarchy of deliverables | Splitting a menu into cards, and a card into slices |
| Issue type scheme | The set of types a Jira project is allowed to use | The same three in every kitchen. No kitchen picks its own |
| Taxonomy | The informal word for designing the whole set: types, hierarchy, labels | This page |
