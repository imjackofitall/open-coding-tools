---
title: mstack
summary: An example kitchen for an iPad CAD app. Most of it existed before jstack, so mstack adds the missing knives, lanes run by other cooks, Bend 2 invariants and the sous chef's review, and gives jstack its dashboard core.
order: 1
dog: trotting
---

## The kitchen

| jstack | In this kitchen |
|---|---|
| Chef | the app's developer |
| Executive chef | a head-of-engineering agent with its own guide of rules, each one a correction the chef gave |
| Cooks and stations | one agent per card slice, each in a workspace with a lease, beside the main checkout |
| Orders from the floor | a board of plan cards; questions for the chef live on the card |
| Knives | one workspace CLI, a pool sender, a merge queue, a plans checker, an invariants checker |
| Hands and eyes | simulator captures in landscape, Playwright at four widths in light and dark |
| Tasting | its dashboard, the kitchen display jstack's core comes from, and an overnight morning report |
| Sous chef | a folder of recorded agent failures as the fault log, one file each |

## How a plate reaches main

{% drawing "drawings/kitchens/mstack-main.svg" %}

The pool is the kitchen's own Macs, registered as self-hosted runners: about 28 runs a day, 87% green over 100 runs, and nothing billed. A slice is sent once, when it is ready; after a failure only what failed is sent again.

## What the sessions showed

Mined from 13 Claude Code sessions and 1 omp session (90 MB, three weeks). Codex had none.

| Finding | Sessions |
|---|---|
| "Read the logs": status stated from inference | 4 |
| The chef asked to bypass the harness when it was slow, then to use it after a bypass blocked another cook | 5 |
| Whole sessions spent only on getting main back in sync | 4 |
| Session-start hooks injecting 50 to 200 KB of text | every session since the hooks landed |

```mermaid
xychart-beta horizontal
  accTitle: Hooks that blocked a cook
  accDescr: main is the queue's 16; reply first, plan-card edits and plans structure 5 each; full path to the CLI 4; paid routes 2.
  title "Hooks that blocked a cook, by count"
  x-axis ["main is the queue's", "reply first", "plan-card edits", "plans structure", "full path to the CLI", "paid routes"]
  y-axis "Blocks" 0 --> 18
  bar [16, 5, 5, 5, 4, 2]
```

## What mstack adds

| Part | Adds |
|---|---|
| Knives | jstack's fixed verbs on the workspace CLI; a sync repair; staging new files from a sandboxed cook; a hook output cap |
| Lanes | Review and Live, run by cooks that did not cook the plate |
| Invariants | Bend 2 laws per part (engine, app, API, dashboard, site, harness), each carrying its Requirement ID |
| State rules | Bend 2 laws for how a card, a lease, a merge-queue batch and a pool send may move |
| Kitchen display | per-module streaming, so a frame drops from 868 KB to under 150 KB; the modules move into jstack |
| Sous chef | the fault log grouped by cause, each entry linked to its kitchen change |

The dashboard's measured frame is on [The kitchen display](/jstack/dashboard/).
