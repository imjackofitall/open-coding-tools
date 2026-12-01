---
title: Kitchens
nav: Overview
summary: My two kitchens, built from jstack. Same chef, same way of giving orders, and the same complaint where both of them started.
order: 0
---

"Your memories mean nothing."

I've said that to AI coding agents in both my repos, more than once. It's also where both kitchens started.

Each of my repos runs a team of those agents, the kitchen from [the home page](/), on its own version of [jstack](/jstack/).

## Reading my own complaints back

Neither kitchen started from a blank page. Before I designed either one, I went back through my old sessions to see what I kept telling the agents. I borrowed two of pstack's methods for it and set several agents loose on my Claude Code, omp and Codex history at once. A complaint only became a rule when two or more sessions had it.

Reading back weeks of yourself telling a computer off is humbling. The same few lines kept turning up, some of them in both repos. "Read the logs." "Don't make me do it." "Send a reviewer." "Use the harness", and also "don't use the harness". Yes, both.

"Your memories mean nothing" was the loudest. That one's why the rules live in config, hooks and scripts now, and never in an agent's memory. Every job I kept doing by hand became a knife, a small tool the agents can run themselves. And the cook that made a plate never gets to taste it.

## Two kitchens, one chef

Both kitchens run on the same [orchestrator and agent harnesses](/jstack/orchestrator/), the programs that hand out the work and run the agents, so I give orders to both the same way. Past that, they're different kitchens. They cook different things, they get a plate to main differently, and their CI runs in different places. The full designs live in their own repos.

{% drawing "drawings/kitchens/two.svg" %}

[mstack](/kitchens/mstack/) is the busy one, for my iPad CAD app, and its dashboard grew into jstack's kitchen display. [psstack](/kitchens/psstack/) is the new one, for my audio plugin studio, built from jstack almost whole.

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
