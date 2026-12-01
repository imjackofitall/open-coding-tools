---
title: mstack
summary: The kitchen for my iPad CAD app. Most of it was already there before jstack, so mstack is about what kept going wrong anyway, and it gave jstack its dashboard in return.
order: 1
dog: trotting
---

In 5 sessions, I asked the agents to bypass the harness because it was slow, then to use it again after a bypass blocked another cook. Yes, both.

That's mstack, the kitchen for my iPad CAD app: a Swift engine, the app, a web API, a dashboard and a site. It's the busy one. Stations, a pool of Macs for CI, a merge queue, overnight seats and a dashboard all existed before jstack did. So the question wasn't how to build a kitchen. It was what was still going wrong. To find out, I mined 13 Claude Code sessions and 1 omp session, 90 MB over three weeks. Codex had none.

## What kept going wrong

The harness one has a rule now. The executive chef decides when there's a fast path, and a cook never bypasses one.

In 4 sessions I had to say "read the logs", because the status I'd been given was a guess. Now no cook tells me the state of a run, queue or push without a command it ran that turn.

4 whole sessions went on nothing but getting main back in sync. So in mstack, main belongs to the merge queue, and the queue tests on the kitchen's own Macs:

{% drawing "drawings/kitchens/mstack-main.svg" %}

That pool of Macs does about 28 runs a day, was 87% green over 100 runs, and bills nothing. A slice is sent once, when it's ready. If something fails, only what failed is sent again.

Then there were the hooks. Once the session-start hooks landed, every session opened with 50 to 200 KB of injected text, so mstack caps hook output now. The hooks still earn their keep, though. Here's which ones stopped a cook, and how often:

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

The executive chef here is a head-of-engineering agent with its own guide of rules, and every rule in that guide is a correction I gave. The kitchen waits on me for paid model runs, device installs, acceptance and deploys.

jstack filled in what mstack was missing. Tastings by cooks that didn't cook the plate. Bend 2 laws for the rules each part of the app must keep. And a sous chef that groups recorded agent failures by cause.

mstack gave back, too. Its dashboard is where jstack's kitchen display comes from. It now streams per module, so a frame drops from 868 KB to under 150 KB, and those modules are moving into jstack. The measured frame is on [The kitchen display](/jstack/dashboard/).
