---
title: Sketchbook
summary: Sketchbook supplies the shared visual language, components and drawing rules.
swipe: Sketchbook
type: overview
status: shipped
availability: The shared design package, artwork and renderer exist in this repo.
order: 90
related:
  - ../documentation/README.md
updated: "2026-12-05"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## Shared ==design==

The [design package](../../packages/design/README.md) owns typography, themes, tables, callouts, diagrams and document rendering across Open Coding Tools. The [documentation site](../documentation/README.md) and standalone specification views use that package. A shared presentation defect belongs in the design package; keep meaning and content in the page or drawing that owns them.

The [prototype block](../../packages/design/kit/prototype.ts) shows a local HTML example at its real viewport sizes.

## ==Drawings== and characters

Use the [drawing guide](../../docs/jstack/diagrams.md) for diagram and SVG choices. Use [role colours](../../docs/colours.json) consistently, pair colour with labels, and check the result at desktop and phone widths in light and dark modes. Keep drawing sources next to the pages that use them, not inside generated HTML.

[Chipolata's mascot reference](../../jstack/mascot/README.md) defines the canonical dachshund art and poses.
