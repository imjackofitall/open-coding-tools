---
title: Work items
nav: Work items
summary: jstack splits work the way Jira does, with kitchen names. An epic is a menu, a story is a card and a sub-task is a slice.
order: 2.5
dog: sitting
---

## Jira and jstack

| In Jira | In jstack | What it is |
|---|---|---|
| Initiative | Goal | One of your goals. The board doesn't track goals. |
| Epic | Menu | A big feature, split into cards. |
| Epic's spec page | Spec sheet | The page you read and approve before a menu is built. |
| Story | Card | One piece of work you sign off on its own. |
| Sub-task | Slice | One cook's part of a card. |
| Acceptance criteria | Checks | What proves a card is done. |
| Workflow statuses | Lanes | Ideas, Ready, Doing, Review and Done. |

Every kitchen uses these same types. A kitchen can't add its own.

```mermaid
flowchart TB
  accTitle: A menu holds cards, and a card holds slices
  accDescr: One of your goals, in blue, points to a menu. The menu holds two cards. The first card holds two slices and the second holds one. The slices are tan because a cook builds each one. Each slice makes a plate, in teal because a taster checks it.
  G([Goal])
  subgraph M[Menu]
    subgraph C1[Card]
      S1[Slice] --> P1[Plate]
      S2[Slice] --> P2[Plate]
    end
    subgraph C2[Card]
      S3[Slice] --> P3[Plate]
    end
  end
  G --> M
  class G chef
  class S1,S2,S3 cook
  class P1,P2,P3 check
```

Blue is yours. Tan is a cook's work. Teal is checked work. A plate is a slice's finished work, and a taster checks it
before it lands. [How work moves](/jstack/executive-chef/) covers plates.

## Menu

A menu is an idea too big for one card. If you'd want one part to land before the next part starts, the parts are
separate cards, and the idea is a menu.

A menu always has a spec sheet. It stays in Ideas until you've read the spec sheet and understand every point. You
move it to Ready yourself. The executive chef can't.

Then the executive chef splits it into cards with `jstack card split`. The menu is in Doing when its first card
starts. It's in Done when its last card is done.

## Card

A card is one file on the board. It holds its words, its checks and its slices. You approve a card into Ready and
move it to Done. The executive chef can move a card to Ready once its checks are complete, and that move shows in your
History with an Undo. [The board](/jstack/board/) covers cards in full.

## Slice

A slice is one cook's part of a card. The cook builds it at its own station. A slice is never a card of its own.

## Where ideas come from

Every idea starts in the Ideas lane.

| Who has it | How it gets to Ideas |
|---|---|
| You | You say it. The executive chef writes the card in your words and marks it as yours. |
| The executive chef | It writes the card with its slices, priority, size and checks. |
| A cook | It runs `jstack card propose` from its station. The executive chef refines the card. |
| The sous chef | It proposes a fix when the same fault keeps coming back. |
| Someone outside | The executive chef turns a bug report, issue or chat message into a card and says where it came from. |

## How a menu gets built

```sequence
title: How a menu gets built
desc: In Ideas, in mint, you say what you want. The executive chef writes it as an idea in your words and adds a spec sheet, and you read it until it's clear. In Ready, in sky, you move it to Ready and the executive chef splits it into cards. In Doing, in lilac, the executive chef briefs a cook for each slice and the cook hands its plate in. In Review and Done, in apricot, the executive chef moves each card to Review, you move it to Done, and the menu is done when its last card is.
cast:
  - { id: Y, name: You, look: chef }
  - { id: E, name: Executive chef, look: executive-chef }
  - { id: B, name: Board, look: board }
  - { id: K, name: Cook, look: cook }
bands:
  - title: "Ideas"
    layer: 1
    steps:
      - { from: Y, to: E, say: what you want }
      - { from: E, to: B, say: idea in your words }
      - { from: E, to: B, say: spec sheet }
      - { from: B, to: Y, say: read until clear, reply: true }
  - title: "Ready"
    layer: 2
    steps:
      - { from: Y, to: B, say: move to Ready }
      - { from: E, to: B, say: split into cards }
  - title: "Doing"
    layer: 3
    steps:
      - { from: E, to: K, say: brief for a slice }
      - { from: K, to: E, say: plate, reply: true }
  - title: "Review and Done"
    layer: 4
    steps:
      - { from: E, to: B, say: card to Review }
      - { from: Y, to: B, say: card to Done }
      - { from: B, to: Y, say: last card done, reply: true }
```

Each band is a lane. A grey dotted arrow is an answer.

## Three routes

A menu's route sets what you see before you approve it. The executive chef picks the route while the menu is in Ideas.

| The menu changes | Route | You see first |
|---|---|---|
| Something you look at, such as a screen or a layout | Plating test | A working prototype you can click, at real window sizes |
| How the system behaves, such as who can do what | Walkthrough | Diagrams of each step, drawn with the cast |
| Something nobody has done before | Test kitchen | A research note, then the spec sheet |

A menu can take two routes. A new screen with new rules behind it gets a plating test and a walkthrough.

## Spec sheet

Every spec sheet has the same sections in the same order. `jstack doc show` puts it on your canvas.

| Section | What it says |
|---|---|
| Header | Its lane, who wrote it, when, and what changed in each revision |
| In one paragraph | The whole menu, short enough to read first |
| The problem | What goes wrong today, with real examples |
| The design | How it works, with the route's prototype or diagrams |
| What changes for you | What you'll see and do differently |
| Changeover | The steps in order |
| How we'll know it works | Tests that can fail |
| What this doesn't cover | What it leaves alone |
| What we're deliberately not building yet | Each thing left out, and why |

<div class="tone-good">

| A spec sheet does this | Example |
|---|---|
| Says what's true today, and marks what's true only after the change | "Today the chef can run bash. After this, `jstack chef` starts it without bash." |
| Names what does each thing | "The launcher removes bash." Never "once sealed". |
| Explains each technical word it uses | "Your Mac refuses the save, like a locked USB stick." |
| Draws each part as what it is | A sequence with the cast's characters, not five identical boxes |
| Uses colour only where it means something | A red arrow for a refused request |
| Takes every picture from the component library | A `layers` or `sequence` block |
| Puts paired facts in a table | Each thing left out, next to why |

</div>

<div class="tone-bad">

| A spec sheet never has | Instead |
|---|---|
| A developer appendix | Put each fact in the section it belongs to |
| Links to cards | Name what the work does |
| Links to old reviews | Say what changed in the header's history |
| Words like "plainly" or "simply" | Cut them |

</div>
