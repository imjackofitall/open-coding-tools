---
title: Trail
summary: Every decision the kitchen made, grouped by order, newest first: what was decided, why, on what evidence, and how it went.
---
# trail

The decision trail: one row per decision the executive chef or a cook records, as `jstack/trail/trail.ts`
appends it. It reads every `.tsv` under the kitchen's trail folder and changes nothing.

## What it shows

- **One table per order.** An order is a trail file, named by its path under the folder without `.tsv`
  (`kitchen-and-team.tsv` is `kitchen-and-team`). The order with the newest decision comes first, and each
  order's rows newest first; at the same second the later line comes first (TRAILS-1).
- **Each row** as written: when, phase, decision, why, evidence and result. `ISSUES` and `BLOCKED` are drawn
  strong; `PASS` and any other result plain. Escapes come undone, and the cells keep tabs and line breaks, so a
  tab or line break in a value shows as one (TRAILS-3). A row has no slice field: its decision names the slice.
- **Problems.** A file without the trail header, or a row without all six fields, shows as Missing naming the
  file and line, never dropped (TRAILS-1). No trail in `kitchen.config`, a trail path outside the repo, or a
  folder find cannot read shows as Missing, naming `kitchen.config` or the folder (TRAILS-2).

The tile reads "Decisions" with the number of rows, warn when a file has a problem. The badge counts problems.
`dash trail` prints one row per decision: order, time, phase, result and decision.

## Source

`[paths.shared] trail` in the kitchen's `kitchen.config`, a folder relative to the repo root, read through
`core/config.ts`. One allowlisted command, `trail`, run from the repo root with no shell, at most every 5 s:

```
find <trail> -type f -name *.tsv -exec grep -H --null "" {} +
```

A trail file is a header line, `ts phase decision why evidence result`, then one tab-separated row per
decision, with backslash, tab, newline and carriage return escaped as `\\`, `\t`, `\n` and `\r`.

## In a kitchen

`kitchen.config`:

```toml
[paths.shared]
trail = "work/trail"
```

`dash.config.ts`, with `"trail"` in the config's `modules`:

```ts
import { readShared } from "./core/config";
import { trail } from "./modules/trail";

const shared = readShared(config.repo.root);
const decisions = trail(shared);
export const modules = [decisions.module /* , ... */];
export const commands = { ...decisions.commands /* , ... */ };
```

`readShared` reads `kitchen.config` once, as the config loads; a changed path takes a restart.

## Sample

The sample kitchen's records are `fixtures/kitchen/work/trail/`: two made-up orders with every result. The
tests read them through the module's own command.
