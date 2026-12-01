---
title: Executive chef and cooks
nav: Executive chef and cooks
summary: The loop the coordinator runs, the verification lanes every plate passes, a plate's life, and what happens to a station when its cook goes quiet. A plate never reaches main untasted, and a cook that loses its station stops.
order: 2
---

## The loop

The executive chef cooks nothing. It runs this loop until the order is done or the kitchen's gate is reached:

1. State the order as a checkable predicate.
2. Split it into slices. One cook per slice, one station each.
3. Send every plate through the verification lanes, run by cooks who did not cook it.
4. Integrate in the kitchen's way: a merge queue, or a local merge with one version bump.
5. Every 30 to 60 minutes, run a line check: look at each cook's side effects (commits, logs, the lease heartbeat). A stuck cook is replaced by a fresh one with the same brief.
6. Write one decision-trail row per decision: `ts, phase, decision, why, evidence, result, slice`. The decision is a plain sentence; `slice` names the slice it is about, blank when it is about none.
7. Stop at the kitchen's gate (merge, or push) and give the chef a report, pictures first.

Generic playbooks fill in the kitchen's steps: resume a slice, integrate, release, run status, research to a doc, bisect reds, handover, pause safely, tidy, the sous chef's review.

## A plate's life

A plate is ordered, and the executive chef briefs a cook. The cook plates it, and the lanes taste it. A lane that finds an issue sends it back to the cook. When every lane has passed, the executive chef integrates it, and it waits for the chef's go.

A cook can go quiet at its station. A fresh cook then takes the same brief.

Three rules hold all the way: nothing reaches main until every lane has passed, only the chef sends a plate out, and nobody waits on a stuck cook once the plate is made.

## Verification lanes

Every lane reports `PASS`, `ISSUES` or `BLOCKED` with the commit and the command. Inconclusive is not a pass.

| Lane | Always runs |
|---|---|
| Gates | the kitchen's `check` |
| Invariants | Requirement tests, and `bend --verdict` on every [Bend 2 law](/jstack/decisions/formal-tool/) the touched parts link with `Proved:` |
| Live | the verification skill drives the real surface |
| Review | a cook who did not write it audits the diff, briefed without the author's conclusions |

Kitchens add their own lanes: validators, audio, a simulator, a DAW.

## A station when a cook goes quiet

A station is a worktree with a lease. When a cook goes quiet, the executive chef reclaims the lease and gives the station to a fresh cook with the same brief. The rule: only the cook holding the lease edits the station.

Told one scene at a time:

1. One cook, and nobody steps in. Cook A takes the free station. It can go quiet and wake while it still holds the lease, then carry on and plate it.
2. The executive chef reclaims a quiet cook's lease, and cook A has no guard: it wakes and carries on without checking its lease. The rule breaks in four steps.

   > Shortest path to the break: the station is free. Cook A takes the station. Cook A goes quiet. The executive chef reclaims the lease. Cook A wakes and edits without checking, on a station it no longer holds.

3. The same scene with the guard `worker.md` requires (rule 7): a cook checks its lease before its next edit (`station lease` exits 3 once it is gone), and stops when the lease is gone. Nothing breaks the rule.
4. A fresh cook, B, takes the station with the same brief. Whichever happens first, A waking or B plating, A sees the lease gone and stops. A never edits again.
