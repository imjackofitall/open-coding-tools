---
title: Automatic mode
nav: Automatic mode
summary: How pstack runs while the chef is away. autonomous-run drives one checkable predicate to done; autopilot-full gives each PR an owner and merges only what an independent swarm verified on a green head; autopilot-stack stops one step short of merge.
order: 3
---

Three of pstack's playbooks run while the chef is away. This is where Lauren's scale shows: a cloud agent for every PR, swarms of verifiers, a model picked per role, an audit every hour. I have a few Macs. So jstack keeps the shape here and swaps the machinery.

## A PR's life under autopilot-full

One owner, a Cursor cloud agent, carries each PR from build to merge, in parallel with the others, never stacked.

The owner builds, then reports the code-ready head. A swarm of verifiers checks it while CI runs. When the swarm passes and CI goes green, the owner merges. When CI goes red or the swarm finds a bug, the owner runs a fix round, and that new head starts the verdict and CI again. "A verdict covers one patch and green CI covers one head."

So a PR merges only with the swarm's pass and green CI on the head that lands, because "Green CI alone never authorizes a merge." And an operator's PR never merges.

[autopilot-full](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-full.md) owns "the verdicts, never the PRs", and stops when every PR in the operator's grant is merged. [autopilot-stack](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-stack.md) is the same without the merge: it stops with each PR verified and green, and the operator merges.

In jstack, each slice gets one cook at a local station instead, and cloud agents come in only once the chef approves the cost. The swarm, which never wrote the code, becomes [tastings](/jstack/executive-chef/) run by cooks that didn't cook the plate. And each kitchen takes [its own route to main](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md#how-a-plate-reaches-main): a local merge and a push, a local merge queue, or PRs with review.

## autonomous-run

[autonomous-run](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autonomous-run.md) owns "the exit condition", which it states first, as a checkable predicate, and it doesn't stop until the predicate is met or it hits a real dead end. Each iteration makes the smallest change the evidence justifies, and reverts what didn't help. "A plateau is not a stop", and the predicate is never relaxed.

## Nobody around doesn't mean anything goes

Irreversible writes still [pause](/pstack/#the-router-picks-a-playbook). In autonomous-run and autopilot-full, each iteration or finished unit adds a row to a decision trail (`show-me-your-work`), so you can read what happened when you're back. And on the operator's go, the coordinator audits every hour, judges each agent by its side effects, not its status text, and replaces a stuck one at once.

jstack's version is the executive chef's line check, on every event and at least every 30 minutes. And there's no model per role: the runtime picks the model.
