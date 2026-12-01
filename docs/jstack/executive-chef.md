---
title: How work moves
nav: How work moves
summary: One piece of work, from the order you give to your main branch. The coordinator agent splits it, opens one worker agent for each piece, has other agents taste every finished piece, and lands and pushes what passes. Nothing reaches main untasted, and releases wait for you.
order: 1
dog: trotting
---

This page follows one piece of work from the order you give to your main branch. The coordinator agent, called the executive chef, writes no code. It splits your order into slices, opens one worker agent, a cook, for each slice, has other agents taste every finished slice, and lands and pushes what passes. Releases, deploys and marking a card Done are yours. Nothing waits on you until it stops at your gate and reports.

An order starts as a card you approved into Ready, on [the board](/jstack/board/). Each executive chef runs its own kitchen: one repo, its board, its stations and its trail. Toward another kitchen it only says what landed in jstack and why; what that means there is that kitchen's chef's call.

## The files that run it

jstack copies three things into your repo's `kitchen/` folder. You open agents with them; you don't write them.

- **The executive chef's skill,** `executive-chef/SKILL.md`: the loop below, the line check, how to ask you, and the decision trail. You open the coordinator agent with it.
- **Ten playbooks** in `executive-chef/playbooks/`, one for each situation the loop meets ([below](#the-playbooks)).
- **The kitchen rules,** `worker.md`: what every cook reads before anything else. Every brief's first line points to it. Beside it, `craft.md` says how good code and writing look.

## The loop

{% drawing "drawings/jstack/chef-loop.svg" %}

The executive chef runs this loop until the order is done or it reaches your gate:

1. **Say what done is.** It writes the order as a check: a command or an observation that is true when the order is done. First it reads the docs of every tool the order touches and searches for an existing way, so no slice builds what already exists.
2. **Split and open.** It splits the order into slices that touch different files, and opens one cook per slice, each at its own station.
3. **Taste every plate.** Each finished slice goes through every tasting it needs: a check run by an agent that did not cook it.
4. **Land what passed,** one slice at a time.
5. **Line check, every 30 to 60 minutes.** It judges each cook by what it did, not what it says: new commits, new output, the lease's heartbeat, and whether a command is still running. A stuck cook is replaced by a fresh one with the same brief.
6. **One trail row per decision:** the time, the phase, the decision, why, the evidence, the result and the slice, in one TSV file per order. A decision with no row didn't happen.
7. **Stop at your gate.** It runs step 1's check and reports to you: pictures first, then each slice with its tastings, then what is unverified, then what waits on your sign-off.

## Opening a cook

{% drawing "drawings/jstack/cook-life.svg", "", 1 %}

For each slice the executive chef writes a brief: the instructions the cook is opened with. A brief holds, in order:

- the line to read `worker.md` before anything else;
- the cook's holder name, which its lease check uses;
- the bar: what the slice must reach, and the check that proves it;
- the files it may touch, and no others;
- the tastings its plate will go through.

One command then makes the station and opens the cook:

```sh
node kitchen/executive-chef/open-cook.ts <slice> --brief <file> --check <file> --area "<frame title>" --title "<plain words>" --holder <cook>
```

`open-cook` runs `station new`, which makes the station: a git worktree at `.stations/<slice>` on the branch `slice/<slice>`, leased to the cook. It adds the same footer to every brief, so the executive chef can't forget it: read `worker.md` and `craft.md` first, keep the to-do list current, commit in the station and don't push, and finish when the check passes. It saves the brief as sent in `.scratch/orchestration/sent/<slice>.md`, so a fresh cook gets the same one. Then it opens the cook in nodeterm, in the station. The check file is read from the main checkout, so a cook can't change the bar it is held to. Add `--dry-run` to see each step and open nothing.

{% drawing "drawings/jstack/cook-life.svg", "", 2 %}

The cook works only in its station, and before each edit checks it still holds the lease: `station lease --holder <cook>` exits 3 once the lease is gone. When the check passes, the cook commits, replies in text with what changed and how it was checked, and hands in its plate at the pass. Its harness writes the pass as one event file, `.scratch/orchestration/events/<slice>.json`, which the board reads. Then its shift is over and the cook retires. A cook never dies. One that retires without handing in its plate is the fault the line check flags.

{% drawing "drawings/jstack/cook-life.svg", "", 3 %}

## The tastings

Every tasting answers PASS, ISSUES or BLOCKED, with the commit and the command it ran. Inconclusive is BLOCKED, never PASS. A tasting runs on a clean copy of the plate's commit, never in the shared tree. ISSUES goes back to the slice's cook with the findings, and the tastings run again on its next plate.

| Tasting | Always runs |
|---|---|
| Gates | the kitchen's `check` |
| Invariants | the requirement tests, and the [Bend 2 law](/jstack/decisions/formal-tool/) each touched part links with `Proved:` |
| Live | the verification skill drives the real app |
| Review | an agent that didn't write it reads the diff, briefed without the author's conclusions |

Kitchens add their own tastings: validators, audio, a simulator, a DAW. The executive chef's skill, its playbooks and the trail's `lane` phase still call a tasting a lane, the old name.

## Landing

A plate that passed every tasting lands by the kitchen's route, one slice at a time, following the `integrate.md` playbook. On the local route, the one this repo uses:

```sh
node kitchen/cli/jstack.ts integrate <slice>
```

`integrate` merges main into the station if main has moved, tests the station's head on a clean copy, then runs `station land`, which fast-forwards your local main to that very commit, so main never holds a merge no test saw. It refuses a station with uncommitted changes, a merge that conflicts, any failing suite, or an uncommitted change of yours in its way, and a refusal leaves main and every file where they were. Then it pushes main, closes the retired cook's window, runs `station done <slice>`, writes the trail row and tidies the canvas. `jstack line-check` shows every station, its cook and its spend in one table. The other routes, a local merge queue and pull requests, are on [Where cooking happens](/jstack/where-to-cook/).

The executive chef lands passed plates on main and pushes it, as this kitchen's git rules say. Releases, deploys and marking a card Done are yours.

## A quiet cook's station

Only the cook holding a station's lease may edit it. When a cook goes quiet, the executive chef takes the lease back with `station reclaim <slice>` and opens a fresh cook at the same station, with the same brief. The danger is the old cook waking up.

{% drawing "drawings/jstack/quiet-station.svg", "", 1 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 2 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 3 %}

Shortest path to the break, in red above: the station is free. Cook A takes it. Cook A goes quiet. The executive chef reclaims the lease. Cook A wakes and edits without checking, on a station it no longer holds.

{% drawing "drawings/jstack/quiet-station.svg", "", 4 %}

The guard is rule 7 of `worker.md`: check the lease before each edit. With it, whichever comes first, A waking or the fresh cook B plating, A sees the lease gone and stops. A never edits again, and `station new` never gives it the station back.

## Asking you

The executive chef asks you only what is yours to decide: one question at a time, with at least three researched options, its preference first with why but not pre-selected, and always, in your words, "Something else, where the chef writes his own answer or sets his own question". It never nags, never says "still waiting", and never moves your view or your windows. Your phone buzzes only when you're needed: cooks never notify you, and the executive chef only for a question, a sign-off, or an order done or blocked ([phone pushes](/jstack/orchestrator/#phone-pushes)).

Every other choice it makes itself: the one that can be undone, with a trail row saying what and why. When you settle something that holds for every kitchen, it writes it into jstack, its skill, its playbooks and these docs, so the next `jstack sync` carries it to every kitchen.

## The playbooks

The executive chef matches the situation to one playbook, copies its steps into its to-do list, and follows them to the playbook's stop.

| When | Playbook |
|---|---|
| a slice has a station but no live cook, or an order is picked up | `resume-slice.md` |
| a plate passed its tastings | `integrate.md` |
| you ask for a release | `release.md` |
| you ask where things stand | `run-status.md` |
| a question needs reading before anyone cooks | `research-to-doc.md` |
| main is red after a landing | `bisect-reds.md` |
| the order moves to another session | `handover.md` |
| you say stop, or the machine must sleep | `pause-safely.md` |
| the order is done, or stations pile up | `tidy.md` |
| faults have built up, or you ask for a review | `sous-chef-review.md` |
