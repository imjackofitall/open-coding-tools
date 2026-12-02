---
title: Faults
summary: The sous chef's fault log grouped by cause: how often each cause struck, and the kitchen change that removed it.
---
# faults

The sous chef's fault log, one row per fault, grouped by cause. It reads one file and changes nothing.

## What it shows

- **One table, grouped by cause.** Each cause starts with its meaning, then its code. It shows how many faults
  it caused, whether it still needs a fix, and the changes made so far. The faults beneath it show what went
  wrong, the station, source, date and ID. Causes with a fault no change names come first, then the cause with
  the most faults (FAULTS-1). The ID is a plain cell, and a fault without a change says "none yet" (FAULTS-3).
- **Problems.** A row without all seven columns, an id or a cause shows as Missing naming the file and line,
  never dropped (FAULTS-1). No faults in `kitchen.config`, a path outside the repo, a missing file or one
  without the header shows as Missing, naming `kitchen.config` or the file (FAULTS-2).

The tile reads "Causes not removed" with how many causes have a fault no change names; warn when any do. The
badge is the same count. `dash faults` prints one row per cause: the cause, its count, `removed` or how many
are open, and its changes.

## The log is checked data

`check` holds a fault log to three rules (FAULTS-4); the module's tests run it on their own fixtures, never on a
kitchen's real log:

- **Source** is one of `chef`, `lane`, `rediscovered` (found again in a review) or `coordinator`.
- **Cause** is one of the short list in `CAUSES`, each with what it means, so faults that share a cause group
  together: built-before-research, guessed-the-chef, claimed-before-reading, two-on-one-thing, cook-unseen,
  rule-only-in-prose, check-missed-it, done-by-hand, cost-the-chef-attention.
- **A trail row names it**, by its id as a word.

## Source

`[paths.shared] faults` in the kitchen's `kitchen.config`, a file relative to the repo root, read through
`core/config.ts`. The file is read as text, every 5 s. It is a header line,
`id date source cause station fault change`, then one tab-separated row per fault. `change` is empty until a
kitchen change removes the cause.

## In a kitchen

`kitchen.config`:

```toml
[paths.shared]
faults = "work/faults.tsv"
```

`dash.config.ts`, with `"faults"` in the config's `modules`:

```ts
import { readShared } from "./core/config";
import { faults } from "./modules/faults";

const shared = readShared(config.repo.root);
export const modules = [faults(shared) /* , ... */];
```

`readShared` reads `kitchen.config` once, as the config loads; a changed path takes a restart.

## Sample

The sample kitchen's log is `fixtures/kitchen/work/faults.tsv`: three made-up causes, one not yet removed.
The tests read it from disk as the sampler does.
