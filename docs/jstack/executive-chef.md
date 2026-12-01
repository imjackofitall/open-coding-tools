---
title: How work moves
nav: How work moves
summary: One piece of work, from your order to main. The executive chef splits it, opens a cook for each piece, has other agents taste every plate, and lands and pushes what passes. Releases wait for you.
order: 1
dog: trotting
---

An order starts as a card you approved into Ready on [the board](/jstack/board/). From there the executive chef runs it, and cooks nothing itself. Its job is shipped product, measured by plates landed on main per hour, not by cards, briefs or messages. It works from its skill, `kitchen/executive-chef/SKILL.md`, and ten playbooks, one per situation it meets. Every cook works from `worker.md`, the kitchen rules.

## The loop

{% drawing "drawings/jstack/chef-loop.svg" %}

First it says what done is: a command or an observation that's true when the order's done. Before anyone cooks, it reads the docs of every tool the order touches and looks for an existing way, so no slice builds what's already there.

Then it splits the order into slices that touch different files and opens one cook per slice. Every plate goes through its tastings, and what passes lands, one slice at a time.

It does a line check on every event (a plate handed in, a tasting's result, a landing, a word from you) and at least every 30 minutes, to keep every cook busy: none idle, none near its limit unseen, no two sharing files. It judges each cook by what it did, not what it says: new commits, new output, the lease's heartbeat, a command still running. A stuck cook is replaced by a fresh one with the same brief. Every decision gets a trail row. A decision with no row didn't happen.

When the order's done, it runs that first check again and stops at your gate with a report of outcomes, not activity: pictures first, then what landed and what you can see now, then what's unverified, then what waits on your sign-off.

## Opening a cook

{% drawing "drawings/jstack/cook-life.svg", "", 1 %}

Each slice gets a brief. It says to read `worker.md` first, gives the cook's holder name for its lease, sets the bar and the check that proves it, lists the only files it may touch, and names the tastings ahead.

`open-cook.ts` does the rest. It makes the station, a git worktree at `.stations/<slice>` leased to the cook, and adds the same footer to every brief so nobody forgets it: read `worker.md` and `craft.md`, keep the to-do list current, commit and don't push, finish when the check passes. It saves the brief as sent, so a fresh cook gets the same one, and opens the cook in nodeterm. The check is read from the main checkout, so a cook can't move its own bar.

{% drawing "drawings/jstack/cook-life.svg", "", 2 %}

The cook works only in its station and checks the lease before every edit. When its check passes, it commits, replies with what changed and how it was checked, and hands its plate in at the pass, one event file the board reads. Then it retires. A cook that retires without a plate is what the line check looks for.

{% drawing "drawings/jstack/cook-life.svg", "", 3 %}

## The tastings

Every plate is tasted on a clean copy of its commit by agents that didn't cook it. Gates runs the kitchen's `check`. Invariants runs the requirement tests and the [Bend 2 laws](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/decisions/formal-tool.md) they link. Live drives the real app. Review reads the diff, briefed without the author's conclusions. Kitchens add their own, like a simulator or a DAW.

Each says PASS, ISSUES or BLOCKED, with the commit and the command it ran. Inconclusive is BLOCKED, never PASS. ISSUES goes back to the cook, and the tastings run again on its next plate. The skill and the trail still say lane, the old name.

## Landing

A plate that passed lands with `jstack integrate <slice>`. It merges main in if main has moved, tests the result on a clean copy, then fast-forwards local main to that exact commit, so main never holds a merge no test saw. It refuses uncommitted changes, a conflict or a failing suite, and a refusal leaves everything where it was. Then it pushes main, closes the cook's window, removes the station and writes the trail row. That's this repo's route. Another kitchen might wait for the chef to push, use a local merge queue, or take pull requests with review.

## A quiet cook

Only the cook holding a station's lease may edit it. When a cook goes quiet, the executive chef takes the lease back with `station reclaim` and opens a fresh cook there with the same brief. The danger is the old cook waking up.

{% drawing "drawings/jstack/quiet-station.svg", "", 1 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 2 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 3 %}

In red, the shortest way to break it: cook A goes quiet, loses the lease, then wakes and edits without checking.

{% drawing "drawings/jstack/quiet-station.svg", "", 4 %}

The guard is rule 7 of `worker.md`: check the lease before each edit. Whichever comes first, A waking or the fresh cook B plating, A finds the lease gone and stops.

## Asking you

It asks only what's yours to decide. One question at a time, at least three researched options, its preference first with why but not pre-selected, and always "Something else", where you write your own answer or set your own question. It never nags, never says "still waiting", and never moves your windows. Your phone buzzes only when you're needed: [phone pushes](/jstack/orchestrator/#phone-pushes).

Every other choice it makes itself, picking the one that can be undone. It does every step an agent can do: it opens what you want to see in your canvas, runs the commands and commits with plain git, so nothing waits on your approval. Your part is a decision, a sign-off, or Allow on the Keychain prompt, never a list of steps. It brings you finished work to approve, never a blank to write: a card proposed once, complete, with its slices, a priority, its size and five checks it researched. Each check is automatic, held by a test, a Bend 2 law or the kitchen's check, and "you look" is the last resort. It rewords a card by suggesting new words, never by replacing it.

It never waits. When jstack lacks something, it works around it inside the kitchen, writes how in the trail, sends jstack the fix as one short idea card with the evidence, and keeps every other cook cooking. When you settle something that holds for every kitchen, it goes into jstack the same way, and the next `sync` carries it everywhere.

It explains only what it has checked, and says "I don't know" before it guesses. It minds the machine: it reads the load before a build or a tasting and runs one heavy job at a time.

The playbooks cover the rest: resuming a slice, landing one, a release, where things stand, research, a red main, a handover, pausing, tidying up, and the sous chef's review.
