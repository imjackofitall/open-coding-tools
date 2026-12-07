---
title: API Contract
summary: How jstack starts Detective Chip, the tools her model may call, her report, and the events she leaves.
swipe: Contract
type: contract
status: specified
availability: Specified, not built. Today's report command, jstack/executive-chef/detective-chip.ts, files Ideas on a local private board; this contract replaces it.
order: 58
related:
  - README.md
  - architecture.md
  - display.md
  - ../chiperus/api-contract.md
  - ../chipolata/api-contract.md
  - ../jstack/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

This contract records what [Detective Chip](README.md) keeps stable for Chiperus, jstack and the model. Anything not listed here, such as the shapes a tool returns, the event fields and the operation IDs, follows [Chiperus's contract](../chiperus/api-contract.md) unchanged.

## How she ==starts==

```text
chipolata --investigator
```

This is a private mode, launched the way [`--managed-cook`](../chipolata/api-contract.md) is. jstack admits an allocation for her, takes her station's lease, and starts her in that station with one JSON request on stdin and the same two inherited channels as a managed cook. Each hand-in is one line of JSON on descriptor 3, and jstack answers each with one line of JSON on descriptor 4. A process started any other way has no channel and no live allocation, so it can read but never hand in.

| Field | Holds |
|---|---|
| `kitchen` | The kitchen's ID |
| `investigation` | Her investigation ID, which is also the menu ID her Ideas are filed under. It is kept across restarts and retries. |
| `allocation` | The allocation jstack admitted for her |
| `kind` | `feature` or `faults` |
| `revision` | The full landed commit on main she works at |
| `origins` | For a feature investigation, the Done card IDs it covers. Empty for a fault review. |
| `faults` | For a fault review, the IDs of the fault rows it covers, fixed at launch. Empty for a feature investigation. |
| `operation` | The operation ID of Chiperus's request |

Every field is required, even when empty. On a restart, only `allocation` changes. Every other field comes from the [investigation record](architecture.md#one-investigation-at-a-time). The investigator exits `3` before any model connection, as a refused managed cook does. It does so when a request has a missing field, an allocation that isn't live, a commit that isn't a recorded landing, an origin card that isn't Done, or a fault row that doesn't exist.

```requirements
story: As the chef, I want an investigation to start only on finished, landed work, so that she never judges work in progress.
items:
  - { id: R-DCAPI-1, when: "jstack starts the investigator with a commit that isn't a recorded landing, an origin card that isn't Done, or an allocation that isn't live, and then with a valid request", then: "the first exits 3 with the reason before any model connection, and the second connects and reads the pinned snapshot", status: planned }
  - { id: R-DCAPI-3, when: "an investigator process without jstack's channels or without a live allocation calls report, and then the one jstack launched does", then: "the first report is refused and nothing is filed, and the second is checked and accepted", status: planned }
```

## Model ==tools==

| Level | Tool and input | Returns |
|---|---|---|
| 1 | Chipolata's `list_files`, `search_files`, `read_file` and `read_ranges`, at the pinned commit | as in Chipolata |
| 1 | `run_readonly {command}` | as in Chiperus, but run from her station at the pinned commit, never the main checkout |
| 1 | `kitchen_records {what}`, where `what` is `cards`, `trail`, `events`, `hand-ins`, `records`, `specs`, `approvals`, `craft` or `faults`. `records` gives any record an event in the snapshot names, such as a hand-in's refusal. | done: those records from the investigation record's snapshot, read-only |
| 1 | `report {operation, findings, causes}` | done: the accepted report, with where each finding went once filing exists. Refused whole with the reasons if any check fails. |

Every field is required, and unknown fields are refused. `report` is her only write. Each hand-in has its own operation ID. A repeat of an operation ID with the same contents returns that hand-in's first result, accepted or refused, even after she restarts. A repeat with different contents is refused as a conflict. A refused hand-in files nothing, so she corrects it and hands in again with a new operation ID. Once one hand-in is accepted, any hand-in with another operation ID is refused.

```requirements
story: As the chef, I want one report per investigation, so that retrying never doubles the findings.
items:
  - { id: R-DCAPI-2, when: "report is called again with the same operation ID and contents, including after the investigation restarted", then: "jstack returns the first result and files nothing more", status: planned }
  - { id: R-DCAPI-4, when: "report is called with an operation ID already used for different contents, or with a new operation ID after a hand-in was accepted", then: "jstack refuses it and files nothing", status: planned }
```

## The ==report==

`findings` is a list, empty when she found nothing. Each finding has:

| Field | Holds |
|---|---|
| `key` | A stable name for the finding, unique in the investigation and kept across hand-ins |
| `category` | One of the eight categories on the overview |
| `title` | The finding in plain words |
| `origins` | For a feature investigation, the origin cards it came from, drawn from the request. For a fault review, the fault rows. |
| `impact` | Who or what it hurts, and how much |
| `correction` | The smallest change that fixes it |
| `check` | For a covered finding, the ID of the kitchen's check list entry that proves what it cites. That is the entry whose `proves` is the requirement's named test, or whose `rule` is the Craft rule. jstack's protected runner runs it, as set out in [how her report is checked](architecture.md#how-her-report-is-checked). Empty for an uncovered finding. |
| `adds` | Optional supporting evidence. It is a unified diff that adds a test of her own, touching only paths the kitchen's `[tests] paths` match. It never covers a finding. |
| `patch` | For a covered finding, the smallest correction as a unified diff, never touching a path the kitchen's `[tests] paths` match. Empty for an uncovered finding. |
| `evidence` | One or more items. Each is either a repository-relative `path` with a 1-based `line` at the pinned commit, or a `record`, which is an event, trail row or fault row ID from the snapshot. Each item has an `observation` with the proof, including any local command and its output. |
| `covers` | The approved requirement ID, such as `R-STC-2`, or the Craft rule ID, such as `C-CODE-1`, that it breaks, or empty |
| `proposal` | When `covers` is empty, the proposed requirement's `story`, `when` and `then`. Empty otherwise. |
| `paths` | The repository files the correction changes |
| `upstream` | `jstack` when any of `paths` is a file `kitchen/jstack.lock` lists, otherwise empty |
| `cause` | For a fault review, the one cause its group shares. Empty otherwise. |
| `rung` | For a fault review, one of `architecture` for architecture or data structures, `test` for a lint rule or a test, `script` for a hook or a script, and `skill` for a line in a skill. Empty otherwise. |
| `higher` | For a fault review, why each rung above `rung` doesn't fit. Empty otherwise. |

Only a fault review uses `causes`. It holds one entry `{row, cause, group}` for each covered fault row she can place. The `group` is a new finding's key or a queued group's change. The cause comes from the [fixed list](architecture.md#reviewing-faults). A row she leaves out keeps an empty cause. `causes` is empty for a feature investigation.

For a fault review, jstack adds a sample to the report record for the chef to look at closely. The sample is the five most recent landings since the last fault review that had no fault row. She doesn't choose it. It doesn't stop an empty report counting as clear.

## ==Events==

| `kind` | `subject` | `outcome` |
|---|---|---|
| `investigation` | the investigation ID | `waiting`; `started`; `reported` with the number of Ideas, proposals, rows given a cause and rows linked; `clear`; or `refused` with the reason |
| `fault` | the fault row ID | `recorded` with its source; `classified` with its cause; `queued` with its change; `fixed`; `accepted`; `reopened` when its change was abandoned |
| `proposal` | the proposal ID | `adopted` with its requirement ID; `dismissed` |

Chiperus asks for her with `send_detective {operation, kind, menu}`. For a feature investigation, `menu` is the finished menu. For a fault review, it is empty. It returns `accepted` however full the kitchen is, and the request waits, as in [one investigation at a time](architecture.md#one-investigation-at-a-time). Chiperus never asks for it again. It is refused only for a reason that asking again can't fix:

| Code | Means |
|---|---|
| `not-landed` | The menu has no landing record |
| `investigated` | This menu was already investigated at this landing. The chef may ask again by hand after a refused one. |
| `faults-later` | A fault review asked for before jstack's level 4, which brings fault rows |

A refusal creates no investigation. The `investigation` event with `reported`, `clear` or `refused` is the operation's final event. A refused hand-in is only an answer to her on her channel, and she corrects it. `investigation refused` means the investigation itself ended, after a third stop.
