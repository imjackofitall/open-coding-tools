---
title: Overview
summary: What needs the chef now, the kitchen's key numbers and trends, then every other module's tile.
---

# Overview

The chef's first glance, readable from across the room. Top to bottom:

1. **Needs you now**: each module whose tile is `bad` (a red check, a failed read, a stuck agent), then each
   with a badge showing or a `warn` tile (questions waiting, a count). Each group keeps the sidebar order.
   Nothing waiting: one quiet line, "Nothing needs you."
2. **Key numbers**: one `Kpi` per tile that carries a `metric`, with its trend, in sidebar order. After a
   module's metric come any of its extra numbers named in `options.kpis` that it records (by default DORA's
   lead time, change failure rate and time to restore; deploys a week is DORA's own tile metric).
3. **Commits a day**: one bar per day of the last 14, from the history of `git.commitsToday`.
4. **Agents**: one stacked bar of `agents.working`, `idle`, `needsYou`, `stuck` and `failed`, live.
   Beside it, **orders in progress** over 14 days, from `orders.inProgress`, once there are two days of it.
5. **Everything else**: every module not shown above, as a compact tile. A module with no `metric`
   always lands here or in Needs you now. A module with no `tile` shows "no tile".

A part with nothing to say is left out, so an empty kitchen is short and calm. Every part links to its
module (`#<id>`), so Tab and Enter reach any module, as do the keys 1 to 9 and 0. The Overview's own badge
counts Needs you now. A module whose `derive` throws shows as failed and names itself. With no other
module, it shows Missing and names `dash.config.ts`.

Requirement OVERVIEW-1 is in `index.ts`; `derive.test.ts` and `view.test.tsx` check it.

## Sources

It reads only what other modules' `tile`, `badge` and `record` return, never their sections, plus:

- `history`: `{ kind: "history", keys, days: 14 }` for the commit, work in progress and extra KPI keys.
- `now`: the clock, to cut the history into local days.

The contract gives a module no way to read another module's tile: `derive` gets only its own sources.
So this module is a function, `overview(modules, options?)`. It takes each other module's sources under its
own names (`<id>\0<name>`), runs that module's `derive`, and keeps its `tile`, `badge` and `record`. The
sampler reads a source once per tick however many modules use it, so this adds derives, not reads. It
ticks at the fastest module's tick, at most once a second.

### How the daily numbers are made

For each local day of the last 14 the Overview takes the last point that day. A day with no point is left
out, never drawn as zero (the display was off, so nobody knows). Today is the module's live `record` value,
since the history may not hold it yet. `git.commitsToday` must count commits made today, so the last value
of a day is that day's total. A module's own `metric.trend` is drawn as it comes, cut to 48 points.

## Adapter

None. `dash init` wires it. By hand, in the kitchen's `dash.config.ts`, after its other modules, passing them all:

```ts
import { overview } from "./modules/overview";

const others = [machine /* , orders, ci, cooks, … */];
export const modules = [overview(others), ...others];
```

and list `"overview"` first in the config's `modules`, so key 1 opens it.

A kitchen whose modules record other keys passes its own `options` (`DEFAULTS` in `index.ts` is the shape):
`kpis` (key to label, unit and which way is good), `commits`, `wip` and `agents`.
