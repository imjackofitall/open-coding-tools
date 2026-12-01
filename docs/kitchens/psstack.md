---
title: psstack
summary: An example kitchen for an audio plugin studio. It starts nearly empty, so psstack is built from jstack almost whole. Its worst failures came from cooks sharing one station; its local Mac is the CI.
order: 2
dog: trotting
---

## The kitchen

| jstack | In this kitchen |
|---|---|
| Chef | the studio's developer |
| Executive chef | a coordinator skill with this kitchen's playbooks |
| Cooks and stations | one cook per slice, each in a worktree with a lease under one stations folder |
| Orders from the floor | a plan index, slice folders with their verify scripts, an issue list |
| Knives | one `ps` CLI with jstack's verbs, plus build, validate, verify and sync |
| Hands and eyes | the studio's own MCP server and window walks in both themes, with a Feature Map |
| Tasting | the jstack kitchen display with release, validator, audio and film modules |
| Sous chef | a fault log, grouped by cause |

## How a plate reaches main

{% drawing "drawings/kitchens/psstack-push.svg" %}

Every app commit bumps the version in three files, so parallel cooks would always conflict. Cooks commit without a bump; the executive chef squashes each slice onto local main and the hook bumps once.

## What the sessions showed

Mined from 23 Claude Code sessions and 12 omp sessions (about 735 MB over two weeks). Codex had none.

| Finding | Evidence |
|---|---|
| Cooks shared one checkout: a branch switch leaked into two other sessions, a history rewrite ran under live work, two renames deleted live working directories | at least 3 overlaps |
| Edits failed on stale anchors when files changed underneath | 377 failures, about 20% of omp edits |
| The version hook bypassed by hand | 63 times |
| The studio's own MCP driven by hand-written clients | about 70 times |
| Film checks passed while the chef heard a muddy mix and an inaudible filter | 1 session, ended by the chef |

## Verification lanes

| Lane | Runs | When |
|---|---|---|
| Gates | `ps check`: cargo test, cmake and ctest, the design lint | every slice |
| Invariants | Bend 2 proofs and conformance tests | every slice |
| Validators | VST3, pluginval and AU validators, through the GUI session, under one machine-wide lock | plugin changes |
| Windows on Mac | a MinGW build and render parity under Wine | Windows-affecting changes |
| Live | window walks at real sizes, both themes, the hosted editor | UI changes |
| Audio | golden render parity and producer-ear thresholds; a check and the output it judges never change together | sound changes |
| Review | a diff audit by a cook that did not cook it | every slice |

## Cost of turning on hosted CI

```mermaid
xychart-beta horizontal
  accTitle: Hosted CI per run
  accDescr: A Windows check per release costs $0.03 a run; full CI on every push costs $0.52.
  title "Hosted CI per run (USD)"
  x-axis ["Windows check per release", "full CI on every push"]
  y-axis "USD" 0 --> 0.6
  bar [0.03, 0.52]
```

At $0.52 a run, the account's included compute covers about 34 full runs a month: one busy day of cooks. So the kitchen's CI is `ps check` on the Mac, and the hosted Windows check runs once per release.
