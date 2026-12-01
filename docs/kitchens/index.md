---
title: Kitchens
nav: Overview
summary: Two example kitchens built from jstack. Both serve the same chef from the same interface and differ in what they cook, how a plate reaches main, and where their CI runs.
order: 0
---

"Your memories mean nothing." I said that to AI coding agents in both my repos.

I run a team of those agents on each repo, set up like a restaurant kitchen. I'm the chef. A coordinator agent, the executive chef, splits the work into slices and cooks nothing. Worker agents, the cooks, each take one slice at their own station, a separate copy of the repo. A finished slice is a plate, and before it reaches main it's tasted by agents that didn't cook it. The setup comes from [jstack](/jstack/), and each repo's version of it is a kitchen.

Neither kitchen started from a blank page. Before designing either, I mined my past sessions with pstack's `recall` and `automate-me` methods: parallel miners over my Claude Code, omp and Codex history, one schema per session. A rule only counted when two or more sessions showed it.

Some of what I kept telling the agents came up in both repos, so both kitchens answer it the same way.

"Your memories mean nothing." That one is why rules go into config, hooks and scripts, never agent memory.

"Read the logs." So there's a gate on status claims: no agent says what state a run, queue or push is in without a command run this turn.

"Don't make me do it." Every unblock I did by hand becomes a knife, a small tool the agents can run.

"Use the harness", and also "don't use the harness". So the executive chef decides on a fast path, and a cook never bypasses one.

"Send a reviewer." The review tasting is done by a cook that didn't cook the plate.

## Two kitchens, one interface

A kitchen is one repo's rules, knives, map and tastings, built from jstack and running on an [orchestrator and agent harnesses](/jstack/orchestrator/). Both of mine serve the same chef from the same interface. They differ in what they cook, how a plate reaches main, and where their CI runs. Their detailed designs live in their own repos.

{% drawing "drawings/kitchens/two.svg" %}

[mstack](/kitchens/mstack/) is the busy one. Most of its kitchen existed before jstack did, and its dashboard became jstack's kitchen display. [psstack](/kitchens/psstack/) is the one just starting, with three git hooks and three skills, so it's built from jstack almost whole.

## Both run on free CI

GitHub Pro's included Actions compute is one allowance for the whole account. Hosted macOS minutes cost about ten times Linux, so both kitchens keep their heavy checks on their own machines. For mstack, that's the difference between nothing and $290 a month.

```mermaid
xychart-beta horizontal
  accTitle: What hosted macOS would cost mstack
  accDescr: The self-hosted pool costs $0 a month; the same minutes on hosted macOS would cost $290.
  title "mstack's month of CI: what hosted macOS would cost (USD)"
  x-axis ["self-hosted pool, today", "same minutes on hosted macOS"]
  y-axis "USD a month" 0 --> 300
  bar [0, 290]
```
