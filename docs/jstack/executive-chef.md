---
title: Executive chef and cooks
nav: Executive chef and cooks
summary: The loop the coordinator runs, the verification lanes every plate passes, and two statecharts drawn from checked TLA+ models. A plate never reaches main untasted, and a cook that loses its station stops.
order: 2
---

## The loop

The executive chef cooks nothing. It runs this loop until the order is done or the kitchen's gate is reached:

1. State the order as a checkable predicate.
2. Split it into slices. One cook per slice, one station each.
3. Send every plate through the verification lanes, run by cooks who did not cook it.
4. Integrate in the kitchen's way: a merge queue, or a local merge with one version bump.
5. Every 30 to 60 minutes, run a line check: look at each cook's side effects (commits, logs, the lease heartbeat). A stuck cook is replaced by a fresh one with the same brief.
6. Write one decision-trail row per decision: `ts, phase, decision, why, evidence, result`.
7. Stop at the kitchen's gate (merge, or push) and give the chef a report, pictures first.

Generic playbooks fill in the kitchen's steps: resume a slice, integrate, release, run status, research to a doc, bisect reds, handover, pause safely, tidy, the sous chef's review.

## A plate's life

Generated from `models/plate/Plate.tla` by pstack's `statechart`. TLC checked every reachable state: nothing reaches main until every lane passed, only the chef sends a plate out, and no stuck cook is waited on after plating.

{% chart "models/plate/Plate.mmd", "A plate's life. Tan: in the kitchen. Orange: a cook gone quiet. Teal: tasting. Blue: the chef's part." %}

## Verification lanes

Every lane reports `PASS`, `ISSUES` or `BLOCKED` with the commit and the command. Inconclusive is not a pass.

| Lane | Always runs |
|---|---|
| Gates | the kitchen's `check` |
| Invariants | Requirement tests and Bend 2 proofs for the touched parts |
| Live | the verification skill drives the real surface |
| Review | a cook who did not write it audits the diff, briefed without the author's conclusions |

Kitchens add their own lanes: validators, audio, a simulator, a DAW.

## A station when a cook goes quiet

A station is a worktree with a lease. When a cook goes quiet, the executive chef reclaims the lease and gives the station to a fresh cook with the same brief. The rule: only the cook holding the lease edits the station.

One model, `models/station/Station.tla`, told one part at a time. Each chart is a scene of the same model, checked by TLC against the same rule, so no chart has more than six states. The whole model, both cooks from a free station, is checked too.

One cook, and nobody steps in. The cook can go quiet and wake while it still holds the lease:

{% chart "models/station/OneCook.mmd", "One cook. Tan: the normal path. Orange: recovery." %}

The executive chef reclaims the lease of a quiet cook. First without the guard: the cook wakes and carries on without checking its lease. TLC finds the break in four steps.

{% chart "models/station/ReclaimNoCheck.mmd", "Without the lease check. Red: a state that breaks the rule. Dashed blue border: the shortest path to it." %}

> Shortest path to the break: the station is free. Cook A takes the station. Cook A goes quiet. The executive chef reclaims the lease. Cook A wakes and edits without checking, on a station it no longer holds.

The same scene with the guard that jstack's `worker.md` requires: a cook checks its lease before its next edit, and stops when the lease is gone.

{% chart "models/station/Reclaim.mmd", "With the lease check. Tan: the normal path. Orange: recovery. The cook stops; no state breaks the rule." %}

Last, a fresh cook takes the station, starting where the lease was reclaimed. Whichever wakes or plates first, cook A never edits again.

{% chart "models/station/Replace.mmd", "A fresh cook takes over. Orange: recovery. Every state keeps the rule." %}

`npm run charts -- --check` regenerates every chart from its model and fails if a committed chart has drifted.
