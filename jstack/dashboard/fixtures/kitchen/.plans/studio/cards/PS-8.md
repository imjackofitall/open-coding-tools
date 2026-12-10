---
id: PS-8
title: "Milestone: one real patch shared in the studio"
area: studio
status: doing
owner: spec-lead
agent: cook-shared-patch
estimate:
  range: "0.5-1"
  confidence: "2"
  why: One patch once export works; main risk is the shared folder's permissions
  by: spec-lead
  at: "2026-11-28T09:00:00Z"
priority: null
created: "2026-11-28T09:00:00Z"
updated: "2026-11-29T10:00:00Z"
archived: null
acceptance:
  - id: a1
    text: The studio opens the shared folder with the real account (R-PEX-3 core)
    how: command
    command: npm test -- shared-folder --account real --timeout 120000 --reporter verbose
    claim: null
    verified: null
  - id: a2
    text: The shared patch loads at its landed commit
    how: command
    command: npm test -- shared-load
    claim: null
    verified: null
  - id: a3
    text: The checks are green after the landing
    how: command
    command: npm test
    claim: null
    verified: null
  - id: a4
    text: "No person moved the card: the trail shows only the cooks' moves"
    how: command
    command: npm test -- trail-moves
    claim: null
    verified: null
  - id: a5
    text: Ben confirms the only manual steps were signatures
    how: look
    command: null
    why: Only Ben knows which steps he took by hand
    claim: null
    verified: null
suggestions: []
log:
  - at: "2026-11-28T09:00:00Z"
    by: spec-lead
    text: proposed
  - at: "2026-11-29T09:00:00Z"
    by: spec-lead
    text: moved to ready
  - at: "2026-11-29T10:00:00Z"
    by: cook-shared-patch
    text: took the card
---

Problem: every patch so far was shared by hand, so nothing shows the studio shares one through the real shared folder.

Outcome: a friend opens the shared folder and plays the patch Ben exported, with no person copying it.

Scope: one patch. Needs PS-3 (Export a patch as a file).

## Slices

- Share one exported patch through the real folder

Proposed priority: P0. The chef sets it.
