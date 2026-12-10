---
title: Display
summary: Detective Chip's pane. A cook's pane, read-only, with her investigation, her evidence and her report.
swipe: Display
type: contract
status: specified
availability: Specified, not built. In Play Pen she appears with the kitchen's cooks while she runs.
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

[Detective Chip](README.md) uses [Chipolata's pane](../chipolata/display.md) as a cook does: no composer and the same keys and colours. In Ghostty, Chip appears at the bottom right in her deerstalker. Only the parts below differ.

| Part | What it shows |
|---|---|
| **Header** | Detective Chip, the kitchen, whether this is a feature investigation or a fault review, and the pinned commit. |
| **Chat** | One line for each file she reads and each command she runs, with its exit code. One line for each finding as she proves it, with its category and title. File contents, command output and evidence never appear, as [what she may touch](architecture.md#what-she-may-touch) sets out. |
| **Status strip** | Two rows. The first shows what she is doing, **Investigator**, and how many findings so far. The second shows context used and the model. |

| State | When |
|---|---|
| **Investigating** | She is reading, running commands and proving findings. |
| **Reporting** | She has handed in and jstack is checking her report. |
| **Hand-in refused** | jstack refused her hand-in. The pane lists each reason, and she goes on correcting it. This is not an investigation that ends `refused`. |
| **Reported** | jstack accepted the report. Once filing exists, the pane shows each finding and where it went, as an Idea or a proposed requirement. For a fault review, it then shows the rows given a cause, the rows linked, and jstack's sample of landings for the chef to look at. |
| **Clear** | The report was empty, with no findings and no causes. A fault review still shows jstack's sample. |

**Reported** and **Clear** are final. The process ends, and the pane stays until the chef closes it. An investigation that ends `refused`, after her third stop, has no running pane. Chiperus tells the chef in its report.

```requirements
story: As the chef, I want to see what she found and where it went, so that I know what's waiting for me and what isn't.
items:
  - { id: R-DCDISP-1, when: "Detective Chip hands in a report that jstack files", then: "her pane shows each finding with whether it became an Idea or a proposed requirement, says clear only when the report was empty, and never shows a file's contents, a command's output or a security finding's evidence", status: planned }
```
