---
title: psstack
summary: An example kitchen for an audio plugin studio. It starts nearly empty, so psstack is built from jstack almost whole. Its worst failures came from cooks sharing one station; its local Mac is the CI.
order: 2
dog: trotting
---

Once, the film checks passed while I heard a muddy mix and an inaudible filter. I ended that session.

That's psstack, the kitchen for my audio plugin studio: plugins in C++, a Rust studio app, a test host, a film recorder and an iPad port. It starts nearly empty, with three git hooks and three skills, so it's built from jstack almost whole. In psstack, a sound change gets its own tasting, golden render parity and producer-ear thresholds, and a check and the output it judges never change together.

## Cooks in one checkout

I mined 23 Claude Code sessions and 12 omp sessions, about 735 MB over two weeks. Codex had none.

Lauren's guide says it plainly: parallel agents in one worktree overwrite each other. Mine did, at least 3 times. A branch switch leaked into two other sessions. A history rewrite ran under live work. Two renames deleted live working directories. That was the worst of it.

So each cook gets its own worktree, with a lease so no other cook works there. Edits had also failed on stale anchors when files changed underneath them, 377 times, about 20% of omp edits.

## The version bump

Every app commit bumps the version in three files, so parallel cooks would always conflict. The version hook was bypassed by hand 63 times.

So cooks commit without a bump, the executive chef squashes each slice onto local main, and the hook bumps once. Nothing leaves the machine until I say "push".

{% drawing "drawings/kitchens/psstack-push.svg" %}

The studio's own MCP server had been driven by hand-written clients about 70 times. In psstack it's the cooks' hands and eyes: they walk the studio's windows in both themes. The rest of the kitchen, every tasting and gate, is in [the psstack spec](https://github.com/imjackofitall/open-coding-tools/blob/main/plans/psstack-spec.md).

## Why CI is the local Mac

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
