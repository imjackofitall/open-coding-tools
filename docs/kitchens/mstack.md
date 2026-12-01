---
title: mstack
summary: An example kitchen for an iPad CAD app. Most of it existed before jstack, so mstack adds the missing knives, tastings run by other cooks, Bend 2 invariants and the sous chef's review, and gives jstack its dashboard core.
order: 1
dog: trotting
---

In 5 sessions, I asked the agents to bypass the harness because it was slow, then to use it again after a bypass blocked another cook. Yes, both.

That's mstack, the kitchen for my iPad CAD app: a Swift engine, the app, a web API, a dashboard and a site. It's the busy one. Stations, a pool of Macs for CI, a merge queue, overnight seats and a dashboard all existed before jstack did. So the question was what was still going wrong. I mined 13 Claude Code sessions and 1 omp session, 90 MB over three weeks, to find out. Codex had none.

## What kept going wrong

The harness one has a rule now: the executive chef decides on a fast path, and a cook never bypasses one.

In 4 sessions I had to say "read the logs", because the status I was given was inference. Now no cook states a run, queue or push state without a command run that turn.

4 whole sessions went on nothing but getting main back in sync. In mstack, main belongs to the merge queue, and the queue tests on the kitchen's own Macs:

{% drawing "drawings/kitchens/mstack-main.svg" %}

That pool of Macs does about 28 runs a day, was 87% green over 100 runs, and bills nothing. A slice is sent once, when it's ready. After a failure, only what failed is sent again.

And every session since the session-start hooks landed opened with 50 to 200 KB of injected text, so mstack caps hook output. The hooks still earn their keep. This is which ones stopped a cook, and how often:

```mermaid
xychart-beta horizontal
  accTitle: Hooks that blocked a cook
  accDescr: main is the queue's 16; reply first, plan-card edits and plans structure 5 each; full path to the CLI 4; paid routes 2.
  title "Hooks that blocked a cook, by count"
  x-axis ["main is the queue's", "reply first", "plan-card edits", "plans structure", "full path to the CLI", "paid routes"]
  y-axis "Blocks" 0 --> 18
  bar [16, 5, 5, 5, 4, 2]
```

## Who runs it

The executive chef is a head-of-engineering agent with its own guide of rules, and every rule in it is a correction I gave. The kitchen waits on me for paid model runs, device installs, acceptance and deploys. Building from jstack, mstack adds the rest: tastings by cooks that didn't cook the plate, Bend 2 laws for the rules each part of the app must keep, and a sous chef that groups recorded agent failures by cause.

mstack gives back, too. Its dashboard is where jstack's kitchen display comes from. It now streams per module, so a frame drops from 868 KB to under 150 KB, and those modules move into jstack. The measured frame is on [The kitchen display](/jstack/dashboard/).
