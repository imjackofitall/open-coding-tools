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

## Durable ==operations==

Every defect the independent reviews found in jstack levels 2 and 3 broke one of these. Check a diff against them before it is handed in.

- `C-DUR-1` Record before effect. Write the operation's record, durably, before the effect it names, and make the effect safe to repeat. A repeat of the same request returns the first receipt and changes nothing; a different request under the same ID is refused `conflict`.
- `C-DUR-2` Check before the point of no return. Prove every step after it can succeed (a dry run, a lock, a branch check) before the step that cannot be undone, such as moving a ref.
- `C-DUR-3` Recovery finishes from the record. After a kill at any point, the next caller finishes or undoes the operation from what was written, records each compensation as it is made, and appends each event once.
- `C-DUR-4` No decision lives only in memory. Anything a restart must remember, a held landing, a waiting scope, a park, is in a record the restart reads.
- `C-DUR-5` Every outcome has a next step. Each way a run can end leads to an action or a notice to the chef, said once. Nothing ends silently or repeats forever.
- `C-DUR-6` Long work runs on its own clock. A job that outlives its request runs on a context that request's deadline cannot cancel (`context.WithoutCancel` in Go), holds no lock another caller waits on, and is answered before it starts.
- `C-DUR-7` Authority is checked on every route. A revocation, a rescope or a kitchen switch-off is read by every write, not one. Missing evidence refuses; it never passes by default.
- `C-DUR-8` Untrusted input stays outside. Code from a candidate runs only in the runner's sandbox, and nothing it controls, such as `.gitattributes` or an environment variable, decides what is checked or where it lands.
- `C-DUR-9` A process is named by more than its ID. Kill or trust a process only when its ID, start time and boot session all match the record, read under a fixed locale and time zone.

Source: [Go: `context.WithoutCancel`](https://pkg.go.dev/context#WithoutCancel), jstack levels 2 and 3 reviews (`.plans/briefs/reviews/`).

## Prove the ==result==

- `C-PROVE-1` After the last change, run the smallest check that shows the behaviour works.
- `C-PROVE-2` A check names its input, expected result and any tolerance, and is shown failing on a known wrong result, not just on a missing fixture.
- `C-PROVE-3` A look is for a judgement no command can make, never a stand-in for a missing or failed command.
- `C-PROVE-4` Run the test with the fix taken out and see it fail before you commit, every time. Judging that it would fail is not enough.
- `C-PROVE-5` Assert the exact refusal code and that nothing changed, not just that some refusal happened. Tie evidence to the commit it covers.
- `C-PROVE-6` Test through the product's own route. A test-only route that skips the product's path proves the test, not the product.
- `C-PROVE-7` Give each test its own temporary folder, port and stage. Two runs at once must not see each other.
  Use a fixture repository when a test finds its kitchen through Git. Use a fixture account when it looks up an installation or host inventory. Tests must not read or write the real kitchen's binding, records or plans, or the real account's installation or inventory.
- `C-PROVE-8` When a test fails, read the product's own records (trail, events, the stage's pane logs) before changing anything. The test may be the one that is wrong.

## Rules from ==review==

These rules grow from the work. Each time an independent review finds a defect:

1. The reviewer names the rule it breaks by ID, such as Record before effect (C-DUR-1).
2. A defect that breaks no rule here adds one, with a new ID, in the same change that fixes it, and its source names the review.
3. Before a cook hands in, it reads its own diff against Code style, Durable operations and Prove the result, and lists in its report each rule the diff touches and where the diff keeps it.

So a kind of defect is caught once by a reviewer, and after that by the cook before review.

A cook's own check is not independent review. The [candidate review contract](../jstack/architecture.md#review-and-land) ties checks and landing to the exact candidate, so a changed candidate needs new evidence.

## Ready to ==build==

Anything the chef will look at, a screen, a page, a figure in a spec or a mockup, is built only once it is ready. These rules stop a miss he has already named from reaching him again.

- `C-READY-1` Requirements come first. Before a cook starts, its brief lists every requirement for what the chef will see, in his words. Each requirement names the check that proves it.
- `C-READY-2` An independent reviewer reads that list before the cook starts. They confirm each requirement can be tested, and that every standing rule below that applies is on the list.
- `C-READY-3` Standing rules for what the chef sees:
  - Real content only, true word for word. Each actor does only its real job.
  - Nothing hidden: every action names its target.
  - One form per kind of thing, at one height unless the content needs more.
  - A status is a glyph and the step in plain words. A bare state word, such as "Working", never stands alone.
  - A spec shows only the design, each thing once or grouped, for a reader who did not build it.
  - Plain words: no tooling narration, no internal names.
  - A terminal screen matches a real Ghostty capture in cell size, Chip's size and place, and colour.

  A script checks each rule that a script can check, before anyone opens the work for the chef. A fresh reader scores the rest with the first-look questions.
- `C-READY-4` Every correction the chef makes becomes one of the standing rules (C-READY-3) the same day, with its check, so the same miss cannot reach him twice.
- `C-READY-5` One round is the target. Work the chef has sent back twice stops. Its requirements are rewritten and reviewed again before any more is built.

## Who ==decides==

The chef decides the outcome and what agents may touch; agents choose how to build it. [Delegated authority](../chiperus/authority.md) sets out the details. Give each slice one cook and a result that can be checked, and start the next unblocked slice without waiting for routine approval. Report the evidence and anything still blocked, and never push or publish without the chef's approval.

## Specs, guides and ==plans==

- **Specs** say what each part must do and how that is proved.
- **[Guides](../documentation/README.md)** explain how to use what ships. Update both in the same slice when a change affects them.
- **Plans, decisions and evidence** stay in their own records, not in specs or guides.

The [jstack craft guide](../../jstack/craft.md) brings these practices to other kitchens, and the [worker rules](../../jstack/worker.md) say how a cook works inside a slice.
