---
title: Automatic mode
nav: Automatic mode
summary: What pstack does while the chef is away. One playbook chases a goal it can check until it's met. One gives every PR an owner and merges only what independent verifiers passed on green CI. One stops a step short of merging.
order: 3
---

What happens when the chef goes home? In pstack, the kitchen keeps cooking. Three playbooks run with nobody watching.

This is where Lauren's scale shows. A cloud agent for every PR, swarms of verifiers, a model picked for each role, an audit every hour. I have a few Macs. So jstack keeps the shape here and swaps the machinery.

## One PR, start to finish

Follow one pull request under [autopilot-full](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-full.md), the biggest of the three. It gets an owner, a Cursor cloud agent, and that owner carries it all the way from build to merge. Every other PR gets its own owner too, all running side by side, never stacked on each other.

The owner builds, then says which commit is ready. CI starts on it, and at the same time a swarm of verifiers goes over it. If both pass, the owner merges. If CI goes red or the swarm finds a bug, the owner fixes it, and the fixed commit starts again from nothing, with a fresh verdict and fresh CI. "A verdict covers one patch and green CI covers one head."

I like how stubborn that is. Green on its own isn't enough: "Green CI alone never authorizes a merge." A PR lands only when the swarm passed it and CI went green on the exact commit that lands. And the operator's own PRs never merge at all.

The run ends when every PR it was given has merged. Its sibling, [autopilot-stack](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-stack.md), does the same and stops one step short. Each PR is left verified and green, and the operator merges.

I don't have the budget for a cloud agent on every PR, so mine is smaller. A slice gets one cook at a station on my own machine, and a cloud agent only joins once I've said yes to what it costs. The swarm shrinks to [a tasting](/jstack/executive-chef/) by a cook that didn't cook the plate. And each kitchen gets to main [its own way](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md#how-a-plate-reaches-main): a local merge and a push, a local merge queue, or PRs with review.

## The one that won't stop

The third playbook, [autonomous-run](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autonomous-run.md), doesn't start until it has written down what finished looks like, as a condition it can check. Then it keeps going until that condition is met or it hits a real dead end. Each round makes the smallest change the evidence justifies, and reverts whatever didn't help. "A plateau is not a stop." And it never loosens the condition to get there sooner.

## Nobody watching doesn't mean anything goes

The rails stay up while you're away. Anything that can't be undone still [waits for a person](/pstack/#follow-one-task). In the two playbooks that run longest on their own, every round or finished piece of work leaves a row in a decision trail, so when you're back you can read what happened. And if the operator asks for it, the coordinator audits every hour. It judges each agent by what it actually changed, not by what its status says, and replaces a stuck one on the spot.

My executive chef does the same audit, and I call it the line check. It doesn't wait to be asked, though. It runs on every event, and never lets 30 minutes go by without one. I left out the model per role. The runtime picks.
