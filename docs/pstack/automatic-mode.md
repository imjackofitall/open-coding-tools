---
title: Automatic mode
nav: Automatic mode
summary: What pstack does while the chef is away. One playbook chases a goal it can check until it's met. One gives every PR an owner and merges only what independent verifiers passed on green CI. One stops a step short of merging.
order: 3
---

What happens when the chef goes home? In pstack, three playbooks keep cooking.

This is where Lauren's scale shows. A cloud agent for every PR, swarms of verifiers, a model picked per role, an audit every hour. I have a few Macs. So jstack keeps the shape here and swaps the machinery.

## A PR's life under autopilot-full

Take one pull request. Under autopilot-full it gets one owner, a Cursor cloud agent, which carries it from build to merge. Every PR gets its own owner, and they all run side by side, never stacked on each other.

The owner builds, then reports the code-ready head, the commit it says is ready. While CI runs on that commit, a swarm of verifiers checks it too. If the swarm passes and CI goes green, the owner merges. If CI goes red or the swarm finds a bug, the owner runs a fix round, and the new head starts again from scratch: a fresh verdict and fresh CI. "A verdict covers one patch and green CI covers one head."

So a PR merges only with the swarm's pass and green CI on the exact head that lands. Green on its own isn't enough: "Green CI alone never authorizes a merge." And an operator's PR never merges at all.

[autopilot-full](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-full.md) owns "the verdicts, never the PRs", and it stops when every PR in the operator's grant is merged. [autopilot-stack](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-stack.md) is the same without the merge. It stops with each PR verified and green, and the operator merges.

Mine is smaller. In jstack each slice gets one cook at a local station, and cloud agents come in only once I've approved the cost. The swarm, which never wrote the code, becomes [tastings](/jstack/executive-chef/) run by cooks that didn't cook the plate. And each kitchen takes [its own route to main](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md#how-a-plate-reaches-main): a local merge and a push, a local merge queue, or PRs with review.

## autonomous-run

The third one, [autonomous-run](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autonomous-run.md), owns "the exit condition". It writes that down first, as a predicate it can check, and it doesn't stop until the predicate is met or it hits a real dead end. Each round makes the smallest change the evidence justifies, and reverts whatever didn't help. "A plateau is not a stop", and the predicate never gets loosened to make it easier.

## Nobody around doesn't mean anything goes

Irreversible writes still [pause](/pstack/#you-type-one-command). In autonomous-run and autopilot-full, each iteration or finished unit adds a row to a decision trail (`show-me-your-work`), so you can read what happened when you're back. And on the operator's go, the coordinator audits every hour. It judges each agent by its side effects, not by what its status says, and replaces a stuck one on the spot.

jstack's version is the executive chef's line check, on every event and at least every 30 minutes. And there's no model per role. The runtime picks the model.
