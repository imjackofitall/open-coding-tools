---
title: Verify
summary: Acceptance items waiting for your verdict, newest claims first, each with the agent's evidence. y passes, x fails.
---
# verify

Agents claim, you verify. One list of every acceptance item on the cards (`core/cards`) that has no pass
from you yet. Each shows the criterion in your words, how to check it, and the agent's claim with its
evidence. Pick one and give your verdict.

## What it shows

- **Waiting for your verdict** first: items an agent has claimed that you have not judged, newest claim
  first, and `look` items on a card in Review, since only you can check those by eye.
- **With an agent** after them, quieter: items on a Ready, Doing or Review card with no claim yet, or that
  you failed. You can still pass or fail one; you decide.
- **An item.** The card's id, title, area and status; the criterion; for a `command` item the command to
  run, for a `look` item "Check this by eye" and where; the claim (who, pass or fail, when, its note); and
  your last fail with its note.
- **Evidence.** The picked item opens its evidence inline. A file in the repo shows its last 40 lines, or
  the picture itself if it is an image (up to 3 MB). A commit (7 to 40 hex digits, `commit:` optional)
  shows `git show --stat`. A web link opens in its own tab, and an image link shows inline. A file outside
  the repo is never read.
- **Filters.** Area and card. `#verify/PS-12` opens on one card's items, so the board can link here.

Cards in Idea or Shaping are left out unless an agent has claimed one of their items: their acceptance is
still being written.

## Keys

`j` and `k` (or the arrows) move. `y` passes the picked item. `x` asks for a one-line note, then Enter
fails it and Esc cancels. After a verdict the next item is picked. The buttons do the same by mouse.

A verdict is the `verify` write from `core/cards/writes`, given as the kitchen's chef, with the card's
`updated` as the page saw it: if the card changed since, the write re-reads it once, and otherwise says
why it was not saved.

## Overview and history

The tile reads "Waiting for your verdict" with that count, and its `metric` is the same count with its
30-day trend; fewer is better. The badge shows it too. The module records `verify.waiting`.

## Writes

Every write from `core/cards/writes` (`cardWrites`), and `evidence`: not a change, it reads a claim's
evidence for the page (`evidence-read.ts`) and hands it back as text. None needs the owner token.

## In a kitchen

In the kitchen's `dash.config.ts`, with `"verify"` in the config's `modules`:

```ts
import verify from "./modules/verify";

const checks = verify({ chef: config.chef, dir: ".plans" });
export const modules = [overview(others), ...others]; // others includes checks.module
export const commands = { ...checks.commands /* , ... */ };
```

The `cards` command is the same one the board registers, so the sampler reads the cards once a tick.
