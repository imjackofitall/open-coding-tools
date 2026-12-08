---
title: Later levels
summary: The jstack routes, requirements and rules that arrive at levels 4 to 6, once levels 1 to 3 are frozen.
swipe: levels
type: contract
status: specified
availability: Specified, not built. Levels 1 to 3 come first, as the overview's build levels set out.
order: 64
related:
  - README.md
  - architecture.md
  - api-contract.md
  - plans.md
  - ../chiperus/api-contract.md
  - ../chipwarden/api-contract.md
  - ../detective-chip/api-contract.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

This page holds what jstack's levels 4 to 6 add. The [API contract](api-contract.md) and the [architecture](architecture.md) hold only what levels 1 to 3 need, and every rule on them holds here too. Each route below is an operation, as [every write](api-contract.md#every-write) sets out, and each of the chef's writes uses the chef's [envelope](api-contract.md#protected-writes). The rows read as in [the route manifest](api-contract.md#the-route-manifest). Before its level, a route answers `refused`, code `level`, and changes nothing.

## Level 4. The ==Plans== writer

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Outcome approval, `jstack approve requirement` | The chef's key | `{requirement, spec, revision, text}` in the chef's [envelope](api-contract.md#protected-writes), where `text` is the digest of the requirement's text, as [approve the outcome](../chiperus/spec-to-cards.md#approve-the-outcome) sets out | `done`. No event. | The chef | Stores one approval per requirement at `approvals/<requirement>.json`, in the `requirements` block format, replacing the one-spec form of `jstack approve spec`. |
| `compare_spec` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with each requirement's finding. One `compare` event. | Chiperus 4 | Records, for each requirement, its finding, its text digest and the code revision. For Met it also holds the protected runner's receipt for the named test passing at that revision. jstack runs that test itself. Chiperus never supplies a pass. |
| `publish_cards` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) and [write the cards](../chiperus/spec-to-cards.md#write-the-cards) | `done`, with each key's card ID and snapshot. One `menu` event and one `card` event per card. | Chiperus 4 | Writes every card and the menu in one plans commit, or none, with each card's snapshot. |
| `admit` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`. One `admission` event. | Chiperus 4 | Moves a card to Ready only if its snapshot still holds, and writes its admission record. |
| Report filing | The investigation's allocation, through its `report` | [Where findings go](../detective-chip/architecture.md#where-findings-go) | As the investigator's `report`, with where each finding went | Detective Chip 2 | Files the report record, Ideas, proposals and fault row changes in one plans commit, then appends its events once. |
| `/adopt P-ID R-ID` and `/dismiss P-ID`, as `jstack proposal adopt` and `jstack proposal dismiss` | The chef's key, from Chiperus's pane | `{proposal, requirement}` for an adoption and `{proposal}` for a dismissal, in the chef's [envelope](api-contract.md#protected-writes), as [proposed requirements](../detective-chip/architecture.md#proposed-requirements) sets out | `done`. One `proposal` event. | Detective Chip 2 | Changes a proposal's state as Detective Chip's table sets out. |
| `/fault TEXT`, as `jstack fault` | The chef's key, from Chiperus's pane | `{text, cause}` in the chef's [envelope](api-contract.md#protected-writes), where `cause` is one of the fixed list or empty, as [reviewing faults](../detective-chip/architecture.md#reviewing-faults) sets out | `done`. One `fault` event, `recorded`. | Detective Chip 3 | Records the chef's fault source, from which jstack writes the row. |
| Fault rows | jstack only, from each fault source | [Reviewing faults](../detective-chip/architecture.md#reviewing-faults) | `fault` events | Detective Chip 3 | Below. |
| `send_detective` with `faults`, and `jstack detective faults` | Chiperus's actor. The chef's key. | Detective Chip's [events](../detective-chip/api-contract.md#events) | As the `send_detective` row | Detective Chip 3 by the chef, Chiperus 4 | Accepts a fault review request. |
| `card_edit`, with `split`, `merge` or `undo`, and the chef's `split` and `undo` on the display through `jstack plans write` | Chiperus's actor. The chef's key. | Chiperus's [card edits](../chiperus/api-contract.md#card-edits), and the chef's `{mutations}` | `done`, with the plans commit. One `card` event per card changed. | Chiperus 4 | One Plans writer call, however many cards it changes. `undo` is a new checked call, as in [one call](plans.md#one-call-one-commit). |
| `send_detective` and `jstack detective feature MENU` | Chiperus's actor. The chef's key. | Detective Chip's [events](../detective-chip/api-contract.md#events) | `accepted`, with one `investigation` event, `waiting`. The final event is the `investigation` event that closes this operation. | Detective Chip 1 by the chef, Chiperus 4 | Below. |
| Investigator's `report` | The investigation's allocation, on descriptors 3 and 4 | Detective Chip's [report](../detective-chip/api-contract.md#the-report) | One line of JSON back, accepted or refused whole | Detective Chip 1 | Checks the report against the pinned commit, as [how her report is checked](../detective-chip/architecture.md#how-her-report-is-checked) sets out. Writes the report record beside the investigation record. From Detective Chip's level 2, the report is filed in the plans instead. |
| `kitchen_records` for the investigator | The investigation's allocation | Detective Chip's [model tools](../detective-chip/api-contract.md#model-tools) | `done`, with records from the snapshot | Detective Chip 1 | Reads only the records the investigation's snapshot holds. It never reads the live plans. |

Fault rows follow Detective Chip exactly. The sources are her [one table of fault sources](../detective-chip/architecture.md#reviewing-faults), and the moves between states are her [one definition of a fixed fault](../detective-chip/architecture.md#when-a-change-is-done) and its abandonment rule. jstack does not restate them. What jstack adds is how it writes them. Each source record lists its fault row as an effect. jstack writes the row from that record in a plans commit, then appends the row's `fault recorded` event. Recovery writes a row for any source record that has none, so a row is never written twice or lost. A source recorded before this level gets no row. The old log moves to history on the first write, as Detective Chip sets out.

Investigations arrive at this level, after the freeze of levels 1 to 3. An investigator runs on the [one launch](architecture.md#allocations), with a `ready` line on her report channel like every role.

An investigation request is accepted once, whenever it is valid, however busy the kitchen is. jstack writes it as `waiting` and appends its `waiting` event. It never refuses a request for being busy. It refuses only for a reason that asking again can't fix, with the codes in Detective Chip's [events](../detective-chip/api-contract.md#events). A request repeated under its operation ID returns the first answer. A waiting request survives every restart. jstack starts it when the kitchen has room within its cook limit and no other investigation runs. Requests start in the order they arrived. A feature investigation is pinned to its menu's finishing landing, which jstack works out when it accepts the request. A fault review is pinned to main's latest landing when it starts. In a kitchen with no landing yet, a fault review waits for the first. Starting writes the investigation record with its snapshot, as [one investigation at a time](../detective-chip/architecture.md#one-investigation-at-a-time) sets out. It then launches the investigator through the [one launch](architecture.md#allocations). jstack starts a stopped investigator again at most twice. It stops her while the kitchen is off, without counting that stop, and starts her again when the kitchen is back on. The one terminal event is the `investigation` event with `reported`, `clear` or `refused`, which closes the request's operation.

A finished menu's landing is the newest landing record among its cards' slices. Landings before level 3 have no landing record, so a menu finished before then cannot be investigated.

```requirements
story: As the chef, I want Detective Chip asked for once and started once, so that no investigation is lost and none runs twice.
items:
  - { id: R-JSTK-9, when: "an investigation is asked for while another runs and every cook slot is taken, the same request is repeated, and the host restarts", then: "jstack answers accepted once with one waiting event, and the repeat returns that answer and writes nothing. After the restart the request still waits. It starts once when room frees and the other has ended, pinned at its menu's finishing landing. Only a menu with no landing record is refused", status: planned }
```

## Level 5. Many ==kitchens==

Every Chipwarden route arrives at this level. Chipwarden's levels 1 to 4 each need jstack's level 5, as [Chipwarden's build levels](../chipwarden/README.md#build-levels) say.

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Chipwarden's actor grant, `jstack actor grant` and `jstack actor revoke` with role `chipwarden` | The chef's key | `{role, installation, generation, public_key}` to issue and `{role, generation}` to revoke, in the chef's [envelope](api-contract.md#protected-writes) with destination `account`, as [who it is](../chipwarden/architecture.md#who-it-is) sets out | `done`. No event. | Chipwarden 1 | Records the actor for Chipwarden, as level 1 does for Chiperus. |
| `operation` | Chipwarden's actor | [Replay](api-contract.md#replay) | `done`, with the state and any reply | Chipwarden 1 | The lookup, for Chipwarden's operations. Its trail is its own, so it never sees `planned`. |
| `kitchens` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, one row per kitchen | Chipwarden 1 | Lists the kitchen index, as below. |
| `kitchen_records`, `read_file`, `search_files` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, naming any part it couldn't read and why | Chipwarden 1 | Reads one kitchen's menus, cards, stations, leases, line check, trail, and waiting reviews and repairs, from its plans branch and records. File reads are at main in that kitchen's checkout. |
| Revocation, `jstack binding revoke` | The chef's key | `{binding}` in the chef's [envelope](api-contract.md#protected-writes), as at level 1, and [which kitchens it looks after](../chipwarden/architecture.md#which-kitchens-it-looks-after) | `done`. A `direction` event, `withdrawn`, for each open direction. | Chipwarden 1 | From this level the same verb also writes the binding's revocation to the kitchen index, then refuses every request for that kitchen. Recovery appends any `withdrawn` event still due. |
| `kitchen_events` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, with events, or `epoch-changed` | Chipwarden 2 | As `read_events`, for any kitchen in the index. |
| `drift_check` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, with each sign, its evidence, and the event sequence number it was worked out at | Chipwarden 2 | Works out Chipwarden's [one definition of drift](../chipwarden/README.md#drifting-off-plan) from one kitchen's records, as of the request's signed time. It is a pure reading, and writes nothing. |
| `direct`, `withdraw` | Chipwarden's actor | Chipwarden's [directions and answers](../chipwarden/api-contract.md#directions-and-answers) | `accepted` with the direction ID, or `done`. `direction` events. | Chipwarden 3 | Gives or withdraws one direction. Refuses a `direct` for a kitchen that is off, and any write after a final one. |
| `answer_direction` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`. One `direction` event. | Chiperus with Chipwarden | Answers `working`, `done` or `refused`. The first `done`, `refused` or `withdrawn` is final and closes the `direct` operation. |
| `set_cook_limits` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`. One `cook-limit` event per kitchen. | Chipwarden 4 | Records every kitchen's limit as one record in the account folder, within the machine limit. |
| `__project-allocation` | Play Pen, holding the installed broker's executable fence | Three arguments, the installation ID, the project and the allocation ID | One JSON object of at most 8 KB, with `allocation`, `state` and `station`. `state` is `held` and `station` is an absolute path. | Play Pen | Reads a held allocation. |
| `__project-launch-cook` | Play Pen, holding the fence | The same three arguments | The cook's own terminal | Play Pen | The launcher, on the [one launch](architecture.md#allocations), with the fence handed over as it sets out. |
| `station reconcile`, from Play Pen | Play Pen, with its evidence of the exit | [Station recovery](architecture.md#station-recovery) | As at level 2 | Play Pen | As at level 2. jstack proves the stop itself. |

The kitchen index has an entry for every live managed-project binding, written when the chef signs it. jstack refuses a name already in use. When this level ships, it adds an entry for each live binding signed before. Planning-only and pending bindings get none. `kitchens` lists each with its ID, name, checkout, whether it is on, its cook limit, and how many cooks are working, quiet, parked and stopped. Chipwarden's own journal records when it last read each kitchen in full. Chipwarden watches each kitchen's [wake notice](architecture.md#the-event-log), the same file Chiperus watches.

Cook slots move to the account at this level. jstack keeps the account's live cooks and open reservations in one file, changed only under the cook slots lock. A launch reserves a slot within the kitchen's and the machine's limits. It confirms the slot only when the cook acknowledges its start and the slot is still within the current limits. It keeps the slot charged until the process group is proved gone, as [allocations](architecture.md#allocations) sets out. A switch-off sets the kitchen's limit to zero, and a switch-on sets it to its `kitchen.config` number, until Chipwarden shares again.

```requirements
story: As the chef, I want only Chipwarden to steer kitchens and only each kitchen's executive chef to answer, so that nothing else can pose as either.
items:
  - { id: R-JSTK-8, when: "a read, direction, answer or cook limit is signed by an actor without a current grant, for the wrong role or kitchen, under an old grant generation, or with a time more than a minute out", then: "jstack refuses it and reads or writes nothing", status: planned }
  - { id: R-JSTK-16, when: "the kitchen is switched off or its limit lowered while a launch holds a reservation, or a reservation reaches two minutes while its process runs", then: "whichever takes the cook slots lock first wins. Either the launch starts within the old state, or it is refused and no process starts. A slot whose process runs is never freed by expiry", status: planned }
  - { id: R-JSTK-28, when: "Play Pen launches a cook through __project-launch-cook, and the same cook is launched through open_cook", then: "both write the same launch record states and charge the same slot, the cook's descriptors 3 to 6 are jstack's channels in both, and Play Pen's fence never reaches the cook", status: planned }
```

## Level 6. ==Releases==

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Release baseline, `jstack release baseline` | The chef's key | `{commit}` in the chef's [envelope](api-contract.md#protected-writes), where `commit` is a commit or `none` | `done`. No event. | The chef | Records, once, the last commit published before the kitchen had landing records, or `none` for a kitchen that has never published. Release preparation refuses until one exists. |
| `prepare_release` | Chiperus's actor | Chiperus's [preparing a release](../chiperus/api-contract.md#preparing-a-release) | `accepted`. `check` events, then one `release` event, `ready` or `red`. | Chiperus 5 | Below. |
| Release look, `jstack release look`, from the Verify page | The chef's key | `{version, commit, checklist, line, result}` in the chef's [envelope](api-contract.md#protected-writes), where `checklist` and `line` are digests and `result` is `pass` or `fail` | `done`. One `check` event. | The chef | Records the chef's pass or fail for one look line of the checklist. The signature covers the kitchen, the version, the release commit, the checklist's digest and the line's digest. |
| Release record, `jstack release record` | The chef's key | `{version, commit, command}` in the chef's [envelope](api-contract.md#protected-writes), where `command` is the publish command's digest | `done`. One `release` event, `published`. | The chef | Records a release as published, once the chef reports that the publish command succeeded. |

Release preparation pins one commit and reads everything at it. It refuses a commit that doesn't descend from the last published commit. That is the latest release record, or else the baseline. It finds every card with a landing record between the two, and reports red naming any that isn't Done. It runs the kitchen's check, the release checks in `[release] checks`, and each command item of the checklist at `[release] checklist`. Each runs through the protected runner on a clean copy of that commit. It records each result. The checklist is a Markdown list in the repository. Each item is a check list ID, which jstack runs, or a line the chef signs as a look. It drafts the notes into the plans at `releases/<version>.md`. It fills the version and commit into the command in `[release] publish`, as read at that commit. Preparation never contacts a publication destination.

The release is `ready` only when every result passed at that commit and every look line has the chef's pass for that commit and that checklist. The `ready` record holds the commit, the version, the checklist's digest, each result's ID, each look's signature, and the publish command with its digest. A new commit needs a new preparation, and no result or look carries over. The release record must name that commit, version and command digest, signed with the chef's key. jstack refuses any other.

```requirements
story: As the chef, I want a release handed to me ready to run and recorded only on my word, so that publishing is one decision and the record says exactly what went out.
items:
  - { id: R-JSTK-29, when: "release preparation pins a commit while main moves on, a checklist command fails at that commit, and a look line is unsigned. Then preparation runs at a later commit where the command passes and the chef signs the look for that commit", then: "the first is reported red naming the command and the look, with no publish command offered. The second is ready, holding that commit, the checklist digest, every result, the look's signature and the publish command. Neither makes a network call to a publication destination", status: planned }
  - { id: R-JSTK-30, when: "a release record is signed by an actor key, names a commit or version other than its ready record's, or names another publish command, and then one is signed by the chef for the ready record's commit, version and command", then: "jstack refuses the first three and records nothing, and records the fourth as published", status: planned }
```

Run retention arrives at this level, because a release record names the runs it relied on. jstack removes a run's folder once `[runs] keep_days` days have passed since the run ended, or 30 days when that is unset. It does this at the start of a host call. It never removes a folder that a live receipt, a release record or an open investigation names. A receipt is live while a candidate, landing or card verification still relies on it.

```requirements
story: As the chef, I want old run folders cleared without losing any evidence still in use, so that the records stay small and every receipt can still be checked.
items:
  - { id: R-JSTK-35, when: "[runs] keep_days is 2 and four run folders are 3 days old, one named by a live receipt, one by an open investigation, one by a release record and one by nothing. In a second case, keep_days is unset and folders are 29 and 31 days old", then: "only the folder named by nothing is removed in the first case, and only the 31-day-old folder in the second", status: planned }
```

## Who else ==runs==

Level 4 brings the investigator, and level 5 brings Chipwarden and Play Pen's launch. Each reaches only what this table gives it, by the rule of [the trust boundary](architecture.md#the-trust-boundary). Checks in the protected runner also run her findings from level 4, and release checks from level 6, by that rule.

| Process | Git objects and metadata | Files | Inherited descriptors | Credentials | Network |
|---|---|---|---|---|---|
| Investigator | A read-only station repository at the pinned commit, by the same rule | Her station, read-only. Her shell writes only scratch. | 0 to 4 | Her model connection | The model provider. Her shell has none. |
| Chipwarden | None. Its file reads are routes, at main. | None of a kitchen's | Its pane's | Its actor key, held by Chipolata | The model provider |

From level 4, an investigator sends `ready` and then each report on descriptors 3 and 4, each as one line of JSON with a request ID, as a reviewing cook sends its decisions. A restart under a new allocation gets new channels. jstack answers a repeated report from the investigation record, by its operation ID.

An investigator's allocation needs no card, brief, check or outcome approval, because it can change nothing but its report. It needs the kitchen's checkout grant, and a request signed by the kitchen's Chiperus, or by the chef for `jstack detective`.

From level 4, an investigator is stopped by switch-off like a parked cook, and the stop is not counted. The switch decides at the plans commit whether her report is filed or refused, as [where findings go](../detective-chip/architecture.md#where-findings-go) sets out.

Play Pen's descriptor 3 is not the cook's. Play Pen passes `__project-launch-cook` its executable fence on descriptor 3. Before the launcher makes any channel, it moves the fence above descriptor 6 and marks it close-on-exec. It holds the fence until the cook's group is proved gone. So the fence never reaches the cook, and the cook's descriptor 3 is always its hand-in channel.

## Release ==evidence==

Level 6 adds one way for evidence to stop counting, beside those in [evidence keys](architecture.md#evidence-keys).

- **A changed checklist.** For a release, the checklist's digest is in every look signature and in the `ready` record, so a changed checklist needs every look signed again.

## Later ==records==

| Record | Holds | Where |
|---|---|---|
| Proposal | As in [Detective Chip](../detective-chip/architecture.md#proposed-requirements) | The plans |
| Fault row | As in [Detective Chip](../detective-chip/architecture.md#reviewing-faults) | The plans, at `[paths.shared] faults` |
| Investigation and report | As in [Detective Chip](../detective-chip/architecture.md#one-investigation-at-a-time), with each waiting request | The kitchen's records, and from level 4 the plans |
| Release | Its commit, version, checklist digest, results, look signatures, publish command, and whether it was published | The kitchen's records |
| Kitchen index entry, cook limits, account cook slots | As in [level 5](#level-5-many-kitchens) and [Chipwarden](../chipwarden/architecture.md) | `~/Library/Application Support/jstack/` |

## Later ==settings==

These settings are added to a kitchen when the level that reads them ships, as [kitchen settings](api-contract.md#kitchen-settings) sets out.

| Section and setting | Holds | Read by |
|---|---|---|
| `[tests] one` | New. The command that runs one named test and writes its JUnit report to `$JSTACK_JUNIT`, with `{test}` in it | [Report check](../detective-chip/architecture.md#how-her-report-is-checked) |
| `[tests] paths` | New. Git pathspec globs of test code, fixtures and test configuration, read at the pinned commit. Without it, every covered finding is refused. | [Report check](../detective-chip/architecture.md#how-her-report-is-checked) |
| `[release] checks`, `checklist`, `publish` | New. Release-only checks as check list IDs, the checklist's path, and the publish command the chef runs, with `{version}` and `{commit}` in it | Release preparation |
| `[chipwarden] menu_limit`, `landing_gap` | New. Two drift sign thresholds | `drift_check` |
| `[detective] review_after`, `review_every`, `check_seconds` | New. When a fault review is due, and how long one check run may take | Chiperus, [report check](../detective-chip/architecture.md#how-her-report-is-checked) |
| `[runs] keep_days` | New at level 6. How many days a run's folder is kept after the run ended, 30 when unset | [Retention](#level-6-releases) |

## What ==exists== today

| Part | Starting point in the code |
|---|---|
| Investigations | `detective-chip.ts draft` checks a report's fields, origins and lines. The faults module reads rows a playbook writes. |
| Play Pen launch | Play Pen's [`cook`](../../play-pen/cook.go) calls `__project-allocation` and `__project-launch-cook`, which jstack does not have yet. |
