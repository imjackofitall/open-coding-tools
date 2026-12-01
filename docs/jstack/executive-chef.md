---
title: How work moves
nav: How work moves
summary: One piece of work, from the order you give to your main branch. The executive chef splits it, opens a cook for each piece, has other agents taste every plate, and lands and pushes what passes. Nothing reaches main untasted, and releases wait for you.
order: 1
dog: trotting
---

An order starts as a card you approved into Ready on [the board](/jstack/board/). From there the executive chef runs it, and it cooks nothing itself. It works from files jstack copies into `kitchen/`: its skill, `executive-chef/SKILL.md`, with the loop, the line check, how to ask you and the decision trail; ten playbooks, one per situation it meets; and `worker.md`, the kitchen rules every cook reads first. You open agents with them. You don't write them.

## The loop

{% drawing "drawings/jstack/chef-loop.svg" %}

First it says what done is. The order becomes a check, a command or an observation that's true when it's done. Before anyone cooks, it reads the docs of every tool the order touches and looks for an existing way, so no slice builds what's already there.

Then it splits the order into slices that touch different files and opens one cook per slice. Every plate goes through its tastings, and what passes lands, one slice at a time.

Every 30 to 60 minutes it does a line check, and judges each cook by what it did, not what it says: new commits, new output, the lease's heartbeat, whether a command is still running. A stuck cook is replaced by a fresh one with the same brief. Every decision gets a trail row: the time, phase, decision, why, evidence, result and slice. A decision with no row didn't happen.

When the order's done, it runs that first check again and stops at your gate with a report: pictures first, then each slice and its tastings, then what's unverified, then what waits on your sign-off.

## Opening a cook

{% drawing "drawings/jstack/cook-life.svg", "", 1 %}

Each slice gets a brief, the instructions the cook is opened with. It says to read `worker.md` first, gives the cook's holder name for its lease, sets the bar and the check that proves it, lists the only files it may touch, and names the tastings ahead.

One command, `open-cook.ts`, does the rest. It makes the station, a git worktree at `.stations/<slice>` on `slice/<slice>`, leased to the cook. It adds the same footer to every brief so nobody forgets it: read `worker.md` and `craft.md`, keep the to-do list current, commit in the station and don't push, finish when the check passes. It saves the brief as sent, so a fresh cook gets the same one, and opens the cook in nodeterm, in its station. The check is read from the main checkout, so a cook can't move the bar it's held to.

{% drawing "drawings/jstack/cook-life.svg", "", 2 %}

The cook works only in its station and checks it still holds the lease before every edit. When its check passes, it commits, replies with what changed and how it was checked, and hands its plate in at the pass: one event file, which the board reads. Then its shift is over and it retires. A cook that retires without handing in its plate is what the line check looks for.

{% drawing "drawings/jstack/cook-life.svg", "", 3 %}

## The tastings

Every plate is tasted on a clean copy of its commit, never in the shared tree, by agents that didn't cook it. Four run in every kitchen. Gates runs the kitchen's `check`. Invariants runs the requirement tests, and the [Bend 2 law](/jstack/decisions/formal-tool/) each touched part links with `Proved:`. Live drives the real app with the verification skill. Review is an agent reading the diff, briefed without the author's conclusions. Kitchens add their own: validators, audio, a simulator, a DAW.

Each answers PASS, ISSUES or BLOCKED, with the commit and the command it ran. Inconclusive is BLOCKED, never PASS. ISSUES goes back to the cook with the findings, and the tastings run again on its next plate. The skill, the playbooks and the trail still call a tasting a lane, the old name.

## Landing

A plate that passed lands with `jstack integrate <slice>`, by the `integrate.md` playbook. It merges main into the station if main has moved, tests the station's head on a clean copy, then fast-forwards your local main to that exact commit, so main never holds a merge no test saw. It refuses a station with uncommitted changes, a conflict, a failing suite, or an uncommitted change of yours in the way, and a refusal leaves everything where it was. Then it pushes main, closes the retired cook's window, removes the station, writes the trail row and tidies the canvas. `jstack line-check` shows every station, its cook and its spend in one table. Other routes to main are on [where cooking happens](/jstack/where-to-cook/).

## A quiet cook

Only the cook holding a station's lease may edit it. When a cook goes quiet, the executive chef takes the lease back with `station reclaim` and opens a fresh cook there with the same brief. The danger is the old cook waking up.

{% drawing "drawings/jstack/quiet-station.svg", "", 1 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 2 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 3 %}

In red, the shortest way to break it: cook A goes quiet, loses the lease, then wakes and edits without checking, on a station it no longer holds.

{% drawing "drawings/jstack/quiet-station.svg", "", 4 %}

The guard is rule 7 of `worker.md`: check the lease before each edit. Whichever comes first, A waking or the fresh cook B handing in its plate, A finds the lease gone and stops. `station new` never gives it back.

## Asking you

The executive chef asks only what's yours to decide. One question at a time, at least three researched options, its preference first with why but not pre-selected, and always, in your words, "Something else, where the chef writes his own answer or sets his own question". It never nags, never says "still waiting", and never moves your view or your windows. Your phone buzzes only for a question, a sign-off, or an order done or blocked: [phone pushes](/jstack/orchestrator/#phone-pushes).

Every other choice it makes itself, picking the one that can be undone and writing a trail row. When you settle something that holds for every kitchen, it goes into jstack, and the next `sync` carries it everywhere.

The ten playbooks cover the rest: resuming a slice, landing one, a release, where things stand, research before anyone cooks, a red main, handing over to another session, pausing safely, tidying up, and the sous chef's review. It picks the one that fits, copies its steps into its to-do list and follows them to the end.
