---
title: Now
summary: The chef's four questions on one screen: what needs you, how each cook is doing, what the lanes said of each plate, and what changed today.
---
# now

The display's first screen. It answers the chef's four questions from the kitchen's own records, with nothing
to scroll or click, and changes nothing. List it first in `dash.config.ts`. Its layout is the one cold readers
read best (`work/experiments/db1.tsv`, row a4: 4 of 4 in 3 of 3 runs, against 0 for the Overview).

## What it shows

Needs you, cooks and today on the left; every lane verdict in a column of its own on the right.

- **Needs you.** Each card in Review (to mark Done), each in Shaping (to mark Ready) and each with an open
  suggestion, Review first; nothing else. None says so in words (NOW-1).
- **Cooks.** Every to-do list is a cook: its state, its last change and the task in progress, with how many
  tasks are done. A cook with a pass event is done. One with no pass event and no change to its list or event
  for over 10 minutes is stuck; a role named without a digit, such as `coordinator`, is idle instead. A list
  that is not a list is failed, saying why. Any other cook is working. Stuck and failed come first (NOW-2).
- **Lane verdicts.** One plate per slice a lane judged: line 1 of `<lanes>/<slice>/verdict.md`
  (`PASS|ISSUES|BLOCKED <commit>`) when there is one, else the newest trail row in phase `lane` whose decision
  starts with the slice ID, with the first commit hash its decision or evidence names. ISSUES and BLOCKED come
  first and are drawn strong; a plate whose lane named no commit says "none named" (NOW-3).
- **Today.** The trail's decisions since local midnight; the faults dated today that name a kitchen change, of
  all dated today; and the hypotheses' numbers before and after, from measure.ts's first and last wave. With one
  wave they read not measured (NOW-4).

A source it cannot read shows as Missing in its part, naming the file, never as zero or nothing. The badge and
tile count the cards that need the chef. `dash now` prints one row per need, cook, plate and number.

## Sources

Read every 5 s, measure.ts every 60 s, each through an allowlisted command run from the repo root with no shell:

| Part | Source |
|---|---|
| needs | the cards under `<cards>/<area>/cards/`, the board's `cards` command |
| cooks | `[paths.shared] todos` (default `work/todos/`), the agents module's `agents-todos` command; `<events>/*.json`, each file's name, modified time and `result`, printed by `node -e` (find can't print a modified time the same way on macOS and Linux) |
| plates | `[paths.shared] trail`, the trail module's `trail` command; `find <lanes> -mindepth 2 -maxdepth 2 -name verdict.md -exec grep -H --null -m 1 "" {} +` |
| today | the trail, `[paths.shared] faults`, and the `measure` command |

No events or lanes folder is no events and no verdict files, not a failure.

## In a kitchen

`dash.config.ts`, with `"now"` first in the config's `modules`:

```ts
import { readShared } from "./core/config";
import { now } from "./modules/now";

const shared = readShared(config.repo.root);
const first = now({
  shared,
  cards: ".plans",
  events: ".scratch/orchestration/events",
  lanes: ".scratch/orchestration/lanes",
  // Or null: the hypotheses then say the kitchen names no measure command.
  measure: ["node", "kitchen/executive-chef/measure.ts", "--json"],
});
export const modules = [first.module /* , overview(others), ... */];
export const commands = { ...first.commands /* , ... */ };
```

## Sample

The sample kitchen's first screen reads `fixtures/kitchen/`: its cards, trail, faults and to-do lists, one lane
verdict in `work/lanes/S2/verdict.md`, and measure.ts on its `sample-order` (one wave, so not measured).
