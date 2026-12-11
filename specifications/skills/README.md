---
title: Skills
summary: Reusable instruction bundles loaded on demand by coding sessions, rendered live from each SKILL.md on disk.
swipe: Skills
type: overview
status: shipped
availability: Every shipped jstack SKILL.md listed below is rendered directly into specifications/index.html at build time.
order: 16
skills:
  - .agents/skills/carmack-mode/SKILL.md
  - .agents/skills/changes/SKILL.md
  - .agents/skills/delete-comment/SKILL.md
  - jstack/skills/detective-chip/SKILL.md
  - .agents/skills/fast-checks/SKILL.md
  - .agents/skills/milestones/SKILL.md
  - .agents/skills/review-plan/SKILL.md
  - .agents/skills/review-work/SKILL.md
  - .agents/skills/speak-clearly/SKILL.md
  - .agents/skills/spec-lead/SKILL.md
  - .agents/skills/testing/SKILL.md
  - jstack/executive-chef/SKILL.md
  - .agents/skills/unslop/SKILL.md
related:
  - ../craft/README.md
  - ../chipolata/architecture.md
  - ../chiperus/README.md
updated: "2026-12-11"
author:
  by: Gemini
  model: google-ai-ultra/gemini-4-neon
---

Skills are project content, never permission. As set out in [Chipolata's architecture](../chipolata/architecture.md), a coding session sees only each skill's name and description until it asks to load the full body, and no skill can widen a session's launch grant.

Every entry below is read directly from its live `SKILL.md` file when `specifications/render.ts` builds the preview, so skills stay in one place with no duplicate copy under `specifications/`.
