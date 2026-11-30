---
title: Orders
summary: The board of work. Plans and open issues as cards in lanes by status, with what waits on the chef first.
---
# orders

The board of work, ported from makersketch's Board tab. Every live plan and open issue is a card in a lane
by its status. Above the lanes is one row of everything that waits on the chef or is blocked, so the chef
sees it first.

## What it shows

- **Area filter.** A chip for each live area with its count, and All areas. A chip's tooltip is the area's
  next step. With an area picked, its prefix, status and next step show under the chips.
- **Waiting on you or blocked.** Cards from areas that are not parked. Cards waiting on the chef come first,
  then blocked cards, then by id. The badge counts this row. Each of these cards is also in its own lane.
- **Lanes.** Each lane has its name and how many cards it holds. In a lane, cards waiting on the chef come
  first, then blocked, then in progress, open, queued and deferred, then by id.
- **A card.** Its id, area, title, what it waits on (an issue's whole state cell, or the plan's status), and
  whether it is a plan or an issue. A plan shows when it was last updated, from its `updated` frontmatter.
  Issues have no date of their own, so their cards show none. A card that waits on the chef is tinted
  apricot with a "Waits on you" pill; a blocked card is rose with a "Blocked" pill.
- **Parked.** Areas with status `deferred`, `parked`, `done` or `archived` fold into one `Parked`
  disclosure under the board. Their items are never raised and are in no lane.
- **Missing.** A file it cannot read is listed by name with the reason. Examples: a README without frontmatter
  or without `prefix`, a plan whose frontmatter does not close, an area with plans but no README. If the plans
  folder itself is missing, the whole page is a Missing state that names it. It never shows an empty board instead.

Plans with status `done` are skipped. A finished plan belongs in history.

Text in a title, state or next step shows `backticked` spans as code. Nothing else from markdown is drawn.

The keyboard: Tab moves between the waiting row, each lane and the parked row (each one's first card is in
the tab order). The arrow keys move between cards: Up and Down along a lane, Left and Right to the next
lane's card at the same height. In a row, every arrow steps along it. Home and End go to the first and last card.

Lanes sit side by side; in a narrow sheet they go two by two, and on a phone they stack.

## Lanes

A lane holds statuses as the adapter writes them, lower case, with a space read as a hyphen. The default:

| Lane | Statuses |
| --- | --- |
| Now | `in-progress`, `fixing` |
| Next | `open` |
| Gated | `gate`, `blocked` |
| Backlog | `queued`, `deferred` |

An item whose status no lane names goes to an `Other` lane, drawn only while it holds something, so no item
is dropped. A kitchen passes its own lanes as `orders(adapter, { lanes })`.

## Overview and history

The tile reads "Waiting on you" with that count, and its `metric` is the number of open orders (every live
card) with their 30-day trend; fewer is better. The module records `orders.open`, `orders.waiting` and
`orders.inProgress` (the first lane's cards) in the display's history. It cannot record work done: a finished
plan or fixed issue leaves `.plans/` for `history.md`.

## Sources and the adapter

The module reads only through a `PlansAdapter` (`index.ts`): its `sources`, the `commands` those sources name,
and a pure `read` that turns them into a `Board`. A kitchen builds the module with `orders(adapter)` and
registers `adapter.commands`. The module adds one source of its own, the `orders.open` history.

`plans-areas.ts` is the adapter for the `.plans/<area>/` shape that plugin-studio-private uses:

| File | What it reads |
| --- | --- |
| `<dir>/<area>/README.md` | frontmatter `title`, `prefix`, `status`; the first list item under a `Next` heading |
| `<dir>/<area>/plans/*.md` | frontmatter `id`, `title`, `status`, `updated` (the first 30 lines only) |
| `<dir>/<area>/issues.md` | the first table with `Id` and `State` columns (`Issue` gives the title) |

It runs two allowlisted commands from the repo root: `find` runs `grep -H --null` on those files, never through a
shell. It refuses a `dir` that is absolute, has `..`, or starts with `-`.

An item waits on the chef when its plan status or issue state matches `waiting`. By default that is a state
starting with `Gate`. An item is blocked when its status or state starts with `blocked`.

## In a kitchen

In the kitchen's `dash.config.ts`, with `"orders"` in the config's `modules`:

```ts
import orders from "./modules/orders";
import plansAreas from "./modules/orders/plans-areas";

// plugin-studio calls its chef "the developer" in issue states, e.g. "Open, the developer confirms scope."
const plans = plansAreas({ dir: ".plans", waiting: /^gate\b|\bthe developer\b/i });
export const modules = [orders(plans) /* , ... */];
export const commands = { ...plans.commands /* , ... */ };
```

## Fixtures

`fixtures/` holds two areas copied from plugin-studio-private's `.plans/` with their bodies cut down: `studio`
(active, one Gate issue and one that waits on the developer) and `rob-suite` (deferred, so parked).
`derive.test.ts` runs the adapter's real commands on them.
