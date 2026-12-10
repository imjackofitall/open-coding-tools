---
title: Architecture
summary: Chiperus is Chipolata run in its executive chef mode. How it runs, what wakes it, how a slice goes from a cook to main, and what happens when things go wrong.
swipe: Architecture
type: contract
status: partial
availability: The executive chef host runs cooks and takes command-checked cards through gates, review, local landing and verification. See the overview for build levels.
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

Chiperus is not a separate program. It is [Chipolata](../chipolata/README.md) started in its executive chef mode. It shares Chipolata's terminal pane, model connection, grant checks, refusals and session journal. Only three things change: what it looks after, which tools its model gets, and what its grant allows.

| Mode | Started by | Looks after | Its grant |
|---|---|---|---|
| On your own | The chef | The chef's project | Read, and propose a patch |
| Cook | [jstack](../jstack/README.md), for Chiperus | One slice | Write inside one station |
| Executive chef | The chef | One kitchen | The kitchen's checkout grant and outcome approvals |

Chiperus runs in a terminal pane. Its managed cooks run in Nodeterm panes opened by jstack.

## Every tool call is ==checked==

Chiperus's model never acts directly. It asks for a tool. Chipolata checks the call against the kitchen's [checkout grant and outcome approvals](authority.md) before anything happens. A refused call returns the reason and what to try next, and changes nothing. Every tool that changes something goes through jstack, which checks again against current records. The [API Contract](api-contract.md#model-tools) lists every tool and what it returns.

Chiperus never edits code or a station. It never records a verdict, and never pushes, tags or releases. Beside its tools, it has one confined shell for looking around, such as `git log` or `uptime`. The shell runs under macOS Seatbelt and has no network. It writes only to temporary scratch space.

```requirements
story: As the chef, I want my executive chef to act only inside what I approved, so that a wrong turn can never reach code or records it was not allowed to touch.
items:
  - { id: R-CHEF-1, when: "the model asks for an action outside the checkout grant or an approved outcome", then: "the call is refused with its reason and next step, and nothing is written", test: jstack_refusing_a_card_outside_the_kitchen_answers_in_the_contract_shape_and_writes_nothing }
  - { id: R-CHEF-2, when: "the confined shell runs a command that writes to the project, the plans or a station, or opens a network connection", then: "the write or connection does not happen", test: the_confined_shell_stops_writes_to_the_project_plans_and_stations_and_network }
  - { id: R-CHEF-3, when: "the confined shell runs a command that would change local or remote Git refs", then: "the command fails and the refs do not change", test: the_confined_shell_runs_commands_but_cannot_change_local_or_remote_refs }
```

## Who it ==talks== to

Chiperus talks only to its own cooks and the chef. It never talks to another kitchen.

- **To a cook**, it sends a brief through jstack when it opens the cook in a station. It asks jstack to park or resume the cook. It reads back what the cook did from jstack's records, through its tools. It never types into a cook's pane and never reads a station.
- **To a reviewing cook**, jstack sends the sealed candidate and the card. jstack picks a Chipolata that has not contributed to the candidate. Chiperus only asks for one.
- **To the chef**, it reports and asks in its own pane. The host shows questions about scope and notices about blocked work once, keyed to the relevant record.

## From hand-in to ==main==

Each slice lands on its own, one at a time. Each step is one jstack operation with its own operation ID.

1. **Hand-in.** The cook's check passes and Chipolata seals a candidate: one commit, its base and its check evidence.
2. **Gates.** Chiperus asks jstack to run the gates on a clean copy of the candidate: the kitchen's own check and its invariants. jstack reports passed, failed or refused.
3. **Review.** When the gates pass, Chiperus asks jstack for a reviewing cook. jstack opens a Chipolata in an allocation outside the candidate's contributor lineage. The cook works under a reviewer identity that jstack issues for that review. jstack records the signed verdict against the exact candidate and check revision, as pass, issues or inconclusive. Chiperus reads the verdict, and never writes one.
   A reviewer that ends without a verdict does not pass or fail the candidate. If no replacement decision is recorded, Chiperus shows the stop once in its pane. See [starting and restarting](#starting-and-restarting).
4. **Land.** For a pass, Chiperus asks jstack to land that exact candidate on local main. If another slice landed first and main has moved, jstack refuses. Chiperus then resumes the slice's station with a fresh cook. The cook merges main into the slice branch, resolves any conflicts and hands in again. The new candidate starts again from step 2. jstack marks the old one superseded, so it can never land. After a landing, jstack runs the check on main itself. It admits no other landing until that check ends. If a pending check on main or a hold blocks a landing, Chiperus retries it when a check on main finishes.
5. **Issues.** For issues, the slice goes to a repair, below.

```requirements
story: As the chef, I want every review done by a cook that did not do the work, on exactly the commit that lands, so that a pass means something.
items:
  - { id: R-CHEF-8, when: "Chiperus asks to land a candidate whose base is no longer main", then: "jstack refuses and main does not move. The slice, resumed to merge main, hands in a new candidate that must pass the gates and review. The old candidate can never land", status: planned }
  - { id: R-CHEF-15, when: "Chiperus starts with the kitchen on and the last reviewing allocation of a current sealed candidate ended without a verdict", then: "even if it already handled the stop, Chiperus records a planned decision before requesting a new review of that same candidate", test: restart_requests_a_fresh_review_after_the_saved_stop_event }
  - { id: R-CHEF-17, when: "a reviewing cook ends without recording a verdict and no replacement has been requested", then: "Chiperus shows one notice naming the stopped review", test: a_reviewer_that_ends_with_no_verdict_is_told_to_the_chef_once }
```

## When a card is ==done==

A card is done when all its slices have landed and every check on it has a verified pass at the commit that holds them all.

1. When its last slice lands, jstack moves the card to Review and appends a `card` event for the move.
2. On that event, Chiperus calls `verify_card`, with an operation ID taken from the event. jstack runs the card's command checks at the commit that holds all its slices, and records each result in a verification record and `check` event.
3. On a passed verification, Chiperus moves the card to Done with `card_edit`. A failed verification is recorded against the card, the commit and the check; the card stays in Review.

A look check requires the chef's signed pass. Chiperus does not yet finish cards with look checks.

```requirements
story: As the chef, I want Done to mean every check passed on what landed, so that a card never looks finished early.
items:
  - { id: R-CHEF-9, when: "Chiperus moves a card to Done", then: "jstack refuses unless every slice has landed and every check has a recorded pass at a commit that holds all of them", status: planned }
```

## What ==wakes== it

Chiperus doesn't poll its cooks. It reads the kitchen's event log for records such as a hand-in, a gate result, a verdict or a landing. The [API Contract](api-contract.md#events) lists the events and their fields.

Chiperus keeps the epoch and sequence number of the last event it handled in its journal. On startup and on its 10-second tick, the host checks the log's position with `kitchen_status` and catches up with `read_events`, whether or not the chef has prompted it. Each reaction to an event takes its operation ID from that event. So an event handled twice sends the same requests, and jstack answers them as repeats.

It saves its place after each event, once that event is handled. An event that leads to a request is handled once the planned trail row is written and jstack has answered `done`, `accepted` or `refused`. For `done` or `refused`, the result row is written first. For `accepted`, the planned row stays open, and Chiperus reads on. An `open` answer is asked again before the place is saved. An event that is the final event of an open row's operation is handled once that row's result row is written. If a landing must wait for a check on main or a hold, Chiperus records it in the journal before advancing the event cursor and restores it before reading events on startup.

If the epoch has changed, Chiperus first looks up every planned row that is still open. `answered` closes the row with its result. `planned` and `unknown` come back fenced, and close it as never sent. `accepted` leaves it open. Chiperus then reads the new log from the start, and closes each open row on its final event, matched by the broker-wide operation ID. Until every row open at the reset is closed, it looks each one up again on every wake. So a final event that the new log does not hold still closes its row, through `answered`.

Chiperus's host, not its model, makes every routine request in the table below. It writes the planned and result trail rows from the request and jstack's reply. A stock brief is built from the card's and slice's pinned words. Events do not start model turns.

| Event | What it does |
|---|---|
| A cook hands in | Asks jstack to run the gates |
| A gate result | For a pass, asks for a reviewing cook. For a failure or timeout, asks for a correction against its failure record. |
| A verdict | Lands a pass. For issues, asks for a correction against its failure record. |
| A launch | `confirmed` checks the line. `failed` picks what starts next. `stopped` waits for the station's reconcile result: `released` resumes the slice with a fresh cook, `sealed` goes to the gates, and `parked` stays for the operation that asked for the park. |
| A scope request | Settles it as [scope](#scope) sets out |
| A landing | Checks the line. The check on main runs by itself. A landing of the card's last slice is followed by the card's move to Review. |
| A card moved to Review | Calls `verify_card`, as [when a card is done](#when-a-card-is-done) sets out |
| A check on main | Retries held landings when the check finishes. A `hold` permits only the fix to land. |
| A passed card verification | Moves the card to Done |
| A park result | Shows a notice about a dirty or unresolved station. The station stays blocked until the chef settles it. |
| The kitchen is switched | Holds or resumes, below |
| 30 minutes with no event | Checks the line |

Chiperus checks the line after catching up with events. Every decision has two rows in the [decision trail](../../jstack/trail/README.md) under the same operation ID: planned before it acts, and result afterwards.

```requirements
story: As the chef, I want my executive chef to keep the line moving without me, so that no admitted work waits without a cook and no cook stays quiet while I'm away.
items:
  - { id: R-CHEF-5, when: "a Chipolata cook seals a hand-in and nothing but jstack's events prompts Chiperus", then: "Chiperus's host runs the gates, asks for a review, lands the pass and waits until the check on main ends green, with no step from the chef and no model turn", status: planned }
  - { id: R-CHEF-6, when: "Chiperus stops after jstack has carried out an operation but before Chiperus recorded its result. It stops again after it handled an event but before it saved its place, while the log's epoch changes", then: "on restart it finds the first operation through read_trail and lookup, records its result, and does not do it again. It reads from its saved epoch and sequence number, or from the start of the new epoch. Handling the same event again sends the same operation IDs, which jstack answers as repeats", test: "R-CHEF-6 a restarted Chiperus closes what jstack carried out and what it fenced, does neither again, and reads on from its saved place or a new epoch" }
  - { id: R-CHEF-16, when: "jstack appends an event while Chiperus's pane is waiting for input", then: "Chiperus handles the event on its 10-second tick without a prompt", test: an_event_appended_while_the_pane_waits_is_handled_on_the_tick_with_no_prompt }
```

## Starting and ==restarting==

When Chiperus starts, or the kitchen is switched back on, it sorts out what was left half done before anything new starts. It works only from jstack's records, through its tools.

- **The kitchen.** It reads `kitchen_status` for the switch, the cook counts, the settings and the log's place.
- **Planned operations.** It reads its planned trail rows that have no result, with `read_trail`, and looks each one up. `answered` gives the result, which Chiperus records. `accepted` means the outcome is still to come as an event. `open` means wait. `planned` and `unknown` come back fenced. Chiperus then records the decision as never sent, and decides afresh under a new ID.
- **Unresolved hand-ins.** Chiperus never inspects a station. jstack's reconcile settles each stopped station from its finalise decision and its evidence. The line check reports the outcome, and Chiperus shows the chef a notice for each unresolved station.
- **Missing events.** jstack appends the event for any record that has none, so a crash between the two is never lost.
- **Stations.** Each station with no live cook is checked, as in the line check.
- **Host notices.** The pane shows notices saved by an earlier run that stopped before the pane showed them.

Then it reads the event log from its saved epoch and sequence number, or from the start of a new epoch, as [what wakes it](#what-wakes-it) sets out.

Before reading events on startup, Chiperus asks `line_check {recover_reviews: true}` for stopped reviews it can replace. It calls `request_review` with a new operation ID and `replaces` naming the stopped allocation, with a planned trail row before each request. It tries each reported candidate once per startup, not on each stop event. A recorded replacement decision supersedes the old stop notice, even if the stop event arrives later. If a replacement ends without a verdict, or cannot be admitted, Chiperus reports why.

## Checking the ==line==

The line check reports:

- the cook, commits ahead of main and uncommitted files
- the age of the last commit, the lease heartbeat and its age, and the age of the cook's last output
- whether a command is running, context used, to-dos and spend
- its state from jstack's last reconcile

Then Chiperus acts in the same turn:

- **No cook.** Admitted work with no cook gets one, in the order below.
- **Near its limit.** A cook above 80 per cent of its spend or context is parked, and a fresh cook resumes its slice with the same brief and its last commit.
- **Quiet too long.** A [quiet](../glossary/README.md) cook with no new commit, no new output for 30 minutes and no running command has been quiet too long, whatever it says. Chiperus replaces it, below. A cook running a command is working.

```requirements
story: As the chef, I want a cook replaced before it runs out of room or goes quiet for good, without disturbing work that is still moving.
items:
  - { id: R-CHEF-18, when: "a live cook is above 80 per cent of its context limit", then: "Chiperus parks it and resumes the slice with a fresh cook after the park completes", test: a_cook_above_80_per_cent_of_its_context_parks_and_its_park_resumes_the_slice }
  - { id: R-CHEF-19, when: "a cook has been quiet too long and no command is running", then: "Chiperus parks and replaces it once it is stopped, and leaves a working cook alone", test: a_cook_quiet_too_long_is_parked_then_replaced_and_a_working_one_is_left_alone }
```

## What starts ==next==

Chiperus reads the cards that could start with `read_board`. It gives each card's version, priority, age, dependencies with their lanes, slices, and whether the card can be admitted. Chiperus starts work in this order, while it has room:

1. A slice of a card already in Doing, before a new card.
2. Cards by priority, P0 first. Equal priorities go oldest card first.
3. Only a card whose `dependsOn` cards are all Done. A card naming a card that doesn't exist is blocked.
4. Only a card that can be admitted. jstack refuses a cook on any other, naming the reasons.
5. Only a slice whose owned paths are free. jstack [reserves](../jstack/architecture.md#path-reservations) each writing slice's paths and refuses a launch that would share one, naming the other card and slice. Each slice reserves its card's whole path set, so one card's slices run one after another. Code that two cards need goes first, as its own card that both name in `dependsOn`, and each consumer starts from a base that holds it once it has landed. That stops two cooks writing one file. It cannot stop two cards building the same logic in different files, which is the card writer's job.

Room is the cook limit in `kitchen.config`.

```requirements
story: As the chef, I want the right work to start when a cook slot is free.
items:
  - { id: R-CHEF-20, when: "there is room to open cooks and the board has eligible slices in Doing and Ready", then: "Chiperus starts a Doing slice before a Ready card, then goes by priority and age, and skips cards waiting for dependencies", test: a_doing_card_s_slice_starts_first_then_priority_then_age_and_never_a_card_waiting_on_another }
```

## ==Scope==

A cook that needs a path its card doesn't own asks with `suggest {text, paths}` on its card channel, and carries on with what it owns. jstack records it as a `scope` event, `requested`, for the slice. Chiperus's host settles it with no step from the chef when every path is inside the checkout grant:

1. It parks the slice and waits for the park result. A card's owned paths never change under a live allocation. Since a slice reserves its card's whole path set, a card has at most one live slice, so this is the only one.
2. It asks for `card_edit` with `scope`, adding the paths. Under the cook slots and plans locks, jstack checks them against the current grant and the [reservations](../jstack/architecture.md#path-reservations) at the card's version. Then, as one recoverable operation, it writes the new card version, refreshes the admission record to it, and adds the paths to the slice's reservation. A path another slice holds leaves the card as it is. The request waits, named, and the host tries again on that slice's landing or abandonment event, or after a restart from the open request.
3. It resumes the slice. jstack writes a fresh brief with the card's new owned paths for the fresh allocation, and the station gate permits exactly those.

A path outside the grant leaves the card as it is, and becomes one question for the chef, keyed to the scope request. Other work goes on while it waits. A replayed request settles once.

```requirements
story: As the chef, I want cooks that never wait on me for a path I already granted, and slices that never fight over files, so that no slice stalls on scope and parallel work never needs merging by hand.
items:
  - { id: R-CHEF-12, when: "a cook suggests a path inside the checkout grant that its card doesn't own, and Chiperus restarts while settling it", then: "with no step from the chef, the slice is parked, the card gains the path in one card edit, and a fresh allocation's station gate permits a commit to it. The replay makes no second edit", test: a_scope_request_inside_the_grant_parks_edits_once_and_resumes_and_a_replay_repeats_the_same_ids }
  - { id: R-CHEF-13, when: "a cook suggests a path outside the checkout grant", then: "the card and allocation are unchanged, the chef gets one question keyed to the request, and another eligible card still starts", status: planned }
  - { id: R-CHEF-14, when: "no model is connected", then: "the host still takes a passing hand-in through gates, review, landing and verification, asks for a correction against a failure record, and resumes a stopped cook, from events alone", status: planned }
```

## Replacing a ==cook==

Taking a lease back doesn't stop a cook. Chiperus replaces a cook that has been quiet too long only when jstack has proved that the old cook's process group is gone. jstack proves it from the launch record's process identity. Then jstack reassigns the station, and Chiperus opens a fresh cook with the same brief and the last commit. Without that proof, Chiperus leaves the station alone and tells the chef the cook is stuck.

```requirements
story: As the chef, I want a cook that has been quiet too long replaced only when the old one is really gone, so that two cooks never write to the same station.
items:
  - { id: R-CHEF-10, when: "Chiperus asks to replace a cook whose process is not confirmed stopped", then: "jstack refuses with not-stopped and no new cook opens there. Chiperus leaves the station alone and shows the chef, once, that the cook is stuck", status: planned }
```

## When things go ==wrong==

**A repair.** After a failed or timed-out gate or a review with issues, Chiperus asks jstack for a correction against the event's failure record, as the [repair budget](README.md#when-a-repair-fails) allows. jstack works out the slice, station, brief and check from the failure record. It charges the correction once its cook's launch is confirmed. When corrections for a budget key are spent, the slice stays blocked and Chiperus shows the chef a notice.

**Main goes red.** jstack owns the check on main. It runs after every landing, and jstack admits no other landing while it runs. When it fails, jstack starts a hold. The hold names the failing check, the landed commit and the failure record. jstack refuses every landing but the hold's fix. Chiperus reacts to the `main-check` event. On `hold`, it asks for one correction against the hold's failure record. The brief says to fix the failure, or to revert the landed slice when that is smaller. That correction is the hold's fix. It goes through the gates and review like any other slice. Its own check on main lifts the hold when it ends `green`. Chiperus never runs the check on main itself.

## When the kitchen is ==off==

Only the chef switches a kitchen on or off, with `jstack kitchen off` or `jstack kitchen on`. The switch is a record signed with the chef's key. A newly bound kitchen starts off. jstack reads the switch when it admits each gate run, review, landing and cook launch. Once the kitchen goes off, jstack refuses each one admitted afterwards. One already admitted finishes. A launch already admitted carries on until it is confirmed or fails. Then:

1. Chiperus asks jstack to park each cook. Each park ends one of three ways:
   - **Parked.** The cook stopped at its next safe point and committed its work on its slice branch as `wip:`. Its process stopped.
   - **Dirty.** The cook didn't reach a safe point within the kitchen's park time in `kitchen.config`, or its commit was refused. Its process is stopped, and its uncommitted files stay in the station.
   - **Unresolved.** The cook had sealed a hand-in, but its lease release wasn't confirmed. The station stays as it is, for jstack's reconcile to settle.
2. Chiperus shows the chef each dirty or unresolved station once in its pane.
3. A hand-in that arrives while the kitchen is off is sealed and waits. It is not sent to the gates.
4. Chiperus keeps running, opens no cook and writes no card.

The kitchen gives up its cooks to other kitchens once every cook's process is confirmed stopped. Switching it back on starts with the sorting out above, then a line check. Parked cooks then resume with their briefs.

```requirements
story: As the chef, I want switching a kitchen off to hold everything as it is, so that I can switch it back on without losing work.
items:
  - { id: R-CHEF-7, when: "the kitchen is switched off while cooks are live", then: "Chiperus asks jstack to park each live cook once, opens and resumes none, and shows the chef each station that ends dirty or unresolved, once", status: planned }
```
