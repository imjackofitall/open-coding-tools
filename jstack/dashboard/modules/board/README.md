---
title: Board
summary: The human's workbench. Ideas become cards, cards are shaped, and only cards a human marks Ready go to agents.
---
# board

Agents guide, humans decide. The board is where the human does the thinking: ideas, plans, what done means,
and sign-off. Every card is one markdown file, `<dir>/<area>/cards/<ID>.md`, in the format `core/cards` sets
out. This module only lays the cards out and posts the human's changes; the reader, the rules and the writes
are `core/cards`'.

## What it shows

- **Six lanes.** Idea, Shaping, Ready, Doing, Review, Done, each with its count. In a lane the card changed
  last is on top. Done shows its newest 8 until you ask for all.
- **A card.** Its ID, area, size, title, what the agents are doing in one plain line ("claude is on it. 1 to
  check.", "codex says it's done. 2 to check."), and how many of its checks you have passed. A card back for
  review, or with a suggestion open, is tinted: it waits on you. The badge counts those cards.
- **An open card.** Your words, as you wrote them. Done when: each check, how it is checked (a command, or
  you look), the agent's claim with its evidence, and your verdict. Suggestions to accept or reject. The log.

## What you do

| Key | What it does |
|---|---|
| `n` | Adds an idea: a title, then your words (Enter goes from one to the other, Cmd+Enter adds it). |
| Enter | Opens the card. Escape closes it. |
| `[` `]` | Moves the card a lane left or right, on the board or in an open card. |
| Arrows, Home, End | Move between cards. |

Or drag a card to any lane. In an open card: edit your words, add a check, set the size (S, M or L), or split
the card in two. A split divides your words between this card and a new one in the same area; the new card
starts in Shaping (Idea if this one is an idea), and both logs say so. The checks stay with this card.

The rules are `core/cards`', and a refused move says why: a card goes to Ready only with at least one check,
and to Done only when you have passed every check. You pass or fail a check on the Verify page. Removing a
check needs the owner token, so the board does not offer it.

The open card is in the address (`#board/PS-12`): a link opens it, and Back closes it.

## Wiring

```ts
import { board } from "./modules/board";
const workbench = board({ dir: ".plans", chef: config.chef });
// modules: [..., workbench.module]; commands: { ...workbench.commands }  (`cards`, shared with verify)
```

Every write from the page acts as `chef`. Agents never write through the page: they use `jstack card`.
