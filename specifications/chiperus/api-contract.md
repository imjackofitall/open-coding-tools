---
title: API Contract
summary: How Chiperus is started, the tools its model may call and what each returns, the confined shell, and what it records.
swipe: Contract
type: contract
status: partial
availability: Executive chef startup, the confined shell and model tools are available. The host also calls jstack for gates, review, landing, corrections and verification.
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
- `--validate-config` reports the kitchen, its checkout, binding, plans and trail paths, and from `kitchen_status` its switch, cook limit, park time, cooks' model and cook counts. It names anything missing, then exits. It connects to no model and opens no pane.

```requirements
story: As the chef, I want my executive chef to start only in a kitchen I approved, so that it can never run against the wrong checkout.
items:
  - { id: R-CAPI-1, when: "the executive chef mode starts outside an approved kitchen checkout", then: "it exits 2 with the reason and next step, before any model connection", test: starting_outside_an_approved_kitchen_exits_2_with_the_reason_and_next_step_before_any_model }
  - { id: R-CAPI-2, when: "a second executive chef starts for a kitchen that already has one running", then: "the second is refused and the first is untouched", test: a_second_executive_chef_for_a_running_kitchen_is_refused_and_the_first_is_untouched }
```

## What a tool ==returns==

Every field is required, and unknown fields are refused, as in Chipolata. Each jstack write takes an operation ID chosen by Chiperus. jstack returns the shapes in its [CLI contract](../jstack/api-contract.md#the-cli); `id` is the broker-wide ID for the operation.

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

An accepted operation can produce one or more events in the kitchen's event log. Each event has:

| Field | Holds |
|---|---|
| `seq` | Its place in the log |
| `epoch` | The log's epoch ID, which changes whenever the log is reset |
| `time` | When it was written |
| `operation` | The broker-wide ID of the operation it belongs to |
| `kind` | What happened, below |
| `subject` | What it is about: the candidate, slice, card, allocation, kitchen or commit |
| `outcome` | How it ended, below |
| `record` | The ID of jstack's full record, such as a check receipt, a verdict or a failure record, read with `get_record` |
| `step` | Its place within its operation, so `operation` and `step` name it across log resets and across callers |
| `closes` | Another operation this event also finishes, or empty |
| `final` | `true` on the operation's last event |

| `kind` | `subject` | `outcome` |
|---|---|---|
| `gates` | the candidate | `passed`, `failed`, `timed-out`, `stopped` or `interrupted`, as jstack's [runs](../jstack/api-contract.md#runs) set out |
| `verdict` | the candidate | `passed`, `issues` or `inconclusive` |
| `launch` | the allocation | `started`, `confirmed`, `failed`, `stopped` |
| `park` | the slice | `parked`, `dirty`, `unresolved`, `released` or `sealed` |
| `scope` | the slice | `requested`, from a cook's `suggest {text, paths}`; the record holds the paths and reason |
| `check` | the card | A verification result: `passed`, `failed`, `timed-out`, `stopped` or `interrupted`. Its record holds the check results and commit. |
| `kitchen` | the kitchen | `on`, `off`, `revoked` |
| `replace` | the slice | `refused`, when the old cook's process isn't confirmed stopped |
| `card` | the card | `created`, `changed` or `admitted` |
| `menu` | the menu | `created` or `changed` |
| `hand-in` | the candidate, or the slice when refused | `sealed`, `refused` |
| `landing` | the candidate | `landed`. A refusal such as `kitchen-off`, `main-moved`, `main-check-pending` or `hold` is a reply to the request. |
| `main-check` | the landed commit | `pending`, then `green` or `hold`, final, as jstack's [check on main](../jstack/api-contract.md#the-check-on-main) sets out |

For recovery of interrupted requests and runs, see [jstack's replay rules](../jstack/api-contract.md#replay).

```requirements
story: As the chef, I want the model's requests checked before anything runs, so that a malformed call can never do half a job.
items:
  - { id: R-CAPI-3, when: "a tool call has a missing or unknown field", then: "the call is refused and nothing runs", test: a_tool_call_with_a_missing_or_unknown_field_is_refused_and_nothing_runs }
```

## Model ==tools==

| Level | Tool and input | Returns |
|---|---|---|
| 1 | Chipolata's `list_files`, `search_files`, `read_file` and `read_ranges` | as in Chipolata |
| 1 | `run_readonly {command}`, below | the command's output |
| 1 | `kitchen_status {}` | done: `{kitchen, name, binding, level, switch: {state, recorded, since}, cooks: {working, quiet, parked, stopped}, cook_limit, park_minutes, cook_model, epoch, seq}` |
| 1 | `read_trail {card, after, limit, unfinished}`, where an empty `card` reads the whole kitchen, every card's trail and the kitchen's own in `<trail>/kitchen.tsv`, each row naming its card, `after` is empty or a cursor from `next`, and `unfinished` is `true` or `false` | done: `{tip, rows, next}`. Each row is `{request, operation, phase, card, decision, why, evidence, result, commit}`. With `unfinished`, only planned rows with no result, oldest first. |
| 1 | `trail_append {request, operation, phase, card, decision, why, evidence, result}`, where `phase` is `planned` or `result`, and `result` is empty in a planned row | done: `{row: {operation, phase}, commit}`. The same row written again answers the same. If the host has already recorded the result for this operation and card, Chiperus returns `{status: "already-recorded", row}` with the saved row and writes nothing. Other conflicts are refused. |
| 1 | `lookup {operation}` | done: `{state, id, receipt, outcome, fenced}`, as jstack's [replay](../jstack/api-contract.md#replay) sets out |
| 1 | `read_events {epoch, after, limit}` | done: `{epoch, events, next}`, or `epoch-changed` with the new `epoch` |
| 1 | `ask_chef {question, reason, key, options: [{label, why}], preferred}`, with three to six options. The pane adds Something else. `reason` is `outcome`, `grant`, `scope`, `publish`, `switch` or `stuck`. `key` must name the jstack record that needs a decision. | Shows a question card and waits for the chef's answer. A second question with the same key returns the first notification record. |
| 1 | `tell_chef {card, state, line, pictures, landed, unverified, waits}`, where `state` is `done` or `blocked`, and each of the last four is a list of lines | done. The pane renders the report once, in the order Pictures, Landed, Unverified, Waits on you, showing None. for an empty list. |
| 2 | `read_board {lanes}`, where `lanes` lists `ready`, `doing` and `review` | done: `{tip, cards}`. Each card is `{id, version, title, words, lane, priority, created, depends_on: [{card, lane}], slices: [{id, title, words, state, allocation}], checks: [{id, slice}], owned_paths, admission, admissible, reasons}`. `words` is the card's or the slice's text as the plans hold it. |
| 2 | `get_record {record}` | done: the full jstack record an event or another record names, such as a report's receipts. It never reads the plans. A card's words come from `read_board`. |
| 2 | `open_cook {operation, card, version, slice, title, brief, check, holder}`, where `version` is the card's version from `read_board` | accepted: `{allocation, station, holder}`. Then `launch` events, the last `confirmed` or `failed`. |
| 2 | `park_cook {operation, slice}` | accepted, then one `park` event |
| 2 | `resume_cook {operation, slice, holder, reason}`, where `reason` is `resume`, `replace` or `merge-main` | accepted, as `open_cook`. Refused unless the old cook's process is confirmed stopped. |
| 2 | `line_check {}` | done: `{stations}`, with each station's identity, state, commit and activity ages, context, spend and reconcile result, as in [checking the line](architecture.md#checking-the-line) |
| 2 | `card_edit {operation, card, version, action, value}`, with `reword`, `priority`, `size`, `scope` or `archive`, below | done: `{commit}`, the `card:` commit |
| 2 | `publish_cards {operation, area, menu, cards}`, where `area` is the card area every new card in the call goes in, `menu` is the menu's ID, and each card is `{key, title, words, requirements, slices: [{id, title, words}], depends_on, owned_paths, checks: [{id, requirement, slice}]}`, as [writing the cards](spec-to-cards.md#write-the-cards) sets out | done: `{commit, cards: [{key, id, version}]}`, every card in Ideas, or refused with every reason and nothing written |
| 2 | `admit_card {operation, card, version}`, at the version `publish_cards` answered | done: `{commit}`, the card moved from Ideas to Ready, or refused naming each part of its snapshot that changed, as [admit to Ready](spec-to-cards.md#admit-to-ready) sets out. At a version the card has moved on from, refused `conflict`, naming what changed. |

No model tool edits code, writes inside a station, records a verdict, pushes, tags or releases.

`open_cook` takes the brief as text. For a routine launch, Chiperus's host builds it from the card's and slice's pinned words, as [what wakes it](architecture.md#what-wakes-it) sets out. It takes `check` as an ID from the kitchen's check list, set out below. jstack writes the brief into the station. It builds the cook's check from that entry at the commit the grant names, and admits the cook's allocation. The card moves to Doing only when the cook confirms its start. Chiperus never writes a check or a file in a station. Each cook's model comes from `kitchen.config`.

`resume_cook` with `merge-main` opens a fresh cook in the station of a slice whose landing was refused because main moved. The cook merges main into the slice branch, resolves any conflicts and hands in again. jstack marks the old candidate superseded once the new one is sealed. A superseded candidate can never land.

## Host ==routes==

The host uses these [jstack routes](../jstack/api-contract.md#level-3-gates-review-and-landing) without a model turn.

| Route and input | Returns |
|---|---|
| `run_gates {operation, candidate}` | accepted, then a `gates` event with the check receipt |
| `request_review {operation, candidate, card}` | accepted: `{allocation, station}`. jstack emits `launch` events and, if the reviewer recorded a decision, a `verdict` event. |
| `land {operation, candidate}` | done: `{landed, main_check, edited}`. Refused when main has moved, the check on main is pending, a hold is on or the kitchen is off. |
| `request_repair {operation, failure}`, where `failure` is a failure record's ID | accepted, then `launch` events |
| `verify_card {operation, card}`, called when a `card` event moves a card to Review | done with the verification result; jstack emits a `check` event per result, the last one final |
| `card_edit {operation, card, version, action: "move", value: "done"}` | done with the plans commit, or refused without a landing for each slice and current verification evidence |

On startup the host adds `recover_reviews: true` to `line_check`. The result also contains `review_relaunches`, a list of `{allocation, candidate, card}`. For each entry the host uses `request_review {operation, candidate, card, replaces}`, where `replaces` is that allocation and `operation` is new. See [startup recovery](architecture.md#starting-and-restarting).

## The check ==list==

Each kitchen lists its card checks in `jstack-card-checks.json`. It sits beside `jstack-checks.json`, which keeps the kitchen's gate policy unchanged. jstack reads both at the commit the grant names. Changing either file means a new check revision, which the chef approves in a new grant. Every card check has an ID, so a card, a cook and a verification all name the same one.

| Field | Holds |
|---|---|
| `id` | A short name, unique in the list |
| `run` | The command, as a list of arguments, for a command check |
| `proves` | The exact name of the test the command runs, when it proves a requirement with a named test |
| `rule` | Optional. The ID of the Craft rule the command detects, such as keeping decisions in plain functions (`C-CODE-1`), when it is a lint rule or test for that rule |
| `report` | Where the command writes a JUnit XML report. Required with `proves`. |
| `inputs` | Optional. The paths the check reads, which become the managed cook's declared check inputs |
| `look` | For a look check, why no command can check it. A look check has no `run`. |

A check with `proves` passes only when its command exits 0 and its JUnit report shows a test with exactly that name ran and passed. A command that exits 0 without running the test fails the check. jstack builds a managed cook's self-contained check from an entry's `run`. A look check requires the chef's signed pass; Chiperus does not yet finish cards with look checks.

## Card ==edits==

Each edit is signed as the executive chef, never as the chef, and shows in the board's History.

| `action` | `value` | Limit |
|---|---|---|
| `reword` | the new words | Ideas only |
| `priority` | `P0` to `P3` or `none` | |
| `size` | a range, a confidence and a reason | |
| `scope` | paths to add to the card's owned paths | Only while every allocation of the card is stopped, each path inside the grant and reserved by no other slice, as [scope](architecture.md#scope) sets out |
| `archive` | `archive` or `back` | |
| `move` | `review` or `done` | Broker route, not a model tool. Chiperus's host uses `done` after verification. |

## The confined ==shell==

`run_readonly {command}` runs one command under macOS Seatbelt, from the kitchen's main checkout. It has no network. It can read the project. It can write only to temporary scratch space, never to the project, the plans, a station or the chef's home folder. It keeps its own deadline and can be cancelled. Its output is capped at Chipolata's 24,000-byte tool payload. A refused command returns Chipolata's refusal shape.

## Preparing a ==release==

Chiperus does not prepare releases. See [jstack's release contract](../jstack/later-levels.md#level-6-releases).

## What it ==records==

| Record | Where |
|---|---|
| Each decision | Two rows under one operation ID, planned and then its result. A card's decisions go in that card's trail; kitchen decisions go in the kitchen's trail. |
| Each card change | One `card:` commit, signed as the executive chef |
| Its session | Chipolata's version-1 session journal, with held landings and the epoch and sequence number of the last event it handled |
| Questions, reports and notices | A notification record in the session journal. The host saves a keyed notice before showing it as a `Chef` message. After drawing the notice, the pane records its key as shown. A restart shows notices still waiting and does not repeat acknowledged notices. A scope notice has journal kind `question`; a blocked notice has kind `blocked`. A question card from `ask_chef` uses the pane's `Question` message kind. |
