---
title: API Contract
summary: The routes jstack gives the chef, cooks and the three agents, by build level, with the records they write and the kitchen settings they read.
swipe: Contract
type: contract
status: partial
availability: The CLI verbs in the CLI contract ship. The managed routes below are mostly new; each row says what exists today.
order: 62
related:
  - README.md
  - architecture.md
  - ../chiperus/api-contract.md
  - ../chipwarden/api-contract.md
  - ../detective-chip/api-contract.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

This contract lists every route into [jstack](README.md), who calls it and at which of jstack's build levels it arrives. The agents' own contracts define the shapes they see: [Chiperus](../chiperus/api-contract.md), [Chipwarden](../chipwarden/api-contract.md) and [Detective Chip](../detective-chip/api-contract.md). The [architecture](architecture.md) says how each route keeps its promises.

## The ==CLI==

The [CLI contract](../../jstack/cli/CONTRACT.md) is the reference for every shipped verb, its arguments and its refusals. Every verb takes `--json` and answers with one envelope: `verb`, `exit`, `ok`, `data`, `errors` and `sources`. Every error has a `code`, a `message` and a `fix`, the exact next command to run.

| Exit | Means |
|---|---|
| `0` | Done, or passed |
| `1` | Ran, and found issues |
| `2` | Could not run; nothing changed |
| `3` | Refused; nothing changed |

There is no flag that skips a refusal. The managed routes below use the same codes and envelope, and add the operation ID and events.

New verbs, by level:

| Level | Verb | Does |
|---|---|---|
| 1 | `jstack plans where` | Reports the kitchen's plans layout, plans folder, plans Git root, namespace and every resolved shared path, as in [private plans](plans.md#where-paths-resolve) |
| 1 | `jstack plans cutover` | Moves an in-repo board into the kitchen's namespace and retires it, signed with the chef's key, as in [the cutover](plans.md#cutover-from-today-s-board) |
| 2 | `jstack kitchen on`, `jstack kitchen off` | Switches the kitchen, signed with the chef's key |
| 3 | `jstack detective feature MENU` | Starts a feature investigation of a finished menu, for the chef |
| 4 | `jstack detective faults` | Starts a fault review, for the chef |

Once a kitchen has a managed-project binding, from level 3, the shipped routes that change what the managed routes own refuse and name the managed route to use: `station land`, `integrate`, and `card` writes other than a cook's own `claim`, `suggest` and `log`. A kitchen without a binding keeps them as they are.

## Every ==write==

An operation ID names one action, chosen by its caller. Before the action changes anything, jstack writes the operation record: the ID, the route, the caller's actor and a digest of the input. A repeat of the ID with the same input returns the first reply, and the operation's final event if it has one, and changes nothing. A repeat with different input is refused as a conflict. The trail's planned and result rows for that action share its ID but are keyed by it with `planned` or `result`, so they are not repeats of the action.

Each write that changes a record appends its events to the kitchen's [event log](architecture.md#the-event-log) with that record. The event's fields are set out in [Chiperus's contract](../chiperus/api-contract.md#events). Its `operation` and `step`, its place within that operation, name it across log resets. An event that also finishes another operation, such as an answer that closes a direction, names that one in `closes`.

```requirements
story: As the chef, I want every write done once however often it is asked, so that a retry can never do a job twice.
items:
  - { id: R-JSTK-10, when: "a managed write is repeated with the same operation ID and input", then: "jstack returns the first reply and changes nothing", status: planned }
  - { id: R-JSTK-11, when: "a managed write is repeated with the same operation ID and different input", then: "jstack refuses it as a conflict and changes nothing", status: planned }
  - { id: R-JSTK-3, when: "the host stops after writing a hand-in, gate result, verdict, landing or lease change but before its event, or partway through appending it", then: "on the next start the log holds that event exactly once, with its sequence number, operation ID and step", status: planned }
```

## ==Routes==

Each row is one route. **For** names the agent level that needs it. A level of jstack works on its own and is built on the one before, as the [overview](README.md#build-levels) sets out.

### Level 1. ==Records==

| Route | For | What it does | Today |
|---|---|---|---|
| Operation records | Chiperus 1 | Above. | Partly: the repair ledger and landing record one |
| Record reads | Chiperus 1 | `get_record` and operation lookup, by ID. Chiperus reads its own kitchen's; Chipwarden reads any kitchen its grant covers; Detective Chip reads only her snapshot; a cook reads none. An ID that never arrived says so. | New |
| Trail | Chiperus 1 | Rows carry an operation ID, with a planned row before an action and a result row after. A kitchen trail holds decisions made before any card exists. | New |
| Plans writer core | Chiperus 1 | Resolves a kitchen's plans from its binding on every route, and writes a bound kitchen's plans, starting with trail rows: one commit per call under the plans lock, replay by operation ID, and conflicts refused, as in [the Plans writer](plans.md#the-plans-writer). | Partly: the one-card publish route locks, rechecks the binding and commits |
| Event log | Chiperus 1 | Writes each record with its event, under the event log lock. On start, appends the event for any record that has none. Reports an operation interrupted only once it has proved nothing changed. Keeps the notice file beside the log. | New |
| Push delivery | Chiperus 1 | Reads notification records from a native Chipolata journal and sends each through the pane host with a stable delivery ID. The pane host drops an ID it has already shown and acknowledges it; jstack writes the record as sent only after that acknowledgement. | New; today only omp sessions push |

```requirements
story: As the chef, I want every decision written before and after it is acted on, so that I can always tell what was meant from what happened.
items:
  - { id: R-JSTK-12, when: "an agent writes a planned trail row and then stops before its result row", then: "the trail shows the operation planned with no result, and a lookup of that operation ID reports it open", status: planned }
  - { id: R-JSTK-14, when: "jstack stops after the pane host showed a push but before writing it sent, and sends it again on restart", then: "the pane host shows it once", status: planned }
```

### Level 2. ==Stations== and cooks

| Route | For | What it does | Today |
|---|---|---|---|
| Kitchen switch | Chiperus 2 | Records the kitchen as on or off, signed with the chef's key. The switch takes the cook slots lock, so a launch either started before it or is refused. | New |
| Card check list | Chiperus 2 | Reads `jstack-card-checks.json`, [below](#kitchen-files). | New |
| Card edits | Chiperus 2 | `card_edit` on one card through today's card library, signed as the executive chef, each shown in the board's History with Undo. | Partly: the card verbs write one card |
| Managed cook launch | Chiperus 2 | `open-cook` takes the brief as text and a command check's ID from the check list. Until level 4 it checks today's outcome approval, a `REQ-…` heading. It launches in the order set out in [Allocations](architecture.md#allocations), and undoes every step if any fails. | New; today the caller supplies a check file |
| Parallel slices | Chiperus 2 | `open-cook` opens a slice even when another station has changed the same files. Each slice merges main in before it lands. | New; today it refuses |
| Slices of a card in Doing | Chiperus 2 | `open-cook` opens a further slice of a card already in Doing, for the executive chef its admission record names. | New; today it opens only a Ready card |
| Park and resume | Chiperus 2 | Parks a cook as in [Station recovery](architecture.md#station-recovery). Resumes only a parked station, with a fresh cook, the same brief and the last commit; to merge main, it adds that instruction and marks the old candidate superseded once the new one is sealed. | New |
| Line check | Chiperus 2 | Reports each station's lease heartbeat and its age, and from the journal of the allocation its lease names: the age of the cook's last output, a running command, context used of the model's window, and spend of the allocation's limit. Reads other runtimes too. | Partly |
| Launch records | Chipwarden 2 | Writes a launch record for every cook started by any route, and a stop record once its process is confirmed stopped. | New |
| Admission records | Chipwarden 2 | Writes a card's admission record when it is admitted, naming the executive chef that admitted it, and keeps it as the card moves on. Until level 4, a move to Ready on the board writes it. When this ships, every card already in Doing or Review gets one. | New |

```requirements
story: As the chef, I want jstack to give my executive chef one safe route for each job, so that it never has to work around jstack to get work done.
items:
  - { id: R-JSTK-1, when: "the executive chef opens a second slice of a card it admitted and moved to Doing", then: "open-cook opens it in its own station; a request from any other actor is refused", status: planned }
  - { id: R-JSTK-2, when: "a native Chipolata cook is working", then: "the line check shows its lease heartbeat and age, and from the journal of its current allocation its last output's age, any running command, its context used of its window and its spend of its limit", status: planned }
  - { id: R-JSTK-4, when: "the executive chef asks to park a cook", then: "its process stops, and its station is recorded as parked with a wip: commit, dirty, or unresolved; only a parked station can be resumed", status: planned }
  - { id: R-JSTK-5, when: "a card check list entry has no id, a duplicate id, both or neither of run and look, an empty run, proves without a report, or a report path outside the worktree", then: "jstack refuses the list and names the entry", status: planned }
  - { id: R-JSTK-6, when: "the chef switches the kitchen off", then: "jstack refuses every gate run, review, landing and cook launch that starts afterwards, and the switch record verifies against the chef's key", status: planned }
  - { id: R-JSTK-7, when: "a check with proves exits 0 but its fresh report lacks a passing test of that exact name, has it skipped, or has that name twice", then: "the check fails", status: planned }
  - { id: R-JSTK-13, when: "a cook launch would take the kitchen above its cook limit, or fails after some of its steps", then: "no process starts, and the card, lease, allocation and slot are as they were before the launch", status: planned }
```

### Level 3. Gates, review and ==landing==

| Route | For | What it does | Today |
|---|---|---|---|
| Gate run | Chiperus 3 | Runs the gates on a clean copy of a sealed candidate and issues the check receipt. | New as a route; the receipt exists |
| Reviewer allocation | Chiperus 3 | Opens a reviewing cook whose actor is not in the candidate's contributor history, and records its signed verdict with `recordReview`. | New as a route; the checks exist |
| Landing | Chiperus 3 | `landLocal` for a named candidate, writing a landing record. Refuses when main has moved, while a hold is on except for its fix, and while the kitchen is off. | New as a route; the operation exists |
| Repairs | Chiperus 3 | `request_repair` for a recorded failure: a correction, a diagnosis or a trial, within the repair budget. Records each attempt against the failure, and refuses one past the budget. | Partly: the Go repair store records failures and dispatch |
| Red-main hold | Chiperus 3 | Records a hold naming the failing check, the first bad commit and the one fix slice allowed to land. Lifts it when that check passes on main, and records both. | New |
| Card moves | Chiperus 3 | Moves a card to Review once its last slice, from the card's slice list, has landed, and to Done only when every command check has a passed `check` event at a commit holding every slice and every look check has the chef's signed pass. | Partly: `card review` and `card move` |
| Card verification | Chiperus 3 | Runs every command check on a card against a clean copy of main once its last slice has landed, and records each result. Records the chef's signed pass for a look check. The operation's final event is its last check event, command or look. A failed check becomes a repair failure against the card, the commit and the check. | Partly: `card verify` uses a matching receipt or runs the command in a clean worktree, without the check list, events or repair failures |
| Investigator launch | Detective Chip 1 | Reached by `send_detective` or `jstack detective feature`. Answers `no-room` when the cook limit is full. Admits an allocation, writes the investigation record, opens a read-only station at a landing record under a lease, and starts `chipolata --investigator` with the request on stdin and the hand-in channels. Refuses a second investigation in a kitchen while one runs. Starts a stopped one again, at most twice. | New; today the skill runs in an agent harness |
| Report check | Detective Chip 1 | Takes a report only on the investigation's channel and live allocation. Checks it against the pinned commit, including each covered finding's test failing before her patch and passing after, in confined scratch worktrees. Refuses the whole report on any failure, and writes the report record when it accepts one. | Partly: `detective-chip.ts draft` checks fields, origins and lines |

A finished menu's landing is the landing record of its last card's last slice. Landings before level 3 have no landing record, so a menu finished before then cannot be investigated.

```requirements
story: As the chef, I want her report filed exactly once and only from a proven landing, so that investigations stay trustworthy and quiet.
items:
  - { id: R-JSTK-9, when: "an investigation is asked for while another runs in the same kitchen, or at a commit without a landing record", then: "jstack refuses it and starts nothing", status: planned }
  - { id: R-JSTK-15, when: "a managed kitchen runs station land, integrate, or a card write other than a cook's claim, suggest or log", then: "jstack refuses it and names the managed route", status: planned }
```

### Level 4. The ==Plans== writer

| Route | For | What it does | Today |
|---|---|---|---|
| Requirement approvals | Chiperus 4 | Signs and stores one outcome approval per requirement in the `requirements` block format, replacing the `REQ-…` heading. | New; today it signs one `REQ-…` heading |
| Card writing | Chiperus 4 | Writes every card of a `publish_cards` call and its menu in one plans commit, or none. | Partly: one card at a time |
| Card snapshot | Chiperus 4 | Records a card's snapshot when it is written, and admits it to Ready only if the snapshot still holds. | New |
| Finding routing | Detective Chip 2 | Files a report's Ideas, proposals, report record and fault row changes in one plans commit that names the investigation, then appends its events once. | Partly: `detective-chip.ts publish` writes Ideas directly |
| Proposals | Detective Chip 2 | Writes proposals only from an accepted report, and records the chef's `/adopt` and `/dismiss`, signed with the chef's key. | New |
| Fault rows | Detective Chip 3 | Writes one [fault row](../detective-chip/architecture.md#reviewing-faults) for each failed gate, review with issues, refused hand-in and `/fault`, keyed by its epoch and event, in the plans. Moves rows from their events: to `fixed` when their change's card is Done, or a compare result records its adopted requirement Met; to `accepted` when its proposal is dismissed; back to `open` when its change is abandoned. Moves the old log to history on its first write. | Partly: the faults module reads rows a playbook writes |

### Level 5. Many ==kitchens==

| Route | For | What it does | Today |
|---|---|---|---|
| Actor grants | Chipwarden 1 | Records, signed by the chef, the actor for Chipwarden and for each kitchen's Chiperus: installation, role, grant generation, public key and, for Chiperus, its kitchen. Checks the chef's signature, the actor's signature over each request and its time, the role, the kitchen and the generation. | Partly: the managed reviewer signs its decisions this way |
| Kitchen index | Chipwarden 1 | Writes an entry in the account's kitchen index whenever the chef signs a managed-project binding, refusing a name already in use. Lists every kitchen in it, by ID and name, with whether it is on. | Partly: the bindings exist; nothing gives Chipwarden the list |
| Kitchen reads | Chipwarden 1 | Reads one kitchen's menus, cards, stations, leases, line check, trail, and waiting reviews and repairs, by ID, for a signed request, without the chef's key. Names any part it couldn't read, and why. | Partly: `__project-read` returns cards with the chef's key |
| Revocation | Chipwarden 1 | Writes a binding's revocation to the kitchen index, then refuses every request for that kitchen. Its `withdrawn` events for the kitchen's open directions are appended to the kitchen's log like any record without its event, so a crash between the two is recovered on start. | New |
| Kitchen events | Chipwarden 2 | Reads one kitchen's event log after an epoch and sequence number, for a signed request. When the epoch has changed it answers `epoch-changed` with the new epoch, and the caller reads from the start, skipping events it handled by operation and step. | New |
| Drift check | Chipwarden 2 | Works out each [drift sign](../chipwarden/README.md#drifting-off-plan) from a kitchen's records, with its evidence. | New |
| Directions | Chipwarden 3 | Writes `direction` events, one direction at a time: `given` and `withdrawn` for Chipwarden's actor, `working`, `done` and `refused` for that kitchen's Chiperus, and `withdrawn` itself when the kitchen is switched off or revoked. A final event `closes` the `direct` operation. Refuses any write after a final one, and a `direct` for a kitchen that is off. | New |
| Cook limits | Chipwarden 4 | Records the limits for every kitchen that is on as one record signed by Chipwarden's actor, within the machine limit in Chipwarden's settings. Sets a kitchen's limit to zero as part of switching it off, and to its `kitchen.config` number as part of switching it on, until Chipwarden shares again. | New |
| Cook slots | Chipwarden 4 | Keeps the account's live cooks and open reservations in one file, changed only under its lock. Reserves a slot when an allocation is admitted, within the kitchen's and the machine's limits. Confirms it into a live cook only if it is still within the current limits when the process starts, and gives it back otherwise, when a launch fails, when it isn't confirmed within two minutes, or when its kitchen went off or was revoked first. Retires a slot that didn't survive a reboot. | New |
| Cook launch | Chipwarden 4 | The installed routes Dog Pen's `cook` calls. `__project-allocation ID` reads a held allocation and answers one JSON object: `allocation`, `state` (`held`), and `station` as an absolute path. `__project-launch-cook` starts the cook for it with the hand-in channels and confirms its slot. | New; Dog Pen calls them, but jstack has neither |

```requirements
story: As the chef, I want only Chipwarden to steer kitchens and only each kitchen's executive chef to answer, so that nothing else can pose as either.
items:
  - { id: R-JSTK-8, when: "a read, direction, answer or cook limit is signed by an actor without a current grant, for the wrong role or kitchen, under an old grant generation, or with a time more than a minute out", then: "jstack refuses it and reads or writes nothing", status: planned }
  - { id: R-JSTK-16, when: "the kitchen is switched off or its limit lowered while a launch holds a reservation", then: "whichever takes the cook slots lock first wins: the launch starts within the old state, or it is refused and no process starts", status: planned }
```

### Level 6. ==Releases==

| Route | For | What it does | Today |
|---|---|---|---|
| Release preparation | Chiperus 5 | Pins the commit to release. Finds every card with a landing record between the last published commit and that commit, and reports red naming any that isn't Done. Runs the release checks and the checklist at `[release] checklist`, both read at that commit, records each result and drafts the notes. | New; today a playbook |
| Release record | Chiperus 5 | Records a release as published, with its commit and version, when the chef reports that the publish command succeeded. The last published commit is the latest such record, or the repository's first commit when there is none. | New |
| Stage build | Chiperus 5 | `stageBuild`, as in [Stage build artefacts](architecture.md#stage-build-artefacts). | New |

## ==Records==

| Record | Holds | Where |
|---|---|---|
| Operation | Its ID, route, actor, input digest and reply | The kitchen's records |
| Event | As in [Chiperus's contract](../chiperus/api-contract.md#events) | The kitchen's event log, with its notice file beside it |
| Lease | `slice`, `holder`, `since`, `history`, `card` and `allocation`; its file time is the heartbeat | `jstack-lease.json` in the station's Git folder |
| Allocation | The cook, reviewer or investigator it admits, its station, card or investigation, repos, paths, operations, and its spend limit | The kitchen's records |
| Launch and stop | The process started for an allocation, by which route, its process ID, and when it was confirmed stopped | The kitchen's records |
| Hand-in | The sealed candidate, as in [Pin the candidate](architecture.md#pin-the-candidate) | The private review store |
| Check receipt and verdict | The gate results and the reviewing cook's signed verdict, bound to one candidate | The private review store |
| Landing | The operation ID, the refs before and after, the candidate, its card and slice | The kitchen's records |
| Repair and hold | Each repair attempt against its failure; a hold's failing check, first bad commit and fix slice | The kitchen's records |
| Card, menu, approval, proposal | As in [spec to cards](../chiperus/spec-to-cards.md) and [Detective Chip](../detective-chip/architecture.md#proposed-requirements) | The plans |
| Fault row | As in [Detective Chip](../detective-chip/architecture.md#reviewing-faults) | The plans, at `[paths.shared] faults` |
| Investigation and report | As in [Detective Chip](../detective-chip/architecture.md#one-investigation-at-a-time) | The kitchen's records, and from level 4 the plans |
| Kitchen switch | On or off, signed by the chef | The kitchen's records |
| Release | Its commit, version and whether it was published | The kitchen's records |
| Actor grant, kitchen index entry, cook limits, cook slots | As in [Chipwarden](../chipwarden/architecture.md) | `~/Library/Application Support/jstack/` |

## Kitchen ==settings==

Each kitchen's `kitchen.config` holds the settings jstack and the agents read. A required setting that is missing refuses the route that needs it, naming the setting. Settings marked new are added to a kitchen when the level that reads them ships.

| Section and setting | Holds | Read by |
|---|---|---|
| `[paths.shared] trail` | The decision trail's folder, in the plans, by the [path rule](plans.md#where-paths-resolve) | Every agent |
| `[paths.shared] faults` | The fault log, in the plans, by the [path rule](plans.md#where-paths-resolve) | Fault rows, Detective Chip, the kitchen display |
| `[paths.shared] todos` | Cooks' to-do lists. Never in a bound kitchen's plans. | The line check |
| `[paths] private` | Paths that never leave the machine | Git's gates |
| `[tests] command` | The kitchen's own check, the first gate | Gate run |
| `[team] cook`, `cook_env`, `cook_agent` | The harness command that runs a cook on another runtime, the variables it gets, and the canvas agent that starts it | Today's `open-cook` |
| `[team] cook_limit` | New. The most cooks at once. Required by Chiperus. | Managed cook launch |
| `[team] park_minutes` | New. How long a parked cook has to reach a safe point. Required by Chiperus. | Park and resume |
| `[team] cook_model` | New. The model a native cook runs on | Managed cook launch |
| `[commit]` | How the repository writes commits | `commit` |
| `[budgets]` | What may be paid for, the GitHub API rate and telemetry | Every route that reaches the network |
| `[display] rebuild` | The command that rebuilds the chef's display after a landing that changes it | `integrate` |
| `[release] checks`, `checklist` | New. Release-only checks as check list IDs, and the checklist's path | Release preparation |
| `[chipwarden] menu_limit`, `landing_gap` | New. Two drift sign thresholds | Drift check |
| `[detective] review_after`, `review_every`, `check_seconds` | New. When a fault review is due, and how long one check run may take | Chiperus, report check |

## Kitchen ==files==

| File | Holds |
|---|---|
| `jstack-checks.json` | The gate policy, unchanged |
| `jstack-card-checks.json` | The [card check list](../chiperus/api-contract.md#the-check-list). Each entry has an `id` and exactly one of `run`, a non-empty list of arguments, or `look`. `proves` needs `report`, a path inside the worktree. `open_cook` takes only an entry with `run`. |
| `kitchen/jstack.lock` | jstack's version and the hash of each file `sync` copied in |
