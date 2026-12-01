---
title: Kitchens
nav: Overview
summary: My two kitchens, built from jstack. Same chef, same way of giving orders. They differ in what they cook, how finished work reaches main, and where their CI runs.
order: 0
---

"Your memories mean nothing." I said that to AI coding agents in both my repos.

On each repo I run a team of those agents, set up like a restaurant kitchen. I'm the chef. A coordinator agent, the executive chef, splits the work into slices and never cooks. Worker agents, the cooks, each take one slice at their own station, which is a separate copy of the repo. A finished slice is a plate, and before it reaches main it gets tasted: checked by agents that didn't cook it. The setup comes from [jstack](/jstack/), and each repo's version of it is a kitchen.

Neither kitchen started from a blank page. Before I designed either one, I went back through my old sessions to find what I kept telling the agents. I used two of pstack's methods for it, `recall` and `automate-me`: miners running in parallel over my Claude Code, omp and Codex history, reading every session into the same schema. A rule only counted when two or more sessions showed it.

Some of what I kept saying came up in both repos, so both kitchens answer it the same way.

"Your memories mean nothing." That one is why rules go into config, hooks and scripts, never agent memory.

"Read the logs." So no agent gets to tell me what state a run, queue or push is in without a command it ran this turn.

"Don't make me do it." Every unblock I did by hand becomes a knife, a small tool the agents can run themselves.

"Use the harness", and also "don't use the harness". Yes, both. So the executive chef decides when there's a fast path, and a cook never bypasses one.

"Send a reviewer." So the review tasting is done by a cook that didn't cook the plate.

## Two kitchens, one way in

So a kitchen is one repo's rules, knives, map and tastings, built from jstack and running on an [orchestrator and agent harnesses](/jstack/orchestrator/). Both of mine serve the same chef from the same interface, so I give orders to both the same way. They differ in what they cook, how a plate reaches main, and where their CI runs. Their detailed designs live in their own repos.

{% drawing "drawings/kitchens/two.svg" %}

[mstack](/kitchens/mstack/) is the busy one. Most of its kitchen existed before jstack did, and its dashboard became jstack's kitchen display. [psstack](/kitchens/psstack/) is the one just starting. It had three git hooks and three skills, so it's built from jstack almost whole.

## Neither pays for CI

GitHub Pro comes with some Actions compute, but it's one allowance for the whole account, and hosted macOS minutes cost about ten times what Linux does. So both kitchens keep their heavy checks on my own machines. For mstack, that's the difference between paying nothing and paying $290 a month.

```mermaid
xychart-beta horizontal
  accTitle: What hosted macOS would cost mstack
  accDescr: The self-hosted pool costs $0 a month; the same minutes on hosted macOS would cost $290.
  title "mstack's month of CI: what hosted macOS would cost (USD)"
  x-axis ["self-hosted pool, today", "same minutes on hosted macOS"]
  y-axis "USD a month" 0 --> 300
  bar [0, 290]
```
