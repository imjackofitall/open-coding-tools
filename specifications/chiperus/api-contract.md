---
title: API Contract
summary: How Chiperus is started, the tools its model may call and what each returns, the confined shell, and what it records.
swipe: Contract
type: contract
status: specified
availability: Specified, not built. Tools marked new in the jstack spec need a jstack route that doesn't exist yet. The build levels on the overview say what is built first.
order: 43
related:
  - README.md
  - architecture.md
  - display.md
  - ../chipolata/api-contract.md
  - ../jstack/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

This contract records what [Chiperus](README.md) keeps stable for the chef, [Play Pen](../play-pen/README.md), [jstack](../jstack/README.md) and the model. Anything not listed here, such as the pane, keys and refusal cards, follows [Chipolata's contract](../chipolata/api-contract.md) unchanged.

## Command ==line==

```text
chipolata --executive-chef
chipolata --executive-chef --validate-config
```

- Run it from the root of the kitchen's main checkout. There is no `--allow-write`, `--check` or `--task`. The kitchen supplies everything else:
  - the [checkout grant](authority.md) and the outcome approvals
  - the plans and trail paths, the cook model, the cook limit and the park time, in `kitchen.config`
  - the card check list, in `jstack-card-checks.json`
- It refuses to start in four cases: without an approved checkout grant for this checkout, without a current actor grant for this kitchen, without a cook limit or park time in `kitchen.config`, or while another Chiperus runs for the same kitchen. A refused launch returns `2`, with the reason and the next step. It connects to no model.
- `--validate-config` reports the kitchen, its grant and its paths, and from `kitchen_status` whether it is on or off, its cook limit, its park time and its cooks' model. It names anything missing, then exits. It connects to no model and opens no pane.
- Until Play Pen exists, the chef starts it in a Nodeterm pane. Play Pen will start the same command.

```requirements
story: As the chef, I want my executive chef to start only in a kitchen I approved, so that it can never run against the wrong checkout.
items:
  - { id: R-CAPI-1, when: "the executive chef mode starts outside an approved kitchen checkout", then: "it exits 2 with the reason and next step, before any model connection", status: planned }
  - { id: R-CAPI-2, when: "a second executive chef starts for a kitchen that already has one running", then: "the second is refused and the first is untouched", status: planned }
```

## What a tool ==returns==

Every field is required, and unknown fields are refused, as in Chipolata. Every tool that changes something takes an `operation` ID that Chiperus chooses. Each tool returns one of four shapes, as [jstack's CLI](../jstack/api-contract.md#the-cli) sets them out. `id` is jstack's broker-wide ID for the operation.

| Shape | Means |
|---|---|
| `{operation, id, status: "done", result}` | It finished. Each tool's `result` is shown below. |
| `{operation, id, status: "accepted", receipt}` | jstack has admitted it. The receipt never changes. The outcome arrives later as the operation's final event, under the same `id`. |
| `{operation, id, status: "open"}` | jstack has the operation and is still admitting or recovering it. Nothing is decided yet. Ask again, or wait for its events. |
| `{operation, id, status: "refused", code, reason, next}` | Nothing changed. |

A repeat of an operation ID that already ran returns its first receipt and changes nothing. If jstack is still admitting the operation, the repeat returns `open`. jstack's [replay](../jstack/api-contract.md#replay) sets this out.

Chiperus makes each operation ID so that a restart sends the same ID for the same decision. A reaction to an event takes its ID from that event: its broker-wide operation ID, its step and the action. So handling the event again repeats the request and does nothing new. A decision that the chef or the line check prompts takes a fresh ID. Its planned trail row records that ID before the request is sent.

A trail row is a write of its own, with its own `request` ID. It names the operation it is about and its phase, `planned` or `result`. So a planned row and its result row are two writes. Neither repeats the action.

## ==Events==

An accepted operation produces one or more events in the kitchen's event log. Each event has:

| Field | Holds |
|---|---|
| `seq` | Its place in the log |
| `epoch` | The log's epoch ID, which changes whenever the log is reset |
| `time` | When it was written |
| `operation` | The broker-wide ID of the operation it belongs to |
| `kind` | What happened, below |
| `subject` | What it is about: the candidate, slice, card, check ID or commit |
| `outcome` | How it ended, below |
| `record` | The ID of jstack's full record, such as a check receipt, a verdict or a failure record, read with `get_record` |
| `step` | Its place within its operation, so `operation` and `step` name it across log resets and across callers |
| `closes` | Another operation this event also finishes, such as the `direct` an answer closes, or empty |
| `final` | `true` on the operation's last event |

| `kind` | `subject` | `outcome` |
|---|---|---|
| `gates` | the candidate | `started`. Then a run's outcome, `passed`, `failed`, `timed-out`, `stopped` or `interrupted`, as jstack's [runs](../jstack/api-contract.md#runs) set out. Or `refused`. |
| `verdict` | the candidate | `started`, `passed`, `issues`, `inconclusive`, `withdrawn`, `refused`, or `failed` when no decision was recorded |
| `launch` | the allocation | `started`, `confirmed`, `failed`, `stopped` |
| `park` | the slice | `parked`, `dirty`, `unresolved` |
| `scope` | the slice, with the paths and why | `requested`, from a cook's `suggest {paths, why}`. From level 2. |
| `repair` | the slice or card | `started`, `failed`, `refused`. Diagnosis comes after the freeze. |
| `check` | the card and check ID, at a commit | A run's outcome, `passed`, `failed`, `timed-out`, `stopped` or `interrupted`. A look check's event is `passed` or `failed`, from the chef's signed pass. |
| `lease` | the station | `taken`, `released`, `reclaimed`, `expired` |
| `kitchen` | the kitchen | `on`, `off`, `revoked` |
| `replace` | the slice | `refused`, when the old cook's process isn't confirmed stopped |
| `admission` | the card | `admitted` |
| `card` | the card | `changed`, with what changed: words, slices, checks, lane, split, merge, archive or restore |
| `menu` | the menu | `changed` |
| `investigation` | the investigation ID | `waiting`, `started`, `reported`, `clear` or `refused` |
| `fault` | the fault row ID | `recorded`, `classified`, `queued`, `fixed`, `accepted`, `reopened` |
| `direction` | the direction ID | `given` or `withdrawn` from [Chipwarden](../chipwarden/api-contract.md#directions-and-answers). `withdrawn` from jstack when the kitchen is switched off or revoked. `working`, `done` or `refused` from Chiperus. `done`, `refused` and `withdrawn` are final. |
| `cook-limit` | the kitchen | the new limit |
| `release` | the commit | `ready`, `red` |
| `compare` | the spec and code revision | `compared`, with each requirement's finding in its record |
| `hand-in` | the candidate, or the slice when refused | `sealed`, `refused` |
| `proposal` | the proposal ID | `adopted`, `dismissed`, from the chef |
| `landing` | the candidate and commit | `started`, `landed`, `refused` with the reason, such as `kitchen-off`, `main-moved`, `main-check-pending` or `hold` |
| `main-check` | the landed commit | `pending`, then `green` or `hold`, final, as jstack's [check on main](../jstack/api-contract.md#the-check-on-main) sets out |

Any kind can also end `interrupted`. jstack reports `interrupted` only after it has proved the operation changed nothing. Until it can prove that, the operation has no final event and stays open. Until jstack has reconciled the operation, it refuses any other landing on the same refs.

```requirements
story: As the chef, I want the model's requests checked before anything runs, so that a malformed or repeated call can never do half a job or a job twice.
items:
  - { id: R-CAPI-3, when: "a tool call has a missing or unknown field", then: "the call is refused and nothing runs", status: planned }
  - { id: R-CAPI-5, when: "a tool call repeats an operation ID that already ran", then: "jstack returns the first result and changes nothing. This is folded into R-CHEF-6, which proves it across a restart with stable IDs and cursor recovery. The ID is kept and not tested on its own", status: stated }
  - { id: R-CAPI-6, when: "a landing stops after touching refs, the index or the worktree", then: "no other landing on those refs runs until jstack has reconciled it, and it is reported interrupted only if nothing changed", status: planned }
```

## Model ==tools==

| Level | Tool and input | Returns |
|---|---|---|
| 1 | Chipolata's `list_files`, `search_files`, `read_file` and `read_ranges` | as in Chipolata |
| 1 | `run_readonly {command}`, below | the command's output |
| 1 | `kitchen_status {}` | done: `{kitchen, name, binding, level, switch: {state, recorded, since}, cooks: {working, quiet, parked, stopped}, cook_limit, park_minutes, cook_model, epoch, seq}`. At jstack level 1, `switch.state` is `off`, `recorded` is `false`, and every count is 0. |
| 1 | `read_trail {card, after, limit, unfinished}`, where an empty `card` reads the whole kitchen, every card's trail and the kitchen's own in `<trail>/kitchen.tsv`, each row naming its card, `after` is empty or a cursor from `next`, and `unfinished` is `true` or `false` | done: `{tip, rows, next}`. Each row is `{request, operation, phase, card, decision, why, evidence, result, commit}`. With `unfinished`, only planned rows with no result row, oldest first. |
| 1 | `trail_append {request, operation, phase, card, decision, why, evidence, result}`, where `phase` is `planned` or `result`, and `result` is empty in a planned row | done: `{row: {operation, phase}, commit}`. The same row written again answers the same. Another row under the same key is refused, code `conflict`. |
| 1 | `lookup {operation}` | done: `{state, id, receipt, outcome, fenced}`, as jstack's [replay](../jstack/api-contract.md#replay) sets out |
| 1 | `read_events {epoch, after, limit}` | done: `{epoch, events, next}`, or `epoch-changed` with the new `epoch` |
| 1 | `ask_chef {question, reason, key, options: [{label, why}], preferred}`, with at least three options. The pane adds Something else. `reason` names the decision only the chef holds: `outcome`, `grant`, `scope`, `publish`, `switch`, or `stuck` for a station jstack cannot settle. `key` is the ID of the record that needs the decision: the scope request, the station's reconcile record, or the approval asked for. A question whose key names no such record is refused, so a fact the records hold is read, never asked. Its notification record holds the key, so a second question with the same key, before or after a restart, is answered with the first's record. `reason` and `key` arrive at level 2, when the host keeps routine work moving while a question waits. At level 1 the call is `ask_chef {question, options, preferred}`. | the chef's answer, given in the pane |
| 1 | `tell_chef {card, state, line, pictures, landed, unverified, waits}`, where `state` is `done` or `blocked`, and each of the last four is a list of lines | done. The pane renders the report once, in the order Pictures, Landed, Unverified, Waits on you, showing None. for an empty list. |
| With Chipwarden | `answer_direction {operation, direction, outcome, why}`, where `outcome` is `working`, `done` or `refused` | done |
| 2 | `read_board {lanes}`, where `lanes` lists `ready`, `doing` and, from level 3, `review` | done: `{tip, cards}`. Each card is `{id, version, title, words, lane, priority, created, depends_on: [{card, lane}], slices: [{id, title, words, state, allocation}], checks: [{id, slice}], owned_paths, admission, admissible, reasons}`. `words` is the card's or the slice's text as the plans hold it, and Chiperus writes a brief from it. |
| 2 | `get_record {record}` | done: the full jstack record an event or another record names, such as a report's receipts. It never reads the plans. A card's words come from `read_board`. |
| 2 | `open_cook {operation, card, version, slice, title, brief, check, holder}`, where `version` is the card's version from `read_board` | accepted: `{allocation, station, holder}`. Then `launch` events, the last `confirmed` or `failed`. |
| 2 | `park_cook {operation, slice}` | accepted, then one `park` event |
| 2 | `resume_cook {operation, slice, holder, reason}`, where `reason` is `resume`, `replace` or `merge-main` | accepted, as `open_cook`. Refused unless the old cook's process is confirmed stopped. |
| 2 | `line_check {}` | done: `{stations}`. Each is `{slice, card, holder, state, candidate, commits_ahead, uncommitted, last_commit_age, heartbeat_age, output_age, running, context, todos, spend}`, where `state` is `live`, `sealed`, `released`, `dirty` or `unresolved`, as in the [architecture](architecture.md#checking-the-line). |
| 2 | `card_edit {operation, card, version, action, value}`, below | done: `{commit}`, the `card:` commit |
| 3 | `run_gates {operation, candidate}` | accepted, then one `gates` event with the check receipt |
| 3 | `request_review {operation, candidate, card}` | accepted: `{allocation, station}`. Then `launch` events and, if the reviewer recorded a decision, one `verdict` event. |
| 3 | `get_review {candidate}` | done: the pinned diff, findings, receipts and verdict |
| 3 | `land {operation, candidate}` | done: `{landed, main_check}`, the landed commit and the check on main's operation ID. Refused when main has moved, the check on main is pending, a hold is on, or the kitchen is off. |
| 3 | `request_repair {operation, failure}`, where `failure` is a failure record's ID from an event | accepted. Then `launch` events and `repair` events. |
| 3 | `verify_card {operation, card}`, called on the `card` event that moves the card to Review | accepted, then one `check` event per command check, the last one `final`. Done at once, with no results, for a card with no command check. |
| 4 | `send_detective {operation, kind, menu}`, where `kind` is `feature` or `faults`. `menu` is the finished menu for a feature investigation, and empty for a fault review. | accepted. The request waits until jstack starts it. The final event is [Detective Chip's](../detective-chip/api-contract.md#events) `investigation` event. Refusals and the level each kind needs are set out there. |
| 4 | `compare_spec {operation, spec}` | done: each requirement with its finding and evidence, recorded with a `compare` event |
| 4 | `publish_cards {operation, menu, investigate, cards}`, where each card has a `key`. `investigate` marks the menu for a [feature investigation](../detective-chip/architecture.md#when-she-runs) once it is finished. | done: each key with its card ID and snapshot. Refused as a whole if any card fails. |
| 4 | `admit {operation, card}` | done. Refused if the snapshot no longer holds. |
| 5 | `prepare_release {operation, version, commit}` | accepted, then `check` events and one `release` event |

`open_cook` takes the brief as text. For a routine launch, Chiperus's host builds it from the card's and slice's pinned words, as [what wakes it](architecture.md#what-wakes-it) sets out. It takes `check` as an ID from the kitchen's check list, set out below. jstack writes the brief into the station. It builds the cook's check from that entry at the commit the grant names, and admits the cook's allocation. The card moves to Doing only when the cook confirms its start. Chiperus never writes a check or a file in a station. Each cook's model comes from `kitchen.config`.

`resume_cook` with `merge-main` opens a fresh cook in the station of a slice whose landing was refused because main moved. The cook merges main into the slice branch, resolves any conflicts and hands in again. jstack marks the old candidate superseded once the new one is sealed. A superseded candidate can never land.

On startup at level 3, Chiperus's host adds `recover_reviews: true` to `line_check`. The result also contains `review_relaunches`, a list of `{allocation, candidate, card}`. For each entry the host uses `request_review {operation, candidate, card, replaces}`, where `replaces` is that allocation and `operation` is new. This is [startup recovery](architecture.md#starting-and-restarting), not a model decision.

No tool edits code, writes inside a station, records a verdict, pushes, tags or releases.

## The check ==list==

Each kitchen lists its card checks in `jstack-card-checks.json`. It sits beside `jstack-checks.json`, which keeps the kitchen's gate policy unchanged. jstack reads both at the commit the grant names. Changing either file means a new check revision, which the chef approves in a new grant. Every card check has an ID, so a card, a cook and a verification all name the same one.

| Field | Holds |
|---|---|
| `id` | A short name, unique in the list |
| `run` | The command, as a list of arguments, for a command check |
| `proves` | The exact name of the test the command runs, when it proves a requirement with a named test |
| `rule` | Optional. The ID of the Craft rule the command detects, such as `C-CODE-1`, when it is a lint rule or test for that rule |
| `report` | Where the command writes a JUnit XML report. Required with `proves`. |
| `inputs` | Optional. The paths the check reads, which become the managed cook's declared check inputs |
| `look` | For a look check, why no command can check it. A look check has no `run`. |

A check with `proves` passes only when its command exits 0 and its JUnit report shows a test with exactly that name ran and passed. A command that exits 0 without running the test fails the check. jstack builds a managed cook's self-contained check from an entry's `run`. A look check passes only when the chef passes it on the Verify page, signed with the chef's key.

## Card ==edits==

Each edit is signed as the executive chef, never as the chef, and shows in the board's History. Undo arrives at level 4.

| `action` | `value` | Limit |
|---|---|---|
| `reword` | the new words | Ideas only |
| `split` | the new cards' titles and words | Ideas only. From level 4. |
| `merge` | the card to merge into | archives the merged card. From level 4. |
| `priority` | `P0` to `P3` or `none` | |
| `size` | a range, a confidence and a reason | |
| `scope` | paths to add to the card's owned paths | From level 2. Only while every allocation of the card is stopped, each path inside the grant and reserved by no other slice, as [scope](architecture.md#scope) sets out |
| `archive` | `archive` or `back` | |
| `move` | `doing`, `review` or `done` | From level 3. Ready only through `admit`. Done only when every command check has a passed `check` event at a commit holding all the card's slices, and every look check has the chef's signed pass, as jstack's [evidence keys](../jstack/architecture.md#evidence-keys) set out. |
| `undo` | the commit to undo | the executive chef's own edits. From level 4. |

## The confined ==shell==

`run_readonly {command}` runs one command under macOS Seatbelt, from the kitchen's main checkout. It has no network. It can read the project. It can write only to temporary scratch space, never to the project, the plans, a station or the chef's home folder. It keeps its own deadline and can be cancelled. Its output is capped at Chipolata's 24,000-byte tool payload. A refused command returns Chipolata's refusal shape.

## Preparing a ==release==

Chiperus picks the commit to release, normally main as it is now. It passes that commit to `prepare_release`. Everything after that is pinned to that commit, so main moving on during preparation changes nothing.

1. **What's in it.** The release holds every card with a landing in the commit's history since the last commit the chef published. Each of those cards must be Done. If any is still in Doing or Review, jstack reports the release red and names the card. Chiperus then picks an earlier commit or waits for the card.
2. **Checks.** jstack runs the kitchen's check, each item on the release checklist, and the release-only checks in `kitchen.config` within their budgets. It runs them all against a clean copy of that commit. It records each command and its result.
3. **Notes.** jstack drafts the notes from those cards and saves them in the plans.
4. **The ask.** When everything has passed, Chiperus asks the chef to publish, naming the version, the commit, the notes, the results and the exact command. It never tags, pushes or publishes.

```requirements
story: As the chef, I want a release handed to me ready to run, so that publishing is one decision and one command.
items:
  - { id: R-CREL-1, when: "any release check or checklist item fails", then: "the release is reported red with that item, and the chef is not asked to publish", status: planned }
  - { id: R-CREL-2, when: "Chiperus asks the chef to publish", then: "the ask names exactly the commit every release check passed on, even if main has moved since", status: planned }
  - { id: R-CREL-3, when: "the commit to release holds a landing from a card that isn't Done", then: "the release is reported red naming that card, and the chef is not asked to publish", status: planned }
```

## What it ==records==

| Record | Where |
|---|---|
| Each decision | Two rows under one operation ID, planned and then its result. A card's decisions go in that card's trail. A comparison before any card exists goes in the kitchen's trail. |
| Each card change | One `card:` commit, signed as the executive chef |
| Its session | Chipolata's version-1 session journal, with the epoch and sequence number of the last event it handled |
| Phone pushes | A notification record in its journal, with a delivery ID. After the freeze. |

Only two tools write a notification record, one record for each call. They are `ask_chef`, including an approval request, and `tell_chef` with `done` or `blocked`. The pane host sends each record with its delivery ID, then writes back that it sent it. The pane host is Nodeterm today and Play Pen later. After a restart, it sends the records that have no acknowledgement. If the host stopped between sending and writing back, the push repeats, and every repeat carries the same delivery ID. Phone delivery comes after the freeze of levels 1 to 3. Until it ships, both tools show only in the pane, and R-CAPI-4 is outside the freeze gate.

```requirements
story: As the chef, I want my phone to buzz when I'm needed and only then, so that a buzz always means something and never goes missing.
items:
  - { id: R-CAPI-4, when: "Chiperus asks the chef something or tells them work is done or blocked", then: "a push with that record's delivery ID reaches the chef, after a restart too, and no other action sends one", status: planned }
```

## Still to ==decide==

- The usage limit for the executive chef mode. A cook stops at US$5 of reported usage. Chiperus runs much longer, so its limit and what happens at it are open.
