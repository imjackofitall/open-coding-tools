---
title: psstack
summary: An example kitchen for an audio plugin studio. It starts nearly empty, so psstack is built from jstack almost whole. Its worst failures came from cooks sharing one station; its local Mac is the CI.
order: 2
dog: trotting
---

psstack is the kitchen for my audio plugin studio. It starts nearly empty, so it's built from jstack almost whole. Its worst failures came from cooks sharing one station, and its CI is the local Mac.

## The kitchen

I'm the chef, the studio's developer. The executive chef is a coordinator skill with this kitchen's playbooks. One cook takes each slice, in a worktree with a lease, all under one stations folder. Orders come from a plan index, slice folders with their verify scripts, and an issue list.

The knives are one `ps` CLI with jstack's verbs, plus build, validate, verify and sync. For hands and eyes, cooks use the studio's own MCP server and walk its windows in both themes, with a Feature Map to find their way.

Tasting is the jstack kitchen display, with release, validator, audio and film modules. The sous chef keeps a fault log, grouped by cause.

## How a plate reaches main

{% drawing "drawings/kitchens/psstack-push.svg" %}

Every app commit bumps the version in three files, so parallel cooks would always conflict. So cooks commit without a bump, the executive chef squashes each slice onto local main, and the hook bumps once.

## What the sessions showed

I mined 23 Claude Code sessions and 12 omp sessions, about 735 MB over two weeks. Codex had none.

The worst of it was cooks sharing one checkout. A branch switch leaked into two other sessions. A history rewrite ran under live work. Two renames deleted live working directories. That's at least 3 overlaps.

Edits failed on stale anchors when files changed underneath them: 377 failures, about 20% of omp edits. The version hook was bypassed by hand 63 times. The studio's own MCP was driven by hand-written clients about 70 times.

And once, the film checks passed while I heard a muddy mix and an inaudible filter. I ended that session.

## The tastings

Every slice gets three. The gates run `ps check`: cargo test, cmake and ctest, and the design lint. The invariants run the Bend 2 proofs and conformance tests. And a review is a diff audit by a cook that didn't cook it.

The rest run when the change calls for them. A plugin change goes through the VST3, pluginval and AU validators, through the GUI session, under one machine-wide lock. A change that touches Windows gets Windows on Mac: a MinGW build and render parity under Wine. A UI change gets live window walks at real sizes, in both themes, in the hosted editor.

A sound change gets the audio tasting: golden render parity and producer-ear thresholds. A check and the output it judges never change together.

## The cost of turning on hosted CI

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
