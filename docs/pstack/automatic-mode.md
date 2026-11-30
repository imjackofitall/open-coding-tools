---
title: Automatic mode
summary: How pstack runs without the chef watching. autonomous-run drives one predicate to done; autopilot-full gives each PR an owner and merges only what an independent swarm verified on a green head; autopilot-stack stops one step short of merge.
order: 2
---

## Three playbooks

| Playbook | Owns | Stops at |
|---|---|---|
| autonomous-run | the exit condition, stated as a checkable predicate first | the predicate met, or a real dead end |
| autopilot-stack | verdicts, never PRs | verified and green; the operator merges |
| autopilot-full | verdicts, never PRs | merged, for every PR in the granted queue |

What they share: no questions to the human on reversible work; pause only for force-push to shared branches, deploys, data deletion and messages outside the run; a decision-trail row per iteration; a plateau is not a stop; the predicate is never relaxed.

## A PR under autopilot-full

Generated from `models/autopilot/Autopilot.tla`, a model of the playbook's rules: a verdict covers one patch, green CI covers one head, and the operator's own PRs stop at merge-ready. The story comes in three scenes of the same model, each checked by TLC against the same rules; the whole model is checked too.

When nothing goes wrong:

{% chart "models/autopilot/Happy.mmd", "Nothing goes wrong. Tan: the owner. Teal: verification. Blue: landing." %}

What goes wrong before landing: a bug or a red CI sends the PR back to its owner for a fix round, with a new head that is verified again.

{% chart "models/autopilot/Problems.mmd", "A bug or a red CI. Tan: the owner. Teal: verification. Orange: a problem found. A fix round makes a new head, so the verdict and CI start again." %}

Landing, from a verified, green PR: trunk can move under it, and the operator's own PR stops at merge-ready.

{% chart "models/autopilot/Landing.mmd", "Landing. Teal: verification. Blue: landing. A rebase means CI again; the operator's PR never merges." %}

Two rules hold in every state of every scene: a PR merges only with the swarm's pass and green CI on the head that lands, and a PR the operator named as theirs never merges.

The charts leave out one step: the swarm passing after CI has already gone green. It ends in the same state as the swarm passing and then CI going green, and the model checks it like any other step.

## The root layer

The coordinator owns the verdicts and never the PRs. On the operator's go it audits every hour: re-read the playbook, probe every agent down to the leaf lanes, judge each by its side effects rather than its status text, and replace a stuck agent at once. A hold reaches every owner as a zero-writes order.

## What jstack keeps, and what it changes

| pstack | jstack |
|---|---|
| one owner per PR, cloud agents | one cook per slice at a local station; cloud is optional |
| the swarm, on other models | verification lanes, run by cooks that did not cook the plate |
| the hourly root audit | the executive chef's line check every 30 to 60 minutes |
| per-role model routing | none; the runtime picks the model |
| merge through the forge's PR tools | each kitchen's own gate: a local merge queue, or a local merge and the chef's "push" |
