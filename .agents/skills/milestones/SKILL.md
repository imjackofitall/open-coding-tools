---
name: milestones
description: Plan large work as milestones. Each milestone names what we will know, the evidence that shows it, who checks in and what it decides. Use at the start of a large project, when the user asks for milestones, check-ins or "what will you know when", or when work has run a while with nothing running to show for it.
---

# Milestones

A milestone is a point where an assumption gets tested by running something, not a date or a finished task. It borrows from The Lean Startup (Ries, 2011) and discovery-driven planning (McGrath and MacMillan, 1995). The first milestone is the MVP, the smallest version that runs end to end. The last is the MLP, the smallest version its users choose over how they work today. Each milestone has a stable ID such as `MS-UD-1`: the menu area code and a number, never renumbered or reused.

## Make the plan

1. List the assumptions that could sink the plan, riskiest first. Name the one that, if wrong, changes the plan most.
2. Order the milestones so the riskiest assumption is tested first, with one end-to-end run of the installed programs in a disposable clone. Widen only after it runs.
3. Write one row per milestone:

| ID | Role | Milestone | What we'll know | Cards | Evidence | Check-in | If it fails |
|---|---|---|---|---|---|---|---|
| MS-UD-1 | MVP, MLP or blank | The run, in one line | The assumption it settles | Card IDs with their menu; a card no menu holds is a gap to propose | The command or screen that shows it | Who decides what, or "report only" | What changes in the plan |

   You own the milestones. Keep the active ones as the phases of your to-do list, one task per card or run. The draft spec is `.scratch/specs/milestones/README.md`.

4. Use the fewest milestones. Each one answers a question only a run can answer, usually the whole path working once. Merges, landings, suite runs and reviews are checks on the work, not milestones. Order rows by what the system allows first, not by what feels riskiest.
5. A first demonstration can run the core path. Keep it apart from full acceptance, and say which one a row claims.
6. Progress is milestones passed out of the total. Never time, never effort.

## Work the plan

- A milestone passes only on evidence from a command or a screen in this session. Cite it.
- No milestone is "write the spec" or "review" on its own. Each one runs something. Reviews attach to a milestone's result, not before it.
- At each milestone: show the evidence, say what we now know, then cut, reorder or add rows. Name the next milestone.
- Check in with the user only where the decision or authority is theirs: scope, risk to their real systems, landing, money. Everything else is a report, and work goes on.
- A failed milestone is news, not a stall. Its "If it fails" column says what to do next. Do that and report.
- Keep one table and update its rows. Don't re-plan from scratch.

## Report

Short: milestones passed out of the total, the evidence for the latest, what we now know, the next milestone, and any decision waiting on the user.
