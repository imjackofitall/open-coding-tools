---
id: PS-2
title: Board opens fast
area: studio
status: idea
owner: Ben
agent: null
estimate:
  range: "0.3-0.7"
  confidence: "2"
  why: A first measure of the board; no timing of it yet
  by: claude
  at: "2026-11-28T10:00:00Z"
created: "2026-11-28T10:00:00Z"
updated: "2026-11-30T08:00:00Z"
acceptance:
  - id: a1
    text: The board opens in under 100 ms
    how: command
    command: npm run measure -- board
    claim: null
    verified: null
suggestions:
  - id: s1
    by: claude
    at: "2026-11-30T08:00:00Z"
    text: Add a check that the first frame is under 150 KB, as the other modules have
    state: open
log:
  - at: "2026-11-28T10:00:00Z"
    by: Ben
    text: created
  - at: "2026-11-29T11:00:00Z"
    by: Ben
    text: moved to shaping
  - at: "2026-11-30T08:00:00Z"
    by: claude
    text: suggested s1
---

Proposed priority: P0.

The board is the first thing I open in the morning. It should be there before I've finished reaching for the coffee.

- Measure it the way `baseline/measure.mjs` does.
- Budget: 100 ms for the page, warm.
