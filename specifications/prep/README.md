---
title: Prep
summary: Prep sets up the Open Coding Tools checkout or an adopted kitchen and reports what each step did.
swipe: Prep
type: overview
status: shipped
availability: The implementation and terminal views exist under jstack/prep/.
order: 70
related:
  - ../jstack/README.md
  - ../dashboard/README.md
  - resume-undo.md
updated: "2026-12-06"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## Two setup ==routes==

For a kitchen, Prep copies the shared [jstack](../jstack/README.md) parts, wires gates and sets up the [kitchen display](../dashboard/README.md). For the source checkout, it sets up the workshop used to build and check the tools. The run sheet lists the commands, writes and network use before the work that needs them. A dry run previews those changes without applying them.

[Setup, resume and undo](resume-undo.md) explains what a dry run leaves untouched, when rerunning carries on a kitchen setup and what undo preserves.

## The ==run== and the view

The runner owns setup decisions and commands. The plain and interactive views consume the same events; they do not run commands or invent progress. Refusals, failed steps and interruption remain distinct from completion. Prep does not supervise agents or decide what work a kitchen should run.

[Prep's seams](../../jstack/prep/SEAMS.md) define the routes, event fields, exit codes and records. The [artist brief](../../jstack/prep/brief.md) defines the terminal surfaces and their visual proof.
