---
title: psstack
summary: The kitchen for my audio plugin studio. It started nearly empty, so it's built from jstack almost whole. Its worst failures came from cooks sharing one station, and its CI is my own Mac.
order: 2
dog: trotting
---

Once, the film checks passed while I heard a muddy mix and an inaudible filter. I ended that session.

That's psstack, the kitchen for my audio plugin studio: plugins in C++, a Rust studio app, a test host, a film recorder and an iPad port. It started nearly empty, with three git hooks and three skills, so it's built from jstack almost whole.

So in psstack, a change to the sound gets a tasting of its own. Its renders have to match the golden renders, and it has to clear thresholds set by a producer's ear. And a check never changes together with the output it judges.

## Cooks in one checkout

I mined 23 Claude Code sessions and 12 omp sessions, about 735 MB over two weeks. Codex had none.

Lauren's guide says it plainly: parallel agents in one worktree overwrite each other. Mine did, at least 3 times. A branch switch leaked into two other sessions. A history rewrite ran under live work. And two renames deleted live working directories. That was the worst of it.

So now each cook gets its own worktree, with a lease so no other cook works there. Sharing had cost more than that, too. When files changed underneath a cook, its edits failed on stale anchors, 377 times. That's about 20% of all omp edits.

## The version bump

Every app commit bumps the version in three files, so cooks working in parallel would always conflict. The version hook was bypassed by hand 63 times.

So cooks commit without a bump. The executive chef squashes each slice onto local main, and the hook bumps once. Nothing leaves the machine until I say "push".

{% drawing "drawings/kitchens/psstack-push.svg" %}

The studio has its own MCP server, and it had been driven by hand-written clients about 70 times. In psstack it's the cooks' hands and eyes: they walk through the studio's windows in both themes. The rest of the kitchen, every tasting and gate, is in [the psstack spec](https://github.com/imjackofitall/open-coding-tools/blob/main/plans/psstack-spec.md).

## Why CI is my own Mac

```mermaid
xychart-beta horizontal
  accTitle: Hosted CI per run
  accDescr: A Windows check per release costs $0.03 a run; full CI on every push costs $0.52.
  title "Hosted CI per run (USD)"
  x-axis ["Windows check per release", "full CI on every push"]
  y-axis "USD" 0 --> 0.6
  bar [0.03, 0.52]
```

At $0.52 a run, the account's included compute covers about 34 full runs a month. That's one busy day of cooks. So the kitchen's CI is `ps check` on the Mac, and the hosted Windows check runs once per release.
