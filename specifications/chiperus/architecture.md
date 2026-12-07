---
title: Architecture
summary: Chiperus is Chipolata run in its executive chef mode. How it runs, what wakes it, how a slice goes from a cook to main, and what happens when things go wrong.
swipe: Architecture
type: contract
status: specified
availability: Specified, not built. The build levels on the overview say what is built first. jstack's managed review, landing and repair routes exist in code but are not yet reachable by an executive chef.
order: 41
related:
  - README.md
  - api-contract.md
  - display.md
  - ../chipolata/architecture.md
  - ../jstack/README.md
  - authority.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## One program, three ==modes==

Chiperus is not a separate program. It is [Chipolata](../chipolata/README.md) started in its executive chef mode, so it shares Chipolata's terminal pane, model connection, grant checks, refusals and session journal. Only three things change: what it looks after, which tools its model gets, and what its grant allows.

| Mode | Started by | Looks after | Its grant |
|---|---|---|---|
| On your own | The chef | Your project | Read, and propose a patch |
| Cook | [jstack](../jstack/README.md), for Chiperus | One slice | Write inside one station |
| Executive chef | The chef, or Dog Pen | One kitchen | The kitchen's checkout grant and outcome approvals |

Until [Dog Pen](../dog-pen/README.md) is built, Chiperus and its cooks run in Nodeterm panes; Chiperus's pane is its Chat. Cooks need Nodeterm, because jstack opens a managed Chipolata only there. When Dog Pen arrives, it starts the same programs and wraps the same panes.

## Every tool call is ==checked==

Chiperus's model never acts directly. It asks for a tool, and Chipolata checks the call against the kitchen's [checkout grant and outcome approvals](authority.md) before anything happens. A refused call returns the reason and what to try next, and changes nothing. Every tool that changes something goes through jstack, which checks again against current records. The [API Contract](api-contract.md#model-tools) lists every tool and what it returns.

Chiperus never edits code or a station, never records a verdict, and never pushes, tags or releases. Beside its tools, it has one confined shell for looking around, such as `git log` or `uptime`. The shell runs under macOS Seatbelt, has no network, and writes only to temporary scratch space.

```requirements
story: As the chef, I want my executive chef to act only inside what I approved, so that a wrong turn can never reach code or records it was not allowed to touch.
items:
  - { id: R-CHEF-1, when: "the model asks for an action outside the checkout grant or an approved outcome", then: "the call is refused with its reason and next step, and nothing is written", test: "a well-formed card outside the kitchen's namespace, or a malformed request, is refused and writes nothing" }
  - { id: R-CHEF-2, when: "the confined shell runs a command that writes to the project, the plans or a station, or opens a network connection", then: "the command is stopped and the write or connection does not happen", test: the_confined_shell_stops_writes_to_the_project_plans_and_stations_and_network }
  - { id: R-CHEF-3, when: "the model asks to push, tag, release or rewrite history", then: "the call is refused; landing stays on the chef's machine", test: the_executive_chef_cannot_push_tag_release_or_rewrite_history }
```

## Who it ==talks== to

Chiperus talks only to its own cooks, and takes direction from [Chipwarden](../chipwarden/README.md) and the chef. It never talks to another kitchen.

- **To a cook**, it sends a brief, through jstack, when it opens the cook in a station, and asks jstack to park or resume it. It reads back what the cook did from jstack's records and the cook's Chipolata journal. It never types into a cook's pane.
- **To a reviewing cook**, jstack sends the sealed candidate and the card. jstack picks a Chipolata that has not contributed to the candidate; Chiperus only asks for one.
- **To the chef**, it reports and asks in its own pane. Its phone pushes go out only for a question, which includes a sign-off, or for work done or blocked.
- **From Chipwarden**, it takes directions to fix drift, and how many cooks it may run. Its answers are signed with its own actor key, as set out in [Chipwarden's architecture](../chipwarden/architecture.md#who-it-is). Until Chipwarden exists, the cook limit is a number in `kitchen.config`.

## From hand-in to ==main==

Each slice lands on its own, one at a time. Each step is one jstack operation with its own operation ID.

1. **Hand-in.** The cook's check passes and Chipolata seals a candidate: one commit, its base and its check evidence.
2. **Gates.** Chiperus asks jstack to run the gates on a clean copy of the candidate: the kitchen's own check and its invariants. jstack reports passed, failed or refused.
3. **Review.** When the gates pass, Chiperus asks jstack for a reviewing cook. jstack opens a Chipolata whose actor has not contributed to the candidate, and records its signed verdict against the exact candidate and check revision: pass, issues or inconclusive. Chiperus reads the verdict; it never writes one.
4. **Land.** For a pass, Chiperus asks jstack to land that exact candidate on local main. If another slice landed first and main has moved, jstack refuses. Chiperus resumes the slice's station with a fresh cook to merge main into the slice branch, resolve any conflicts and hand in again. The new candidate starts again from step 2, and jstack marks the old one superseded so it can never land.
5. **Issues.** For issues, the slice goes to a repair, below. An inconclusive verdict is reviewed once more by a fresh reviewing cook; a second inconclusive counts as issues.

```requirements
story: As the chef, I want every review done by a cook that did not do the work, on exactly the commit that lands, so that a pass means something.
items:
  - { id: R-CHEF-4, when: "a verdict is recorded for a candidate", then: "jstack refuses it if the reviewing cook's actor appears anywhere in the candidate's contributor history", status: planned }
  - { id: R-CHEF-8, when: "Chiperus asks to land a candidate whose base is no longer main", then: "jstack refuses and main does not move; the slice, resumed to merge main, hands in a new candidate that must pass the gates and review, and the old candidate can never land", status: planned }
```

## When a card is ==done==

A card is done when all its slices have landed and every check on it has a verified pass at the commit that holds them all.

1. When its last slice lands, the card moves to Review.
2. jstack runs every command check on the card against a clean copy of main at that commit, and records each result as a `check` event.
3. A look check waits for the chef on the Verify page, and passes when the chef passes it, signed with the chef's key.
4. When every command check has passed at that commit and every look check has the chef's pass, Chiperus moves the card to Done and reports it.

A command check that fails here is recorded against the card, the commit and the check, even when every slice passed on its own. Chiperus asks for a correction: a new slice on the card, charged against the requirement that check proves.

```requirements
story: As the chef, I want Done to mean every check passed on what landed, so that a card never looks finished early.
items:
  - { id: R-CHEF-9, when: "Chiperus moves a card to Done", then: "jstack refuses unless every slice has landed and every check has a recorded pass at a commit that holds all of them", status: planned }
```

## What ==wakes== it

Chiperus doesn't poll its cooks. jstack writes every record that matters, such as a hand-in, a gate result, a verdict, a landing or a lease change, together with one event in the kitchen's event log. Each event has a sequence number, its kind, what it is about, its outcome and the operation ID it belongs to, as set out in the [API Contract](api-contract.md#events). Chiperus keeps the sequence number of the last event it handled in its journal, and saves it only after the decision that event led to has its result row. It watches the event log file for appends. On start it reads from its saved sequence number, then starts watching, then reads once more, so nothing written in between is missed.

| Event | What it does |
|---|---|
| A cook hands in | Asks jstack to run the gates |
| A gate result | For a pass, asks for a reviewing cook; for a failure, starts a repair |
| A verdict | Lands a pass; starts a repair for issues |
| A landing | Checks main, then the line |
| A check result | When every check on the card has passed, moves the card to Done |
| A park result | Tells the chef about a dirty or unresolved station |
| A lease change | Checks the line |
| A direction from Chipwarden | Acts on it in its next turn and answers it, below |
| A new cook limit | Opens no cook above it; running cooks finish |
| The kitchen is switched | Holds or resumes, below |
| Main goes red | Holds landings until main is green again, below |
| The chef writes in its pane | Answers, or acts on it |
| 30 minutes with no event | Checks the line |

On every wake it checks the line, below. Every decision is written to the [decision trail](../../jstack/trail/README.md) twice, under the same operation ID: once as planned, before Chiperus acts, and once with its result.

Waking when a spec changes comes later. Until then, Chiperus compares a spec when the chef asks it to.

```requirements
story: As the chef, I want my executive chef to keep the line moving without me, so that no cook sits idle or stuck while I'm away.
items:
  - { id: R-CHEF-5, when: "a Chipolata cook seals a real hand-in", then: "Chiperus asks jstack to run the gates on that candidate without the chef doing anything", status: planned }
  - { id: R-CHEF-6, when: "Chiperus stops after jstack has carried out an operation but before Chiperus recorded its result", then: "on restart it finds jstack's record by the operation ID, records the result, and does not do the operation again", status: planned }
```

## Starting and ==restarting==

When Chiperus starts, or the kitchen is switched back on, it sorts out what was left half done before anything new starts:

- **Unresolved hand-ins.** For a hand-in that was sealed but not confirmed, it inspects the station's HEAD, the pass, the journal and the logs, as the [managed hand-in contract](../chipolata/managed-hand-in.md) requires, before any relaunch.
- **Planned operations.** For each planned trail row with no result, it asks jstack for the operation's record. If jstack carried it out, Chiperus records the result. If jstack proved it changed nothing, Chiperus decides afresh. If the operation is still open, Chiperus waits for jstack to reconcile it.
- **Missing events.** jstack appends the event for any record that has none, so a crash between the two is never lost.
- **Stations.** Each station with no live cook is checked, as in the line check.

Then it reads the event log from its last sequence number.

## Checking the ==line==

Chiperus checks the line on every wake. For each station, the line check reports the cook, commits ahead of main, uncommitted files, the age of the last commit, the lease heartbeat and its age, the age of the cook's last output, whether a command is running, context used, to-dos and spend. Then Chiperus acts in the same turn:

- **Idle.** Admitted work with no cook gets one, in the order below.
- **Near its limit.** A cook above 80 per cent of its spend or context is parked, and a fresh cook resumes its slice with the same brief and its last commit.
- **Stuck.** A cook with no new commit, no new output for 30 minutes, a stale heartbeat and no running command is stuck, whatever it says. Chiperus replaces it, below. A cook running a command is working.

## What starts ==next==

Chiperus starts work in this order, while it has room:

1. A slice of a card already in Doing, before a new card.
2. Cards by priority, P0 first. Equal priorities go oldest card first.
3. Only a card whose `dependsOn` cards are all Done. A card naming a card that doesn't exist is blocked.
4. Only an admitted card. jstack refuses a cook on any other.

Room is the cook limit for the kitchen: the number in `kitchen.config`, or the one Chipwarden last set once it sets one.

A direction from Chipwarden names a drift sign, its evidence, and what to do; it is done when the sign is gone. Chiperus answers `working` when it starts, then `done`, or `refused` with its reason when the direction would break the plan, the grant or the chef's word. `done` and `refused` are final. A direction withdrawn while Chiperus is working on it ends there: Chiperus stops the work it started for it, and keeps what was already committed. A direction never widens what Chiperus may do.

```requirements
story: As the chef, I want every kitchen to answer Chipwarden, so that a drift is either fixed or brought to me.
items:
  - { id: R-CHEF-11, when: "a direction from Chipwarden arrives in the kitchen's event log", then: "Chiperus answers it in its next turn with working, done or refused and a reason", status: planned }
```

 No cook opens while the machine's one-minute load average is above its core count.

## Replacing a ==cook==

Taking a lease back doesn't stop a cook. Chiperus replaces a stuck cook only when jstack has proof that the old cook has stopped or can no longer write: Dog Pen, or before it the pane host, confirms the process is gone. Then jstack reassigns the station and Chiperus opens a fresh cook with the same brief, plus the last commit. Without that proof, Chiperus leaves the station alone and tells the chef it is stuck.

```requirements
story: As the chef, I want a stuck cook replaced only when the old one is really gone, so that two cooks never write to the same station.
items:
  - { id: R-CHEF-10, when: "Chiperus asks to replace a cook whose process is not confirmed stopped", then: "jstack refuses to reassign the station and no new cook opens there", status: planned }
```

## When things go ==wrong==

**A repair.** After a failed gate or review, Chiperus asks jstack for a repair, as the [repair budget](README.md#when-a-repair-fails) allows. jstack works out the allocation, actor and check policy from the failed candidate, or, for a card check that failed after landing, from the card, the commit and the check. It records the repair in its ledger and charges a correction once its cook has launched. When a diagnosis finishes, its `repair` event says `diagnosed`, and its record holds the evidence and, if the diagnosis found one, a different approach with a check that tells it apart. With an approach, Chiperus asks for the trial. Without one, the slice stays blocked and Chiperus tells the chef. A launch that never started costs nothing.

**Main goes red.** When the kitchen's check fails on main after a landing, Chiperus holds every landing except the fix. It confirms the failure, finds the first bad commit and the slice that landed it, and opens one fix slice, or a revert when that is smaller. Only that slice may land while the hold is on, after the gates and review like any other. The hold lifts when the check passes on main.

## When the kitchen is ==off==

Only the chef switches a kitchen on or off: with `/kitchen off` or `/kitchen on` in Chiperus's pane today, and in Dog Pen later. The switch is a record signed with the chef's key, so macOS asks the chef before it is written, and Chiperus cannot write it. jstack reads it before every gate run, review, landing and cook launch. The moment it goes off, jstack refuses any new gate run, review or landing. One that jstack had already started finishes. Then:

1. Chiperus asks jstack to park each cook. Each park ends one of three ways:
   - **Parked.** The cook stopped at its next safe point, committed its work on its slice branch as `wip:`, and its process stopped.
   - **Dirty.** The cook didn't reach a safe point within the kitchen's park time in `kitchen.config`, or its commit was refused. Its process is stopped and its uncommitted files are left in the station.
   - **Unresolved.** The cook had sealed a hand-in but its lease release wasn't confirmed. The station is left as it is, for the [managed hand-in](../chipolata/managed-hand-in.md) checks on restart.
2. Chiperus tells the chef about every dirty or unresolved station, with its files.
3. A hand-in that arrives while off is sealed and waits; it is not sent to the gates.
4. Chiperus keeps running, opens no cook and writes no card.

The kitchen gives up its cooks to other kitchens once every cook's process is confirmed stopped. Switching it back on starts with the sorting out above, then a line check, and parked cooks resume with their briefs.

```requirements
story: As the chef, I want switching a kitchen off to hold everything as it is, so that I can switch it back on without losing work.
items:
  - { id: R-CHEF-7, when: "the kitchen is switched off", then: "jstack refuses every new gate run, review and landing, every cook's process stops, each station ends parked, dirty or unresolved and the chef is told of the last two, and every card, station and waiting hand-in is kept", status: planned }
```
