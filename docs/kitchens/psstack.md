---
title: psstack
summary: The kitchen for my audio plugin studio. It started nearly empty, so it's built from jstack almost whole. Its worst failures came from cooks sharing one station, and its CI is my own Mac.
order: 2
dog: trotting
---

Once, the film checks passed while I sat listening to a muddy mix and a filter I couldn't hear. I ended that session.

That's psstack, the kitchen for my audio plugin studio: plugins in C++, a Rust studio app, a test host, a film recorder and an iPad port. It started with almost nothing, three git hooks and three skills, so it's built from jstack nearly whole.

The checks had passed, and they were wrong. So a change to the sound gets a tasting of its own now. Its renders have to match the golden renders and clear thresholds set by a producer's ear. And a check can never change in the same go as the output it judges, so nobody gets to move the goalposts.

## Cooks in one checkout

Lauren's guide says it plainly: parallel agents in one worktree, one copy of the repo on disk, overwrite each other. Mine shared one anyway, and they did, at least three times. A branch switch leaked into two other sessions. A history rewrite ran underneath live work. And two renames deleted live working directories, which was the worst of it.

Even on the days nothing got deleted, sharing cost me. Files changed underneath a cook, and its edits failed because the lines it was aiming at had moved. 377 times. That's about a fifth of all its omp edits.

So each cook gets its own copy of the repo now, and holds a lease on it so no other cook can work there.

## The version bump

Every app commit bumped the version in three files. So any two cooks working side by side were always going to conflict, and they did. The version hook got bypassed by hand 63 times.

Now cooks commit without a bump. The executive chef folds each finished slice into one commit on my local main, and the hook bumps the version once. Nothing leaves the machine until I say "push".

{% drawing "drawings/kitchens/psstack-push.svg" %}

## Hands and eyes

The studio has its own MCP server, a way for an agent to drive it. Before psstack, it had been driven by hand-written clients about 70 times. Now it's the cooks' hands and eyes. They walk through the studio's windows themselves, in both themes. There are more tastings and gates than I've told here, but they're written up in psstack's own repo, and that one's private.

## Why CI is my own Mac

A full hosted CI run costs $0.52. Sounds like nothing until you do the maths. The account's included compute covers about 34 full runs a month, which is one busy day of cooks. So CI is `ps check` on my Mac, and the hosted Windows check, at $0.03 a run, runs once per release.
