---
title: API Contract
summary: How Chipwarden is started, the tools its model may call and what each returns, its settings, and what it records.
swipe: Contract
type: contract
status: specified
availability: Specified, not built. Its reads and writes need jstack routes that don't exist yet; the jstack spec lists them.
order: 33
related:
  - README.md
  - architecture.md
  - display.md
  - ../chiperus/api-contract.md
  - ../jstack/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

This contract records what [Chipwarden](README.md) keeps stable for the chef, Play Pen, jstack and the model. Anything not listed here is [Chiperus's contract](../chiperus/api-contract.md) unchanged: the shapes a tool returns, the event fields, operation IDs, the trail's planned and result rows, and how phone pushes are recorded and sent.

## Command ==line==

```text
chipolata --outer-loop-supervisor
chipolata --outer-loop-supervisor --validate-config
```

- It runs from any directory. It reads its settings from `~/Library/Application Support/jstack/chipwarden/settings.toml`, and its kitchens from the chef's managed-project bindings.
- It refuses to start without a machine cook limit, without its actor grant, or while another Chipwarden holds the lock on its folder. A refused launch returns `2`, with the reason and the next step, and connects to no model.
- `--validate-config` reports the machine cook limit, the chef's kitchen order, its actor grant, and each kitchen with its checkout, whether it is on, its cook limit and any missing settings, then exits. It connects to no model and opens no pane.

```requirements
story: As the chef, I want one Chipwarden that starts only when it knows the machine's limit and can prove who it is, so that two never fight over the same cooks.
items:
  - { id: R-CWAPI-1, when: "a second Chipwarden starts, or one starts without a machine cook limit or actor grant", then: "it exits 2 with the reason and next step, before any model connection", status: planned }
```

## Model ==tools==

| Level | Tool and input | Returns |
|---|---|---|
| 1 | `kitchens {}` | done: each kitchen's ID, name, checkout, on or off, cook limit, working, quiet and parked cooks, and when its records were last read in full |
| 1 | `kitchen_records {kitchen, what}`, where `what` is `menus`, `cards`, `stations`, `line` or `trail` | done: those records. Any part that couldn't be read is named, with the reason. |
| 1 | `read_file {kitchen, path, first, last}` and `search_files {kitchen, path, query}` | as in Chipolata, inside that kitchen's checkout |
| 1 | `trail_append`, `ask_chef` and `tell_chef` | as in Chiperus. The trail is Chipwarden's own. |
| 1 | `operation {operation}` | done: jstack's record of an operation Chipwarden asked for, or that it never arrived |
| 2 | `kitchen_events {kitchen, after}` | done: that kitchen's events after a sequence number |
| 2 | `drift_check {kitchen}` | done: each [drift sign](README.md#drifting-off-plan) present, with its evidence, and the event sequence number it was worked out at |
| 3 | `direct {operation, kitchen, sign, evidence, words}` | accepted, with the direction ID. The final event is the first `done`, `refused` or `withdrawn` for it. |
| 3 | `withdraw {operation, direction}` | done. Refused if the direction is already closed. |
| 4 | `set_cook_limits {operation, limits}`, one number for each kitchen that is on | done. Refused if the total is over the machine's limit, or if a kitchen is off or unbound. |

Every field is required and unknown fields are refused. Every tool that writes to a kitchen takes an `operation` ID, and a repeat returns the first result. No tool moves a card, opens a cook, lands work, edits code, runs a command or switches a kitchen.

```requirements
story: As the chef, I want Chipwarden's requests checked before anything runs, so that a malformed call can never steer a kitchen.
items:
  - { id: R-CWAPI-2, when: "a tool call has a missing or unknown field, or names a kitchen that isn't bound", then: "the call is refused and nothing runs", status: planned }
```

## ==Directions== and answers

A `direction` event carries the direction ID, the sign and its evidence, its words, its outcome, and the operation ID of the write that made it. A final event also carries `closes`, the ID of the `direct` operation it ends. The write is Chipwarden's `direct` or `withdraw`, Chiperus's `answer_direction`, or jstack's own revocation or switch-off. A retry of any write returns that write's first result. The outcome is `given`, `working`, `done`, `refused` or `withdrawn`. jstack serialises writes to one direction. The first `done`, `refused` or `withdrawn` is final, and it closes Chipwarden's `direct` operation. jstack refuses any later write to that direction. The one exception is a retry of the write that closed it, which returns its first result.

```requirements
story: As the chef, I want every direction to get one clear end, so that nothing Chipwarden asks for falls through or ends twice.
items:
  - { id: R-CWAPI-3, when: "a direction is answered done or refused, or withdrawn", then: "that event is final for the direction, and jstack refuses any later answer to it", status: planned }
```

## The ==settings==

Chipwarden's own `settings.toml` holds:

| Setting | Holds |
|---|---|
| `cook_limit` | The most cooks the machine runs at once, across every kitchen. Required. |
| `order` | The kitchens, most important first. The chef sets it with `/order`. The model cannot change it. A kitchen missing from it comes after every kitchen in it, in name order. |

Each kitchen's `kitchen.config` holds, under `[chipwarden]`:

| Setting | Holds |
|---|---|
| `menu_limit` | The most menus that may have cards in Doing at once. |
| `landing_gap` | How long cooks may work with nothing landing, in minutes. |

A kitchen missing either setting isn't checked for that sign, and the pane shows the setting as missing.

## What it ==records==

| Record | Where |
|---|---|
| Each decision | Two rows under one operation ID, planned and then its result, in Chipwarden's trail |
| Each direction and answer | `direction` events in that kitchen's event log, signed by the actor that wrote them |
| The cook limits | One jstack record for all kitchens at once, signed by Chipwarden's actor |
| Its session | Chipolata's version-1 session journal, with the last sequence number it handled for each kitchen |
| Phone pushes | As in Chiperus |
