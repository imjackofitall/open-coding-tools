---
title: Overview
summary: Every module's tile and badge, what needs the chef first.
---

# Overview

The chef's first glance. One tile per other enabled module, grouped and sorted:

1. **Needs you now**: the module's tile is `bad` (a red check, a failed read, a stuck cook).
2. **Waiting on you**: its badge shows (questions waiting, a count) or its tile is `warn`.
3. **Fine**: the rest.

Each group keeps the kitchen's sidebar order. Each tile links to its module (`#<id>`), so Tab and Enter
reach any module, as do the keys 1 to 9 and 0. The Overview's own badge counts the first two groups.
A module with no `tile` shows "no tile"; a module whose `derive` throws shows as failed and names itself.
With no other module, it shows Missing and names `dash.config.ts`.

Requirement OVERVIEW-1 is in `index.ts`; `derive.test.ts` checks it.

## Sources

None of its own. It reads only what other modules' `tile` and `badge` return, never their sections.

The contract gives a module no way to read another module's tile: `derive` gets only its own sources.
So this module is a function, `overview(modules)`. It takes each other module's sources under its own
names (`<id>\0<name>`), runs that module's `derive`, and keeps its `tile` and `badge`. The sampler reads a
source once per tick however many modules use it, so this adds derives, not reads. It ticks at the
fastest module's tick, at most once a second.

## Adapter

None. `dash init` wires it. By hand, in the kitchen's `dash.config.ts`, after its other modules, passing them all:

```ts
import { overview } from "./modules/overview";

const others = [machine /* , orders, ci, cooks, … */];
export const modules = [overview(others), ...others];
```

and list `"overview"` first in the config's `modules`, so key 1 opens it.
