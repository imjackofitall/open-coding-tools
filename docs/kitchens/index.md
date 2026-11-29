---
title: Kitchens
nav: Overview
summary: Two example kitchens built from jstack, shown in the abstract. Both serve the same chef from the same interface; they differ in what they cook, how a plate reaches main, and where their CI runs.
order: 0
---

A kitchen is one repo's rules, knives, map and lanes, built from [jstack](/jstack/) and running on an [orchestrator and agent harnesses](/jstack/orchestrator/). These two are real kitchens, described here only as examples: the detailed designs live in their own repos. They were designed from the chef's own past sessions, mined with pstack's `recall` and `automate-me` methods: parallel miners over Claude Code, omp and Codex history, one schema per session, and a rule counted only when two or more sessions showed it.

## Two kitchens, one interface

```mermaid
flowchart LR
  J[jstack] --> M[mstack: a CAD app kitchen]
  J --> P[psstack: an audio plugin kitchen]
  M -->|its dashboard becomes the kitchen display's core| J
  P -->|its knives return| J
```

| | mstack | psstack |
|---|---|---|
| Cooks | an iPad CAD app: a Swift engine, the app, a web API, a dashboard, a site | audio plugins in C++, a Rust studio app, a test host, a film recorder, an iPad port |
| Where the kitchen stands today | most of the kitchen exists: stations, a pool of Macs for CI, a merge queue, overnight seats, a dashboard | three git hooks and three skills; no stations, leases, status knife or dashboard |
| How a plate reaches main | through a local merge queue, tested in the pool | a local merge with one version bump; the chef says "push" |
| Where CI runs | the kitchen's own Macs, as self-hosted runners | this Mac; one hosted Windows check per release |
| The chef's sign-off list | paid model runs, device installs, acceptance, deploys | push, release, history rewrites, repo renames |

## What the sessions said, in both kitchens

| Correction | What the kitchen does about it |
|---|---|
| "Read the logs" | a status-claim gate: no run, queue or push state without a command run this turn |
| "Don't make me do it" | every unblock the chef did by hand becomes a knife |
| "Use the harness" and "don't use the harness" | the executive chef decides a fast path; a cook never bypasses one |
| "Send a reviewer" | the Review lane, by a cook that did not cook the plate |
| "Your memories mean nothing" | rules go into config, hooks and scripts, never agent memory |

## Both run on free CI

GitHub Pro's included Actions compute is one allowance for the whole account. Hosted macOS minutes cost about ten times Linux, so both kitchens keep their heavy checks on their own machines.

```mermaid
xychart-beta
  title "mstack's month of CI: what hosted macOS would cost (USD)"
  x-axis ["self-hosted pool, today", "same minutes on hosted macOS"]
  y-axis "USD a month" 0 --> 300
  bar [0, 290]
```

The pages: [mstack](/kitchens/mstack/) and [psstack](/kitchens/psstack/).
