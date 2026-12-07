---
title: Review detail view
summary: The display shows a candidate's review detail itself, with each run's logs and downloads from jstack's records.
swipe: Review
type: decision
status: proposed
order: 90
related:
  - ../README.md
  - ../../jstack/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==question==

A card in [review](../../jstack/architecture.md#review-and-land) needs its pinned diff, findings, checks, verdict and landed commit in view, plus the run's logs and downloads. Should the display build that view itself?

## The ==proposal==

Show the candidate's summary on its card. Behind it, show a view of each run: gate runs, checks and verification, with their logs and downloads. The view reads from jstack's own records. jstack doesn't use Dagu, as [its decision](../../jstack/decisions/0001-dagu.md) sets out. So the display builds this view itself.

## What it ==must not== become

The run view is not a second board, a cook scheduler or a source of approval. It only shows what jstack recorded. A run whose evidence jstack no longer keeps is shown as missing.
