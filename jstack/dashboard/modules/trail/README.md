---
title: Trail
summary: Every decision the kitchen made, grouped by order, newest first: what was decided, why, on what evidence, and how it went.
---
# trail

The decision trail: one row per decision the executive chef or a cook records, as `jstack/trail/trail.ts`
appends it. It reads every `.tsv` under the kitchen's trail folder and changes nothing.

## What it shows

- **One table per area.** Each trail file gives its area a heading in words, so `kitchen-and-team.tsv` reads
  “Kitchen and team”. Areas and their rows are newest first. At the same second, the later line comes first
  (TRAILS-1).
- **Each row** leads with the decision. When it names a card, the Board's title comes first, then the code and
  the recorded decision. If there is no matching card, the recorded decision and any slice code still show.
  The time stays on one line in the reader's local zone (`1 Nov 2026, 21:00 AEDT`). A commit hash is shown once
  per row. `ISSUES` and `BLOCKED` stand out; `untasted` reads “Not yet checked by a taster”. Cells keep tabs and
  line breaks (TRAILS-3).
- **Problems.** A file with neither trail header, or a row with neither six nor seven fields, shows as Missing
  naming the file and line, never dropped (TRAILS-1). No trail in `kitchen.config`, a trail path outside the repo,
  or a folder find cannot read shows as Missing, naming `kitchen.config` or the folder (TRAILS-2).
- **What waits on you** first: an order whose newest decision is BLOCKED is named with its decision and why, as
  waiting on you; with none, the page says nothing here waits (TRAILS-4).

The tile reads "Decisions" with the number of rows, warn when a file has a problem or an order is blocked. The
badge counts problems and blocked orders.
`dash trail` prints one row per decision: order, time, phase, result and decision.

## Source

`[paths.shared] trail` in the kitchen's `kitchen.config`, a folder relative to the repo root, read through
`core/config.ts`. One allowlisted command, `trail`, run from the repo root with no shell, at most every 5 s:

```
find <trail> -type f -name *.tsv -exec grep -H --null "" {} +
```

A trail file is a header line, `ts phase decision why evidence result slice`, then one tab-separated row per
decision, with backslash, tab, newline and carriage return escaped as `\\`, `\t`, `\n` and `\r`. A file started
before the slice column has the header without `slice`, and its older rows six fields.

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

`readShared` reads `kitchen.config` once, as the config loads; a changed path takes a restart. Trail shares the
Board's `cards` command and defaults to `.plans`. If the Board uses another folder, pass that same folder as
the second argument to `trail`.

## Sample

The sample kitchen's records are `fixtures/kitchen/work/trail/`: two made-up orders with every result. The
tests read them through the module's own command.
