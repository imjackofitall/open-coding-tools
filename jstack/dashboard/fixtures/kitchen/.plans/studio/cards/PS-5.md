---
id: PS-5
title: Preset names keep their accents
area: studio
status: review
owner: Ben
agent: codex
estimate:
  range: "0.1-0.2"
  confidence: "4"
  why: One finding and its test
  by: codex
  at: "2026-11-25T09:00:00Z"
priority: P2
created: "2026-11-25T09:00:00Z"
updated: "2026-11-30T11:00:00Z"
acceptance:
  - id: a1
    text: "A preset named Caf\u00e9 Se\u00f1or saves and loads with its accents"
    how: command
    command: npm test -- presets
    claim:
      result: pass
      evidence: ".scratch/test/presets.log"
      by: codex
      at: "2026-11-30T11:00:00Z"
      note: round trip of 40 names
    verified:
      result: pass
      by: Ben
      at: "2026-11-30T12:00:00Z"
      note: null
  - id: a2
    text: The preset list shows the accents, not question marks
    how: look
    command: null
    claim:
      result: pass
      evidence: ".scratch/look/presets-list.png"
      by: codex
      at: "2026-11-30T11:00:00Z"
      note: screenshot of the list
    verified: null
suggestions: []
log:
  - at: "2026-11-25T09:00:00Z"
    by: Ben
    text: created
  - at: "2026-11-28T09:00:00Z"
    by: Ben
    text: moved to ready
  - at: "2026-11-28T10:00:00Z"
    by: codex
    text: took it
  - at: "2026-11-30T11:00:00Z"
    by: codex
    text: moved to review
---

Ben's presets have French names. They came back as `Caf?`.
