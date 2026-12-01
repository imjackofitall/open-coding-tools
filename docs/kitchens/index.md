---
title: Kitchens
nav: Overview
summary: Two example kitchens built from jstack. Both serve the same chef from the same interface and differ in what they cook, how a plate reaches main, and where their CI runs.
order: 0
---

A kitchen is one repo's rules, knives, map and tastings, built from [jstack](/jstack/) and running on an [orchestrator and agent harnesses](/jstack/orchestrator/). I run two. They're real kitchens, shown here as examples, and their detailed designs live in their own repos.

Neither started from a blank page. Both were designed from my past sessions, mined with pstack's `recall` and `automate-me` methods: parallel miners over my Claude Code, omp and Codex history, one schema per session. A rule only counted when two or more sessions showed it.

## Two kitchens, one interface

{% drawing "drawings/kitchens/two.svg" %}

[mstack](/kitchens/mstack/) cooks an iPad CAD app: a Swift engine, the app, a web API, a dashboard and a site. Most of its kitchen already exists: stations, a pool of Macs for CI, a merge queue, overnight seats and a dashboard. A plate reaches main through a local merge queue, tested in the pool, and CI runs on the kitchen's own Macs as self-hosted runners. It waits on me for paid model runs, device installs, acceptance and deploys.

[psstack](/kitchens/psstack/) cooks audio plugins in C++, a Rust studio app, a test host, a film recorder and an iPad port. Its kitchen is nearly empty: three git hooks and three skills, and no stations, leases, status knife or dashboard yet. A plate reaches main as a local merge with one version bump, and goes no further until I say "push". CI runs on my Mac, with one hosted Windows check per release. It waits on me for push, release, history rewrites and repo renames.

## What the sessions said, in both kitchens

Some corrections came up in both repos, so both kitchens answer them the same way.

"Read the logs." So there's a status-claim gate: no run, queue or push state without a command run this turn.

"Don't make me do it." Every unblock I did by hand becomes a knife.

"Use the harness", and also "don't use the harness". So the executive chef decides on a fast path, and a cook never bypasses one.

"Send a reviewer." The review tasting is done by a cook that didn't cook the plate.

"Your memories mean nothing." Rules go into config, hooks and scripts, never agent memory.

## Both run on free CI

GitHub Pro's included Actions compute is one allowance for the whole account. Hosted macOS minutes cost about ten times Linux, so both kitchens keep their heavy checks on their own machines. For mstack, that's the difference between nothing and $290 a month.

```mermaid
xychart-beta horizontal
  accTitle: What hosted macOS would cost mstack
  accDescr: The self-hosted pool costs $0 a month; the same minutes on hosted macOS would cost $290.
  title "mstack's month of CI: what hosted macOS would cost (USD)"
  x-axis ["self-hosted pool, today", "same minutes on hosted macOS"]
  y-axis "USD a month" 0 --> 300
  bar [0, 290]
```
