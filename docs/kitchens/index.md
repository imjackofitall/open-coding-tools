---
title: Kitchens
nav: Overview
summary: My two kitchens, built from jstack. Same chef, same way of giving orders. They differ in what they cook, how finished work reaches main, and where their CI runs.
order: 0
---

"Your memories mean nothing."

I've said that to AI coding agents in both my repos, more than once. It's also where both kitchens started.

On each repo I run a team of those agents, set up like a restaurant kitchen. I'm the chef. A coordinator agent, the executive chef, splits the work into slices and never cooks. The cooks are worker agents, each with one slice at its own station, which is a separate copy of the repo. A finished slice is a plate, and an agent that didn't cook it tastes it before it reaches main. The setup comes from [jstack](/jstack/), and each repo's version of it is a kitchen.

## Reading my own complaints back

Neither kitchen started from a blank page. Before I designed either one, I went back through my old sessions to see what I kept telling the agents. I borrowed two of pstack's methods for it and ran miners in parallel over my Claude Code, omp and Codex history. A complaint only became a rule when two or more sessions had it.

Reading back weeks of yourself telling a computer off is humbling. The same few lines kept turning up, and some of them turned up in both repos.

"Your memories mean nothing" was the loudest. So the rules live in config, hooks and scripts now, never in an agent's memory.

"Read the logs" came from agents telling me where things stood without looking. Now no agent tells me what state a run, a queue or a push is in without a command it ran this turn.

"Don't make me do it" was me, unblocking things by hand. Every one of those became a knife, a small tool the agents can run themselves.

Then "use the harness". Also "don't use the harness". Yes, both. So the executive chef decides when there's a fast path, and a cook never bypasses one.

And "send a reviewer", which is why a plate is always tasted by a cook that didn't cook it.

## Two kitchens, one chef

Both kitchens run on the same [orchestrator and agent harnesses](/jstack/orchestrator/), so I give orders to both the same way. What differs is what they cook, how a plate reaches main, and where their CI runs. The detailed designs live in their own repos.

{% drawing "drawings/kitchens/two.svg" %}

[mstack](/kitchens/mstack/) is the busy one, for my iPad CAD app. Most of its kitchen was there before jstack was, and its dashboard grew into jstack's kitchen display. [psstack](/kitchens/psstack/) is the new one, for my audio plugin studio. It had three git hooks and three skills when I started, so it's built from jstack almost whole.

## Neither pays for CI

Then there's the money. GitHub Pro comes with some Actions compute, but it's one allowance for the whole account, and hosted macOS minutes cost about ten times what Linux does. So both kitchens run their heavy checks on my own Macs. For mstack, that's the difference between paying nothing and paying $290 a month.

```mermaid
xychart-beta horizontal
  accTitle: What hosted macOS would cost mstack
  accDescr: The self-hosted pool costs $0 a month; the same minutes on hosted macOS would cost $290.
  title "mstack's month of CI: what hosted macOS would cost (USD)"
  x-axis ["self-hosted pool, today", "same minutes on hosted macOS"]
  y-axis "USD a month" 0 --> 300
  bar [0, 290]
```
