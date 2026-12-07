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

This contract records what [Chiperus](README.md) keeps stable for the chef, [Dog Pen](../dog-pen/README.md), [jstack](../jstack/README.md) and the model. Anything not listed here, such as the pane, keys and refusal cards, follows [Chipolata's contract](../chipolata/api-contract.md) unchanged.

## Command ==line==

```text
chipolata --executive-chef
chipolata --executive-chef --validate-config
```

- Run it from the root of the kitchen's main checkout. There is no `--allow-write`, `--check` or `--task`. The kitchen supplies everything else:
  - the [checkout grant](authority.md) and the outcome approvals
  - the plans and trail paths, the cook model, the cook limit and the park time, in `kitchen.config`
  - the card check list, in `jstack-card-checks.json`
- It refuses to start without an approved checkout grant for this checkout, without a cook limit or park time in `kitchen.config`, or while another Chiperus runs for the same kitchen. A refused launch returns `2`, with the reason and the next step, and connects to no model.
- `--validate-config` reports the kitchen, its grant, its paths, whether it is on or off, its cook limit, its park time and its cooks' model. It names anything missing, then exits. It connects to no model and opens no pane.
- Until Dog Pen exists, the chef starts it in a Nodeterm pane. Dog Pen will start the same command.

```requirements
story: As the chef, I want my executive chef to start only in a kitchen I approved, so that it can never run against the wrong checkout.
items:
  - { id: R-CAPI-1, when: "the executive chef mode starts outside an approved kitchen checkout", then: "it exits 2 with the reason and next step, before any model connection", status: planned }
  - { id: R-CAPI-2, when: "a second executive chef starts for a kitchen that already has one running", then: "the second is refused and the first is untouched", status: planned }
```

## What a tool ==returns==

Every field is required, and unknown fields are refused, as in Chipolata. Every tool that changes something takes an `operation` ID that Chiperus chooses. Each tool returns one of four shapes, as [jstack's CLI](../jstack/api-contract.md#the-cli) sets them out.

| Shape | Means |
|---|---|
| `{operation, status: "done", result}` | It finished. Each tool's `result` is shown below. |
| `{operation, status: "accepted"}` | jstack has started it. Its outcome arrives later as events with the same `operation`. |
| `{operation, status: "open"}` | jstack has the operation and is still carrying it out or recovering it. Nothing is decided yet. Ask again, or wait for its events. |
| `{operation, status: "refused", code, reason, next}` | Nothing changed. |

A repeat of an operation ID that already ran returns its first result and changes nothing. If jstack is still carrying the operation out, the repeat returns `open`. jstack's [replay](../jstack/api-contract.md#replay) sets this out. This applies to jstack operations. Each trail row is keyed by the operation ID together with `planned` or `result`. So a planned row and its result row are two different writes.

## ==Events==

An accepted operation produces one or more events in the kitchen's event log. Each event has:

| Field | Holds |
|---|---|
| `seq` | Its place in the log |
| `epoch` | The log's epoch ID, which changes whenever the log is reset |
| `time` | When it was written |
| `operation` | The operation it belongs to |
| `kind` | What happened, below |
| `subject` | What it is about: the candidate, slice, card, check ID or commit |
| `outcome` | How it ended, below |
| `record` | The ID of jstack's full record, such as a check receipt, a verdict, a repair failure or a diagnosis, read with `get_record` |
| `step` | Its place within its operation, so `operation` and `step` name it across log resets |
| `closes` | Another operation this event also finishes, such as the `direct` an answer closes, or empty |
| `final` | `true` on the operation's last event |

| `kind` | `subject` | `outcome` |
|---|---|---|
| `gates` | the candidate | `started`. Then a run's outcome, `passed`, `failed`, `timed-out`, `stopped` or `interrupted`, as jstack's [runs](../jstack/api-contract.md#runs) set out. Or `refused`. |
| `verdict` | the candidate | `started`, `passed`, `issues`, `inconclusive`, `withdrawn`, `refused` |
| `launch` | the allocation | `started`, `confirmed`, `failed`, `stopped` |
| `park` | the slice | `parked`, `dirty`, `unresolved` |
| `repair` | the slice or card | `started`, `diagnosed`, `failed`, `refused` |
| `check` | the card and check ID, at a commit | A run's outcome, `passed`, `failed`, `timed-out`, `stopped` or `interrupted`. A look check's event is `passed` or `failed`, from the chef's signed pass. |
| `lease` | the station | `taken`, `released`, `reclaimed`, `expired` |
| `kitchen` | the kitchen | `on`, `off` |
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
| `landing` | the candidate and commit | `started`, `landed`, `refused` with the reason, such as `kitchen-off` or `main-moved` |

Any kind can also end `interrupted`. jstack reports `interrupted` only after it has proved the operation changed nothing. Until it can prove that, the operation has no final event and stays open. Until jstack has reconciled the operation, it refuses any other landing on the same refs.

```requirements
story: As the chef, I want the model's requests checked before anything runs, so that a malformed or repeated call can never do half a job or a job twice.
items:
  - { id: R-CAPI-3, when: "a tool call has a missing or unknown field", then: "the call is refused and nothing runs", status: planned }
  - { id: R-CAPI-5, when: "a tool call repeats an operation ID that already ran", then: "jstack returns the first result and changes nothing", status: planned }
  - { id: R-CAPI-6, when: "a landing stops after touching refs, the index or the worktree", then: "no other landing on those refs runs until jstack has reconciled it, and it is reported interrupted only if nothing changed", status: planned }
```

## Model ==tools==

| Level | Tool and input | Returns |
|---|---|---|
| 1 | Chipolata's `list_files`, `search_files`, `read_file` and `read_ranges` | as in Chipolata |
| 1 | `run_readonly {command}`, below | the command's output |
| 1 | `trail_append {operation, trail, phase, decision, why, evidence, result}`, where `result` is `planned` before acting | done |
| 1 | `ask_chef {question, options: [{label, why}], preferred}`, with at least three options. The pane adds Something else. | the chef's answer |
| 1 | `tell_chef {card, state, line}`, where `state` is `done` or `blocked` | done |
| With Chipwarden | `answer_direction {operation, direction, outcome, why}`, where `outcome` is `working`, `done` or `refused` | done |
| 2 | `open_cook {operation, card, slice, title, brief, check, holder}` | done: the station and holder |
| 2 | `get_record {record}` | done: the full record an event or another record names, such as a report's receipts |
| 2 | `park_cook {operation, slice}` | accepted, then one `park` event |
| 2 | `resume_cook {operation, slice, holder, reason}`, where `reason` is `resume`, `replace` or `merge-main` | done: the new holder. Refused unless the old cook's process is confirmed stopped. |
| 2 | `line_check {}` | done: one row per station, as in the [architecture](architecture.md#checking-the-line) |
| 2 | `card_edit {operation, card, action, value}`, below | done: the `card:` commit |
| 3 | `run_gates {operation, candidate}` | accepted, then one `gates` event with the check receipt |
| 3 | `request_review {operation, candidate, card}` | accepted, then one `verdict` event |
| 3 | `get_review {candidate}` | done: the pinned diff, findings, receipts and verdict |
| 3 | `land {operation, candidate}` | done: the landed commit. Refused when main has moved, a hold is on, or the kitchen is off. |
| 3 | `request_repair {operation, failure, kind, approach}`, where `kind` is `correction`, `diagnosis` or `trial`, and `approach` is empty except for a trial | accepted, then `repair` events |
| 3 | `verify_card {operation, card}` | accepted, then one `check` event per command check, the last one `final`. Done at once for a card with no command check. |
| 3 | `send_detective {operation, kind, menu}`, where `kind` is `feature` or `faults`. `menu` is the finished menu for a feature investigation, and empty for a fault review. | accepted. The request waits until jstack starts it. The final event is [Detective Chip's](../detective-chip/api-contract.md#events) `investigation` event. Refusals and the level each kind needs are set out there. |
| 4 | `compare_spec {operation, spec}` | done: each requirement with its finding and evidence, recorded with a `compare` event |
| 4 | `publish_cards {operation, menu, investigate, cards}`, where each card has a `key`. `investigate` marks the menu for a [feature investigation](../detective-chip/architecture.md#when-she-runs) once it is finished. | done: each key with its card ID and snapshot. Refused as a whole if any card fails. |
| 4 | `admit {operation, card}` | done. Refused if the snapshot no longer holds. |
| 5 | `prepare_release {operation, version, commit}` | accepted, then `check` events and one `release` event |

`open_cook` takes the brief as text. It takes `check` as an ID from the kitchen's check list, set out below. jstack writes the brief into the station. It builds the cook's check from that entry at the commit the grant names, and admits the cook's allocation. Chiperus never writes a check or a file in a station. The model of each cook comes from `kitchen.config`.

`resume_cook` with `merge-main` opens a fresh cook in the station of a slice whose landing was refused because main moved. The cook merges main into the slice branch, resolves any conflicts and hands in again. jstack marks the old candidate superseded once the new one is sealed. A superseded candidate can never land.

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

Each edit is signed as the executive chef, never as the chef, and shows in the board's History with Undo.

| `action` | `value` | Limit |
|---|---|---|
| `reword` | the new words | Ideas only |
| `split` | the new cards' titles and words | Ideas only |
| `merge` | the card to merge into | archives the merged card |
| `priority` | `P0` to `P3` or `none` | |
| `size` | a range, a confidence and a reason | |
| `archive` | `archive` or `back` | |
| `move` | `doing`, `review` or `done` | From level 3. Ready only through `admit`. Done only when every command check has a passed `check` event at a commit holding all the card's slices, and every look check has the chef's signed pass, as jstack's [evidence keys](../jstack/architecture.md#evidence-keys) set out. |
| `undo` | the commit to undo | the executive chef's own edits |

## The confined ==shell==

`run_readonly {command}` runs one command under macOS Seatbelt, from the kitchen's main checkout. It has no network. It can read the project. It can write only to temporary scratch space, never to the project, the plans, a station or the chef's home folder. It keeps its own deadline and can be cancelled. Its output is capped at Chipolata's 24,000-byte tool payload. A refused command returns Chipolata's refusal shape.

## Preparing a ==release==

Chiperus picks the commit to release, normally main as it is now. It passes that commit to `prepare_release`. Everything after that is pinned to that commit. So main moving on during preparation changes nothing.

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
| Its session | Chipolata's version-1 session journal, with the `seq` of the last event it handled |
| Phone pushes | A notification record in its journal, with a delivery ID |

Only two tools write a notification record, one record for each call. They are `ask_chef`, including an approval request, and `tell_chef` with `done` or `blocked`. The pane host sends each record with its delivery ID and writes back that it was sent. The pane host is Nodeterm today and Dog Pen later. After a restart, it sends the records that have no acknowledgement. A push can repeat only when the host stopped between sending and writing back. The repeat carries the same delivery ID.

```requirements
story: As the chef, I want my phone to buzz when I'm needed and only then, so that a buzz always means something and never goes missing.
items:
  - { id: R-CAPI-4, when: "Chiperus asks the chef something or tells them work is done or blocked", then: "a push with that record's delivery ID reaches the chef, after a restart too, and no other action sends one", status: planned }
```

## Still to ==decide==

- The usage limit for the executive chef mode. A cook stops at US$5 of reported usage. Chiperus runs much longer, so its limit and what happens at it are open.
