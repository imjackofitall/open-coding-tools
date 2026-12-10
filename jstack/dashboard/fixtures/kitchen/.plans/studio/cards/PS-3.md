---
id: PS-3
title: Export a patch as a file
area: studio
status: ready
owner: Ben
agent: null
estimate:
  range: "0.1-0.2"
  confidence: "4"
  why: Like the Save slice measured last week
  by: claude
  at: "2026-11-27T14:00:00Z"
priority: P1
created: "2026-11-27T14:00:00Z"
updated: "2026-11-30T09:00:00Z"
acceptance:
  - id: a1
    text: Export writes a .syx file that loads back with the same values
    how: command
    command: npm test -- export
    claim: null
    verified: null
  - id: a2
    text: The Export button sits beside Save and reads the same
    how: look
    command: null
    claim: null
    verified: null
suggestions: []
log:
  - at: "2026-11-27T14:00:00Z"
    by: Ben
    text: created
  - at: "2026-11-30T09:00:00Z"
    by: Ben
    text: moved to ready
---

I want to hand a patch to a friend without them installing anything. One file, standard SysEx.
