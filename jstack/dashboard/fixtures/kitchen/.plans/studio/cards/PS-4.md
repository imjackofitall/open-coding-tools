---
id: PS-4
title: Undo for knob moves
area: studio
status: doing
owner: Ben
agent: claude
estimate:
  range: "0.3-0.7"
  confidence: "3"
  why: An app feature slice with its UI tests
  by: claude
  at: "2026-11-26T09:00:00Z"
priority: P0
created: "2026-11-26T09:00:00Z"
updated: "2026-11-30T10:00:00Z"
acceptance:
  - id: a1
    text: Cmd+Z undoes the last knob move, Shift+Cmd+Z redoes it
    how: command
    command: npm test -- undo
    claim:
      result: pass
      evidence: "https://github.com/example/studio/commit/4f1c2ab"
      by: claude
      at: "2026-11-30T10:00:00Z"
      note: "12 of 12 undo tests pass"
    verified: null
  - id: a2
    text: Holding a knob and letting go is one undo step, not hundreds
    how: look
    command: null
    claim: null
    verified: null
suggestions: []
log:
  - at: "2026-11-26T09:00:00Z"
    by: Ben
    text: created
  - at: "2026-11-29T09:00:00Z"
    by: Ben
    text: moved to ready
  - at: "2026-11-29T10:00:00Z"
    by: claude
    text: took it
  - at: "2026-11-30T10:00:00Z"
    by: claude
    text: claimed a1 pass
---

Every knob move should be undoable. A drag is one step.
