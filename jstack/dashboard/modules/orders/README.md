---
title: Orders
summary: The board of work. Areas, plans and open issues, with what waits on the chef first.
---
# orders

The board of work. It shows each area of the kitchen with its status, its next step, and its live plans and
open issues. Above them is one list of everything that waits on the chef or is blocked, so the chef sees it first.

## What it shows

- **Waiting on you or blocked.** Items from areas that are not parked. Items waiting on the chef come first,
  then blocked items, then by id. The badge counts this list. The Overview tile reads "Waiting on you".
- **Areas.** Each live area shows its title, prefix, status and next step, then its items. Items waiting on the
  chef or blocked come first, then in progress, open, queued and deferred. Parked areas (status `deferred`,
  `parked`, `done` or `archived`) fold into one `Parked` disclosure at the end. Their items are never raised.
- **Missing.** A file it cannot read is listed by name with the reason. Examples: a README without frontmatter
  or without `prefix`, a plan whose frontmatter does not close, an area with plans but no README. If the plans
  folder itself is missing, the whole page is a Missing state that names it. It never shows an empty board instead.

Plans with status `done` are skipped. A finished plan belongs in history.

Text in a plan title, status or next step shows `backticked` spans as code. Nothing else from markdown is drawn.
Id and Area take only the width they need; the plan and its status share the rest. On a phone each row stacks.

## Sources and the adapter

The module reads only through a `PlansAdapter` (`index.ts`): its `sources`, the `commands` those sources name,
and a pure `read` that turns them into a `Board`. A kitchen builds the module with `orders(adapter)` and
registers `adapter.commands`.

`plans-areas.ts` is the adapter for the `.plans/<area>/` shape that plugin-studio-private uses:

| File | What it reads |
| --- | --- |
| `<dir>/<area>/README.md` | frontmatter `title`, `prefix`, `status`; the first list item under a `Next` heading |
| `<dir>/<area>/plans/*.md` | frontmatter `id`, `title`, `status` (the first 30 lines only) |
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
