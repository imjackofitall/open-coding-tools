---
title: Automatic mode
nav: Automatic mode
summary: How pstack runs while the chef is away. autonomous-run drives one checkable predicate to done; autopilot-full gives each PR an owner and merges only what an independent swarm verified on a green head; autopilot-stack stops one step short of merge.
order: 3
---

Three of pstack's playbooks run while the chef is away. This is where Lauren's scale shows: cloud agents, swarms of verifiers, an audit every hour. It's also where you can see jstack swap her machinery for mine.

## A PR's life under autopilot-full

One owner, a Cursor cloud agent, carries each PR from build to merge. Owners run in parallel off trunk, never stacked.

The owner builds, then reports the code-ready head. A swarm of verifiers checks it while CI runs. When the swarm passes and CI goes green, the PR is merge-ready, and the owner merges it.

When CI goes red or the swarm finds a bug, the owner runs a fix round. That makes a new head, so the verdict and CI start again. When trunk moves before the merge, the owner rebases and CI runs again. As the playbook puts it: "A verdict covers one patch and green CI covers one head."

Two rules hold the whole way through. A PR merges only with the swarm's pass and green CI on the head that lands. And an operator's PR never merges.

## The fine print

[autopilot-full](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-full.md) owns "the verdicts, never the PRs", and stops when every PR in the operator's grant is merged. PRs the operator names as theirs, and PRs outside the queue, stop at merge-ready.

The full swarm verifies once, at the code-ready head, and again only for new behaviour, a redesign or a large new diff. A rebase or a minor fix gets one verifier. The swarm can block a PR only for a problem it can show: a failing run at the head, or a doc line the PR made wrong.

"Green CI alone never authorizes a merge." Before merging, the owner rebases only when the code that would land was never tested.

[autopilot-stack](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-stack.md) is autopilot-full without the merge. It stops with each PR verified and green at the current head, and the operator merges. It stacks a PR only when it builds on another, and when a restack leaves a PR's `git patch-id` unchanged, the PR keeps its verdict.

## autonomous-run

[autonomous-run](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autonomous-run.md) owns "the exit condition", which it states first, as a checkable predicate. It stops when the predicate is met, or at a real dead end.

A watcher subagent wakes the run on an event, such as CI, with a long heartbeat as the fallback. Each iteration makes the smallest change the evidence justifies, and reverts what didn't help. Fixes it finds on the way are the run's to make, in their own PR. "A plateau is not a stop", and the predicate is never relaxed.

## Nobody around doesn't mean anything goes

Irreversible writes still [pause](/pstack/#the-router-picks-a-playbook). In autonomous-run and autopilot-full, each iteration or finished unit adds a row to a decision trail (`show-me-your-work`), so you can read what happened when you're back.

On the operator's go, the coordinator audits every hour. It re-reads the playbook, probes every agent down to the leaf lanes, judges each by its side effects, not its status text, and replaces a stuck agent at once. Loosening a gate needs a verifier's proof and the coordinator's fresh countersign. On the operator's stop, every owner gets a zero-writes order.

## What jstack keeps, and what it changes

jstack keeps the shape and changes the machinery.

pstack gives each PR one owner, a cloud agent. jstack gives each slice one cook at a local station, and uses cloud agents only once the chef approves the cost. pstack's swarm never wrote the code. jstack's [tastings](/jstack/executive-chef/) are run by cooks that didn't cook the plate.

The hourly root audit becomes the executive chef's line check, on every event and at least every 30 minutes. pstack picks a model per role. jstack doesn't: the runtime picks the model. And instead of merging through the forge's PRs, each kitchen takes [its own route to main](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md#how-a-plate-reaches-main): a local merge and a push, a local merge queue, or PRs with review.
