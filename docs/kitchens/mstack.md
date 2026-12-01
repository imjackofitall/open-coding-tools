---
title: mstack
summary: An example kitchen for an iPad CAD app. Most of it existed before jstack, so mstack adds the missing knives, tastings run by other cooks, Bend 2 invariants and the sous chef's review, and gives jstack its dashboard core.
order: 1
dog: trotting
---

mstack is the kitchen for my iPad CAD app, and the busy one. Most of it existed before jstack did, so mstack mostly adds what was missing. In return, its dashboard became the core of jstack's kitchen display.

## The kitchen

I'm the chef, the app's developer. The executive chef is a head-of-engineering agent with its own guide of rules, and each rule is a correction I gave it. One cook takes each card slice, working in its own workspace with a lease, beside the main checkout. Orders come in as a board of plan cards, and any question for me lives on the card.

The knives are one workspace CLI, a pool sender, a merge queue, a plans checker and an invariants checker. For hands and eyes, cooks take simulator captures in landscape, and run Playwright at four widths in light and dark.

Tasting is the dashboard, the kitchen display jstack's core comes from, plus an overnight morning report. The sous chef keeps a folder of recorded agent failures as its fault log, one file each.

## How a plate reaches main

{% drawing "drawings/kitchens/mstack-main.svg" %}

The pool is the kitchen's own Macs, registered as self-hosted runners. It does about 28 runs a day, was 87% green over 100 runs, and bills nothing. A slice is sent once, when it's ready. After a failure, only what failed is sent again.

## What the sessions showed

I mined 13 Claude Code sessions and 1 omp session, 90 MB over three weeks. Codex had none.

In 4 sessions I had to say "read the logs", because the status I was given was inference. In 5, I asked the agents to bypass the harness when it was slow, then to use it again after a bypass blocked another cook. 4 whole sessions went on nothing but getting main back in sync. And every session since the session-start hooks landed opened with 50 to 200 KB of injected text.

The hooks blocked cooks too. This is which, and how often:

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

Knives first. jstack's fixed verbs go onto the workspace CLI, along with a sync repair, staging new files from a sandboxed cook, and a cap on hook output.

Two tastings, Review and Live, run by cooks that didn't cook the plate. Bend 2 laws for each part (engine, app, API, dashboard, site, harness), each carrying its Requirement ID. And more Bend 2 laws for how a card, a lease, a merge-queue batch and a pool send may move.

The kitchen display streams per module, so a frame drops from 868 KB to under 150 KB, and those modules move into jstack. The measured frame is on [The kitchen display](/jstack/dashboard/).

And the sous chef groups the fault log by cause, with each entry linked to its kitchen change.
