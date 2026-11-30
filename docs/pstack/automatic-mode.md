---
title: Automatic mode
nav: Automatic mode
summary: How pstack runs while the chef is away. autonomous-run drives one checkable predicate to done; autopilot-full gives each PR an owner and merges only what an independent swarm verified on a green head; autopilot-stack stops one step short of merge.
order: 3
---

Three playbooks run without the chef, each owning one job.

| Playbook | Owns | Stops at |
|---|---|---|
| [autonomous-run](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autonomous-run.md) | "the exit condition", stated first as a checkable predicate | the predicate met, or a real dead end |
| [autopilot-full](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-full.md) | "the verdicts, never the PRs" | merged, for every PR in the operator's grant |
| [autopilot-stack](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-stack.md) | autopilot-full, without the merge | verified and green at the current head; the operator merges |

## The rules they share

From the router and `worker.md`: reversible work goes ahead without asking. A run pauses only for a force-push to a shared branch, a deploy, deleted data, or a message to someone outside the run. In both playbooks, each iteration or finished unit adds a row to a decision trail (`show-me-your-work`).

autonomous-run adds its own. A watcher subagent wakes the run on an event such as CI, with a long heartbeat as fallback. Each iteration makes the smallest change the evidence justifies and reverts what did not help. Fixes found on the way are the run's, in their own PR. "A plateau is not a stop", and the predicate is never relaxed.

## Autopilot-full and autopilot-stack

One owner, a Cursor cloud agent, carries each PR from build to merge. Owners run in parallel off trunk, never stacked. "A verdict covers one patch and green CI covers one head."

- A full swarm verifies once, at the code-ready head, and again only for new behaviour, a redesign or a large new diff. A rebase or a minor fix gets one verifier.
- A PR is blocked only for a problem the swarm can show: a failing run at the head, or a doc line the PR made wrong.
- "Green CI alone never authorizes a merge." Before merging, the owner rebases only when the code that would land was never tested.
- PRs the operator names as theirs, and PRs outside the queue, stop at merge-ready.

autopilot-stack stacks a PR only when it builds on another. A PR whose `git patch-id` a restack leaves unchanged keeps its verdict.

## A PR under autopilot-full

Three scenes of `models/autopilot/Autopilot.tla`, each checked by TLC against the same rules, as is the whole model.

{% chart "models/autopilot/Happy.mmd", "Nothing goes wrong. Tan: the owner. Teal: verification. Blue: landing." %}

{% chart "models/autopilot/Problems.mmd", "A bug or a red CI. Tan: the owner. Teal: verification. Orange: a problem found. A fix round makes a new head, so the verdict and CI start again." %}

{% chart "models/autopilot/Landing.mmd", "Landing. Teal: verification. Blue: landing. A rebase means CI again; the operator's PR never merges." %}

Two rules hold in every state: a PR merges only with the swarm's pass and green CI on the head that lands, and an operator's PR never merges.

## The root layer

On the operator's go, the coordinator audits hourly: it re-reads the playbook, probes every agent down to the leaf lanes, judges each by its side effects, not its status text, and replaces a stuck agent at once. Loosening a gate needs a verifier's proof and the coordinator's fresh countersign. On the operator's stop, every owner gets a zero-writes order.

## What jstack keeps, and what it changes

| pstack | jstack |
|---|---|
| one owner per PR, a cloud agent | one cook per slice at a local station; cloud agents only once the chef approves the cost |
| the swarm, which never wrote the code | [verification lanes](/jstack/executive-chef/), run by cooks that did not cook the plate |
| the hourly root audit | the executive chef's line check every 30 to 60 minutes |
| a model per role | none; the runtime picks the model |
| merge through the forge's PRs | [each kitchen's own route](/jstack/where-to-cook/): a local merge and the chef's push, a local merge queue, or PRs with review |
