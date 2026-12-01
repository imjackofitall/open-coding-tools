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

## Asking the chef

The executive chef asks the chef only what is his to decide, and asks it well:

- One question at a time.
- At least three options, each researched. The executive chef's preference comes first, with why, but is not pre-selected. The others are real choices, not strawmen.
- Always a last option, "Something else", "where the chef writes his own answer or sets his own question".
- No nagging: no reminders of an open question and no "still waiting".
- Never switching his context: his view, his windows and what he is looking at stay his.

Every other choice the executive chef makes itself: the one that can be undone, with a trail row saying what and why.

## Cards

The board is where the chef sees the order. In the chef's words, its lanes are "Ideas → Ready → Doing → Review → Done. No Shaping lane: refining happens on the Idea card itself."

- The executive chef proposes each piece of work as a card in Ideas (`jstack card propose`). On it "the chef can refine, edit, adjust and leave notes, or approve it". Once he approves it, its words are his.
- Only the chef moves a card to Ready or Done, writes its acceptance items and sets its priority. Git refuses those changes without his owner key ([the interface](/jstack/interface/), section 4).
- Priority: "each card carries P0 to P3; the board sorts by it", P0 first. The executive chef proposes one, and the chef sets it.
- One card per piece of work, with its slices and their commits inside it.
- When a kitchen starts using cards partway through an order, work already running goes on the board in the lane it is really in.
- The display opens on the board, and every page passes the first-look rule in `craft.md` and [the display](/jstack/dashboard/#first-look): within seconds the chef knows what the page is, what it tells him, and whether anything waits on him.

When the chef settles something that applies to every kitchen, the executive chef writes it into jstack: its skill, its playbooks and these docs. A rule kept only in one kitchen's plan would have to be asked for again in the next kitchen, and the next `jstack sync` carries it to all of them.

## Every cook's brief and window

`open-cook` adds the same footer to every brief, so the coordinator can't forget it: read `worker.md` and `craft.md` first, keep the to-do list current, commit in the station and don't push (the coordinator lands it), and finish when the check passes. The brief goes out as `.scratch/orchestration/sent/<slice>.md`, so a fresh cook gets the same one.

Every cook window goes into one layout, so the chef always finds his cooks in the same places. Each window is 1028 by 1100. An area's windows sit in a row, 24 px apart. The areas sit in one row below the chef's view and the executive chef, 48 px apart. An area's name is two or three plain words, 20 characters at most. `open-cook` applies the layout after each cook it opens. `jstack canvas tidy` applies it again on demand: it closes nothing, never moves the chef's view or the executive chef, and doesn't restart the cooks it moves.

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
