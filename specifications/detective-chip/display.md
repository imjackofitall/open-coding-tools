---
title: Display
summary: Detective Chip's pane. A cook's pane, read-only, with her investigation, her evidence and her report.
swipe: Display
type: contract
status: specified
availability: Specified, not built. In Dog Pen she appears with the kitchen's cooks while she runs.
order: 57
related:
  - README.md
  - architecture.md
  - api-contract.md
  - ../chipolata/display.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==pane==

[Detective Chip](README.md) uses [Chipolata's pane](../chipolata/display.md) as a cook does: no composer, the same keys and colours, and Chip at the bottom right in her deerstalker. Only the parts below differ.

| Part | What it shows |
|---|---|
| **Header** | Detective Chip, the kitchen, whether this is a feature investigation or a fault review, and the pinned commit. |
| **Chat** | One line for each file she reads and each command she runs, and each finding as she proves it: its category, title and the evidence line. |
| **Status strip** | First row: what she is doing, **Investigator**, and how many findings so far. Second row: context used and the model. |

| State | When |
|---|---|
| **Investigating** | She is reading, running commands and proving findings. |
| **Reporting** | She has handed in and jstack is checking her report. |
| **Refused** | jstack refused the report. The pane lists each reason, and she goes on correcting it. |
| **Reported** | jstack accepted the report. The pane shows each finding, with where it went, Idea or proposed requirement, once filing exists; then for a fault review the rows given a cause, the rows linked, and the sample of hand-ins for the chef to look at. |
| **Clear** | The report was empty: no findings, causes, links or sample. |

**Reported** and **Clear** are final: the process ends and the pane stays until the chef closes it.

```requirements
story: As the chef, I want to see what she found and where it went, so that I know what's waiting for me and what isn't.
items:
  - { id: R-DCDISP-1, when: "Detective Chip hands in a report that jstack files", then: "her pane shows each finding with whether it became an Idea or a proposed requirement, and says clear only when the report was empty", status: planned }
```
