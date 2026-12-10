---
title: How work moves
nav: How work moves
summary: One piece of work, from your spec to main. The executive chef plans it, opens a cook for each slice, has the gates and a reviewing cook check every hand-in, and lands what passes. Publishing waits for you.
order: 1
dog: trotting
---

Work starts from your spec. Chiperus, the executive chef, compares it with the code and the cards, and writes the cards for whatever is missing. You approve the outcome and the checkout grant once; you never write or approve cards. From there the executive chef runs the work and cooks nothing itself. Chiperus is [Chipolata](/chipolata/) run as the executive chef: the same terminal coding agent as its cooks, with a kitchen's tools and nothing that edits code. Every cook works from `worker.md`, the kitchen rules.

## The loop

{% drawing "drawings/jstack/chef-loop.svg" %}

First it says what done is: a command or an observation that's true when the work is done. Before anyone cooks, it reads the docs of every tool the work touches and looks for an existing way, so no slice builds what's already there.

Then it splits each card into slices that can each land on their own, and opens one cook per slice, each in its own station. Every hand-in goes through the gates and a review, and what passes lands, one slice at a time.

It checks the line on every event and at least every 30 minutes, and judges each cook by what it did, not what it says: new commits, new output, the lease's heartbeat, a command still running. A stuck cook is replaced by a fresh one with the same brief. Every decision gets a trail row. A decision with no row didn't happen.

When the work is done, it runs that first check again and reports: pictures first, then what landed and what you can see now, then what's unverified, then what waits on you.

## Opening a cook

{% drawing "drawings/jstack/cook-life.svg", "", 1 %}

Each slice gets a brief. It says to read `worker.md` first, gives the cook's holder name for its lease, sets the bar and the check that proves it, and lists the only files it may touch.

`open-cook.ts` does the rest. It makes the station, a git worktree at `.stations/<slice>` leased to the cook, and adds the same footer to every brief so nobody forgets it: read `worker.md` and `craft.md`, keep the to-do list current, commit and don't push, finish when the check passes. It saves the brief as sent, so a fresh cook gets the same one, and opens a [Chipolata](/chipolata/) cook in the station. The check is read from the main checkout, so a cook can't move its own bar.

{% drawing "drawings/jstack/cook-life.svg", "", 2 %}

The cook works only in its station and checks the lease before every edit. When its check passes, it commits, says what changed and how it was checked, and hands in: a sealed commit [the board](/jstack/board/) reads. Then it finishes. A cook that finishes without handing in is what the line check looks for.

{% drawing "drawings/jstack/cook-life.svg", "", 3 %}

## Gates and review

Every hand-in is checked on a clean copy of its commit. First the gates: the kitchen's own `check`, then the invariants, which run the requirement tests and the [Bend 2 laws](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/decisions/formal-tool.md) they link. Kitchens add their own, like a simulator or a DAW.

When the gates pass, the executive chef asks jstack for a reviewing cook, and jstack picks a Chipolata that didn't write the work. It reads the diff, briefed without the author's conclusions, and drives the real app where the change shows. Its verdict is pass, issues or inconclusive, with the commit and the commands it ran. Inconclusive is never a pass. Issues go back to the cook, and the gates and review run again on its next hand-in.

## Landing

jstack lands the exact commit that passed review on your machine's main, one slice at a time, so main never holds a commit no review saw. If main has moved and the slice needs a new commit, jstack refuses. The cook merges main into its slice branch, resolves any conflicts and hands in again, and the new commit goes through the gates and review. A refusal leaves everything where it was. After a landing, the station is removed and the trail row written. Pushing, tagging and releasing are yours.

## When a card is done

A card is done when every slice has landed and every check on it has a verified pass, not when one slice lands. When its last slice lands, the card moves to Review. A reviewing cook runs each command check against the landed commit, and a look check waits for you on the Verify page. Once every check has passed, the executive chef moves the card to Done and reports.

## What starts next

While it has room, the executive chef starts the next slice of a card already in Doing, then new cards by priority, P0 first. A card waits until every card it depends on is Done, and nothing starts from a menu still in draft. Room is the number of cooks [Chipwarden](/jstack/orchestrator/#who-talks-to-whom) gives the kitchen, and fewer when your Mac is busy.

## After a large feature

The executive chef can mark a menu for investigation, and sends [Detective Chip](/jstack/detective-chip/) once it is done. Findings come back with evidence, a proposed correction and links to the original cards: as Ideas when they break something you approved, and as proposed requirements for you otherwise. An investigation doesn't reopen the original verdict or approve a fix.

## A quiet cook

Only the cook holding a station's lease may edit it. When a cook goes quiet, the executive chef takes the lease back and opens a fresh cook there with the same brief, but only once Play Pen confirms the old cook's process has stopped. Without that, it leaves the station alone and tells you it's stuck. The danger is the old cook waking up.

{% drawing "drawings/jstack/quiet-station.svg", "", 1 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 2 %}

{% drawing "drawings/jstack/quiet-station.svg", "", 3 %}

In red, the shortest way to break it: cook A goes quiet, loses the lease, then wakes and edits without checking.

{% drawing "drawings/jstack/quiet-station.svg", "", 4 %}

The guard is rule 7 of `worker.md`: check the lease before each edit. Whichever comes first, A waking or the fresh cook B handing in, A finds the lease gone and stops.

If a stopped cook's station is **unresolved**, the chef can release it once the repository is clean and the allocation has no sealed hand-in. From the kitchen's main checkout run `jstack station release --slice SLICE --allocation ID --head SHA --operation OP --owner ACCOUNT`. Use the current allocation and full station HEAD. Chiperus can then resume the station. Repeat the same command to retrieve its receipt.

If the allocation predates identity recording, inspect the station before adding `--adopt-identity current`. This signs the identities of the current station and its Git directory for this release only. It cannot override identities already recorded for the allocation. Keep the repository and journal if release refuses.

If a stopped cook left uncommitted files, its station is **dirty**, and nothing resumes it until the chef keeps that work. From the kitchen's main checkout run `jstack station keep --slice SLICE --allocation ID --head SHA --operation OP --owner ACCOUNT`, with the same checks as a release. jstack commits every changed and untracked file, ignored files excepted, on the slice branch as `wip: kept after <allocation> stopped`. The station is then parked, and Chiperus resumes it from that commit. If any changed file is outside the slice's owned paths, jstack commits nothing, names those files, and the station stays dirty.

## When things go wrong

When the gates or a review fail, the executive chef tries up to two corrections, each a different approach. If both fail, a read-only cook reproduces the failure and looks for what both missed. With new evidence it tries one new approach, with a check that tells it apart; otherwise the slice stays blocked and it tells you.

When the kitchen's check fails on main after a landing, nothing else lands. The executive chef finds the first bad commit and the slice that landed it, and opens a fix, or a revert when main must be green first.

## When you switch a kitchen off

Each cook stops at a safe point and parks, keeping its uncommitted work in its station. Anything already running finishes, and nothing new starts or lands. A hand-in that arrives while it's off waits. When you switch it back on, the executive chef first sorts out anything left half done, then checks the line.

## Asking you

It asks only what's yours to decide. One question at a time, at least three researched options, its preference first with why but not pre-selected, and always "Something else", where you write your own answer or set your own question. It never nags, never says "still waiting", and never moves your windows. Your phone buzzes only for a question, a sign-off, or work done or blocked.

Every other choice it makes itself, picking the one that can be undone. It never waits on you for a step a cook can do, and brings you finished work to see, never a blank to fill in. It minds the machine too, and runs one heavy build or review at a time. When you settle something that holds for every kitchen, it goes into jstack, and the next `sync` carries it everywhere.

The playbooks cover the rest: resuming a slice, landing one, a release, where things stand, research, a red main, a handover, pausing, tidying up, and the fault review.
