---
id: PS-7
title: Patches load from a shared folder
area: studio
status: idea
owner: executive chef
agent: executive chef
estimate:
  range: "0.4-0.9"
  confidence: "3"
  why: Like the patch list slice, plus a file watcher; the risk is folder permissions
  by: executive chef
  at: "2026-11-30T12:00:00Z"
priority: null
created: "2026-11-30T12:00:00Z"
updated: "2026-11-30T12:00:00Z"
acceptance: []
suggestions:
  - id: s1
    by: executive chef
    at: "2026-11-30T12:00:00Z"
    kind: check
    text: A patch in the shared folder shows in the list beside your own, marked shared
    how: command
    command: npm test -- shared-folder
    state: open
  - id: s2
    by: executive chef
    at: "2026-11-30T12:00:00Z"
    kind: check
    text: A shared patch cannot be saved over; Save offers Save a copy
    how: command
    command: npm test -- shared-readonly
    state: open
  - id: s3
    by: executive chef
    at: "2026-11-30T12:00:00Z"
    kind: check
    text: A patch added to the folder appears within 2 seconds, without a reload
    how: command
    command: npm test -- shared-watch
    state: open
  - id: s4
    by: executive chef
    at: "2026-11-30T12:00:00Z"
    kind: check
    text: A missing or unreadable folder says so in one line, and your own patches still load
    how: command
    command: npm test -- shared-missing
    state: open
  - id: s5
    by: executive chef
    at: "2026-11-30T12:00:00Z"
    kind: check
    text: Shared patches read as yours do in the list, only marked shared
    how: look
    command: null
    state: open
log:
  - at: "2026-11-30T12:00:00Z"
    by: executive chef
    text: proposed
  - at: "2026-11-30T12:00:00Z"
    by: executive chef
    text: "estimated 0.4–0.9% of the week, confidence 3: Like the patch list slice, plus a file watcher; the risk is folder permissions"
---

Friends keep patches in one shared folder. The studio should list them beside your own, read only.

Proposed priority: P2. The chef sets it.
