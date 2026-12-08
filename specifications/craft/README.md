---
title: Craft
summary: How Open Coding Tools chooses the smallest complete change and proves it works.
swipe: Craft
type: overview
order: 15
related:
  - languages.md
  - stable-ids.md
  - ../jstack/README.md
  - ../chiperus/authority.md
  - ../documentation/README.md
updated: "2026-12-08"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## Start with the ==outcome==

Name what someone must be able to do, and what would prove they can. Start from the existing code and the specification.

If one unknown could change the plan, test it first, in the smallest way, against the real thing. A prototype answers that question. It is not finished work. Keep what the test supports and remove the experiment.

## Choose the ==change==

| Rule | When | Do this |
|---|---|---|
| `C-CHANGE-1` | Something that should work does not | Fix the first thing that broke. Keep the check that caught it. |
| `C-CHANGE-2` | The current code stands in the way of the work | Restructure only what blocks it, without changing behaviour. Check that move on its own. |
| `C-CHANGE-3` | You touch a file | Leave it better than you found it: fix every break of these rules in it, in the same change, whoever wrote it. This is the scout rule. Never drop the quality bar, and never treat a known problem as if it were not there. |
| `C-CHANGE-4` | You replace a part | Move everything that used the old one, then delete it. Do not leave the old path behind as a fallback. |
| `C-CHANGE-5` | A check refuses your work, or work it carries in | The check is right until shown wrong. Fix the work. Never weaken, skip or exempt a check to get past it. |

## Code ==style==

- `C-CODE-1` Keep decisions in plain functions that give the same result for the same input. Files, Git, the network, processes and clocks stay at the edges.
- `C-CODE-2` Keep state in typed records. Never write text and read it back to decide what happens next.
- `C-CODE-3` Check input where it enters. When a request is refused, say what would let it through.
- `C-CODE-4` Prefer one clear path, plain names and early returns. Add a helper only when it names a rule or keeps several callers the same. Comments say why, not what.
- `C-CODE-5` Add no copies, subprocesses, polling or dependencies the work does not need. Measure before you optimise.
- `C-CODE-6` Never simulate a crash. A crash test runs the real program to a named crash point and kills that process with SIGKILL there, then restarts the real program. The point is reached deterministically: the program kills itself when an environment variable names the point, or it reports reaching the point on a pipe the test holds and waits until the test kills that exact process. Never sleep and then kill, kill on a timer, or kill by name.

Each language has its own [style rules](languages.md). Every rule has an ID, such as `C-CODE-1` or `C-TS-2`, that never changes, so a finding can name the rule it breaks. A rule that is removed keeps its ID retired, never reused. Every ID in prose comes with its short title, as [stable IDs](stable-ids.md) sets out.

## Prove the ==result==

- `C-PROVE-1` After the last change, run the smallest check that shows the behaviour works.
- `C-PROVE-2` A check names its input, expected result and any tolerance, and is shown failing on a known wrong result, not just on a missing fixture.
- `C-PROVE-3` A look is for a judgement no command can make, never a stand-in for a missing or failed command.

A cook's own check is not independent review. The [candidate review contract](../jstack/architecture.md#review-and-land) ties checks and landing to the exact candidate, so a changed candidate needs new evidence.

## Who ==decides==

The chef decides the outcome and what agents may touch; agents choose how to build it. [Delegated authority](../chiperus/authority.md) sets out the details. Give each slice one cook and a result that can be checked, and start the next unblocked slice without waiting for routine approval. Report the evidence and anything still blocked, and never push or publish without the chef's approval.

## Specs, guides and ==plans==

- **Specs** say what each part must do and how that is proved.
- **[Guides](../documentation/README.md)** explain how to use what ships. Update both in the same slice when a change affects them.
- **Plans, decisions and evidence** stay in their own records, not in specs or guides.

The [jstack craft guide](../../jstack/craft.md) brings these practices to other kitchens, and the [worker rules](../../jstack/worker.md) say how a cook works inside a slice.
