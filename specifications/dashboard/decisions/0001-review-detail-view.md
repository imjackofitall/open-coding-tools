---
title: Review detail view
summary: Whether the display shows a candidate's review detail itself, or links to Dagu's run view.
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

A card in [review](../../jstack/architecture.md#review-and-land) needs its pinned diff, findings, checks, disposition and landed commit in view, plus the run's logs and downloads. Should the display build that view itself?

## The ==proposal==

Show the candidate's summary on its card, and link to the owning run view for logs and downloads. Trial [Dagu](https://docs.dagu.sh/overview/web-ui) as that run view.

## What it ==must not== become

Dagu is not a second board, a cook scheduler or a source of approval. A missing build or expired run is shown as missing. A staged release bundle does not depend on how long Dagu keeps a run.
