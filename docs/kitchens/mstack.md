---
title: mstack
summary: The kitchen for my iPad CAD app. Most of it was already there before jstack, so mstack is about what kept going wrong anyway, and it gave jstack its dashboard in return.
order: 1
dog: trotting
---

In five sessions I told the agents to bypass the harness because it was slow. Then I told them to use it again, because a bypass had blocked another cook. Yes, both.

That's mstack, the kitchen for my iPad CAD app: a Swift engine, the app, a web API, a dashboard and a site. It's the busy one. It also had most of a kitchen before jstack existed: stations, a pool of Macs for CI, a merge queue, overnight seats and a dashboard. So the question here was never how to build a kitchen. It was why things kept going wrong in the one I already had. I mined three weeks of my sessions to find out.

## What kept going wrong

The harness flip-flop was the easy one. The executive chef decides when there's a fast path now, and a cook never bypasses one.

The guessing was worse. Four times I had to say "read the logs", because the status I'd been handed was a guess. Now no cook tells me where a run, a queue or a push stands without a command it ran that turn.

Then there was main. Four whole sessions went on nothing but getting main back in sync. Four sessions I'm not getting back. So nobody pushes to main now. Every change waits in a merge queue, and the queue tests it on the kitchen's own Macs before it lands.

{% drawing "drawings/kitchens/mstack-main.svg" %}

A slice goes in once, when it's ready. If something fails, only what failed goes again. The Macs do about 28 runs a day and bill nothing.

Then the hooks bit back. Once the hooks that run at session start landed, every session opened with 50 to 200 KB of their text before I'd typed a word, so hook output is capped now. They still earn their keep. The one that stops cooks most is the one that says main is the queue's. It fires three times as often as any other.

## Who runs it

The executive chef here is a head-of-engineering agent with its own guide, and every rule in that guide is a correction I gave. It waits on me for paid model runs, device installs, acceptance and deploys. Everything else, it gets on with.

jstack brought what was missing. Plates get tasted by cooks that didn't cook them, and the rules each part of the app must keep are laws now, written in Bend 2. The sous chef does a version of what I did by hand at the start: it goes through the agents' recorded failures and sorts them by cause.

mstack gave something back, too. Its dashboard is where jstack's kitchen display came from. It streams each module on its own now, so a frame went from 868 KB to under 150 KB, and those modules are moving into jstack. The measured frame is on [the kitchen display](/jstack/dashboard/) page.
