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

This contract records what [Detective Chip](README.md) keeps stable for Chiperus, jstack and the model. Anything not listed here is [Chiperus's contract](../chiperus/api-contract.md) unchanged: the shapes a tool returns, the event fields and operation IDs.

## How she ==starts==

```text
chipolata --investigator
```

This is a private mode, launched the way [`--managed-cook`](../chipolata/api-contract.md) is. jstack admits an allocation for her, takes her station's lease, and starts her in that station with one JSON request on stdin and the same two inherited channels. Each hand-in is one line of JSON on descriptor 3, and jstack answers each with one line of JSON on descriptor 4. A process started any other way has no channel and no live allocation, so it can read but never hand in.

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

Every field is required, even when empty. On a restart only `allocation` changes; the rest comes from the [investigation record](architecture.md#one-investigation-at-a-time). A request with a missing field, an allocation that isn't live, a commit that isn't a recorded landing, an origin card that isn't Done, or a fault row that doesn't exist is refused with exit `3`, before any model connection, as a refused managed cook is.

```requirements
story: As the chef, I want an investigation to start only on finished, landed work, so that she never judges work in progress.
items:
  - { id: R-DCAPI-1, when: "jstack starts the investigator with a commit that isn't a recorded landing, an origin card that isn't Done, or an allocation that isn't live", then: "it exits 3 with the reason, before any model connection", status: planned }
  - { id: R-DCAPI-3, when: "an investigator process without jstack's channels or without a live allocation calls report", then: "the report is refused and nothing is filed", status: planned }
```

## Model ==tools==

| Level | Tool and input | Returns |
|---|---|---|
| 1 | Chipolata's `list_files`, `search_files`, `read_file` and `read_ranges`, at the pinned commit | as in Chipolata |
| 1 | `run_readonly {command}` | as in Chiperus, but run from her station at the pinned commit, never the main checkout |
| 1 | `kitchen_records {what}`, where `what` is `cards`, `trail`, `events`, `hand-ins`, `specs`, `approvals`, `craft` or `faults` | done: those records from the investigation record's snapshot, read-only |
| 1 | `report {operation, findings, causes, sample}` | done: the accepted report, with where each finding went once filing exists; refused whole with the reasons if any check fails |

Every field is required and unknown fields are refused. `report` is her only write. Each hand-in has its own operation ID. A repeat of an operation ID with the same contents returns that hand-in's first result, accepted or refused, even after she restarts; with different contents it is refused as a conflict. A refused hand-in files nothing, so she corrects it and hands in again with a new operation ID. Once one hand-in is accepted, any hand-in with another operation ID is refused.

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
| `check` | For a covered finding: `run`, the command as a list of arguments; `report`, where it writes a JUnit XML report; `test`, the exact name of the test that shows the fault; and `adds`, a unified diff that adds or changes that test, or empty when it already exists. jstack runs it as set out in [how her report is checked](architecture.md#how-her-report-is-checked). Empty for an uncovered finding. |
| `patch` | For a covered finding, the smallest correction as a unified diff, never touching a path `adds` touches or `run` names. Empty for an uncovered finding. |
| `evidence` | One or more items, each either a repository-relative `path` with a 1-based `line` at the pinned commit, or a `record`: an event, trail row or fault row ID from the snapshot. Each has an `observation` with the proof, including any local command and its output. |
| `covers` | The approved requirement ID, such as `R-STC-2`, or the Craft rule ID, such as `C-CODE-1`, that it breaks, or empty |
| `proposal` | When `covers` is empty: the proposed requirement's `story`, `when` and `then`. Empty otherwise. |
| `paths` | The repository files the correction changes |
| `upstream` | `jstack` when any of `paths` is a file `kitchen/jstack.lock` lists, otherwise empty |
| `cause` | For a fault review, the one cause its change addresses. Empty otherwise. |
| `rung` | For a fault review: `architecture`, `test`, `script` or `skill`. Empty otherwise. |

`causes` is used only by a fault review: one entry `{row, cause}` for each covered fault row whose cause is empty, with a cause from the [fixed list](architecture.md#reviewing-faults). `sample` is used only by a fault review: up to five landed hand-ins, by candidate, for the chef to look at closely. Both are empty for a feature investigation.

## ==Events==

| `kind` | `subject` | `outcome` |
|---|---|---|
| `investigation` | the investigation ID | `started`; `reported` with the number of Ideas, proposals, rows given a cause and rows linked; `clear`; or `refused` with the reason |
| `fault` | the fault row ID | `recorded` with its source; `classified` with its cause; `queued` with its change; `fixed`; `accepted`; `reopened` when its change was abandoned |
| `proposal` | the proposal ID | `adopted` with its requirement ID; `dismissed` |

Chiperus asks for her with `send_detective {operation, kind, menu}`. For a feature investigation, `menu` is the finished menu; for a fault review it is empty. It returns `accepted`, or `refused` with `no-room` when the kitchen's cook limit leaves no room. A `no-room` refusal creates no investigation and uses up nothing, and Chiperus asks again on a later wake with a new operation ID. The `investigation` event with `reported`, `clear` or `refused` is the operation's final event.
