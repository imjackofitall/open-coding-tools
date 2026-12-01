---
title: Faults
summary: The sous chef's fault log grouped by cause: how often each cause struck, and the kitchen change that removed it.
---
# faults

The sous chef's fault log, one row per fault, grouped by cause. It reads one file and changes nothing.

## What it shows

- **One section per cause.** How many faults it caused, whether a kitchen change has removed it, and every
  change its faults name, then the faults themselves by id: date, source, station, what went wrong and the
  change. Causes with a fault no change names come first, then the cause with the most faults (FAULTS-1). Each
  id is a plain cell, as readable as the rest of its row, and a fault no change names says "none yet" strong
  (FAULTS-3).
- **Problems.** A row without all seven columns, an id or a cause shows as Missing naming the file and line,
  never dropped (FAULTS-1). No faults in `kitchen.config`, a path outside the repo, a missing file or one
  without the header shows as Missing, naming `kitchen.config` or the file (FAULTS-2).

The tile reads "Causes not removed" with how many causes have a fault no change names; warn when any do. The
badge is the same count. `dash faults` prints one row per cause: the cause, its count, `removed` or how many
are open, and its changes.

## The log is checked data

`check` holds the log to three rules, and the module's test holds this kitchen's own log to them (FAULTS-4):

- **Source** is one of `chef`, `lane`, `rediscovered` (found again in a review) or `coordinator`.
- **Cause** is one of the short list in `CAUSES`, each with what it means, so faults that share a cause group
  together: built-before-research, guessed-the-chef, claimed-before-reading, two-on-one-thing, cook-unseen,
  rule-only-in-prose, check-missed-it, done-by-hand, cost-the-chef-attention.
- **A trail row names it**, by its id as a word.

The test holds every fault from F36 on; the 35 logged before the rule are the chef's to refile.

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
