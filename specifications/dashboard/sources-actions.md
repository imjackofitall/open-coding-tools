---
title: Sources and actions
summary: What the kitchen display reads, what an authorised action can change, and why a save can be refused.
swipe: actions
type: contract
status: shipped
availability: Implemented under jstack/dashboard/.
order: 81
updated: "2026-12-06"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## What the display ==reads==

The kitchen configures its modules and adapters. Modules read declared files and allowlisted commands for that kitchen. Structured files are read against their declared schemas. Commands run from the kitchen repo root, without a shell or a command line supplied by the page. See the [package reference](../../jstack/dashboard/README.md) for wiring.

A failed file read names the source and reason; it is not an empty result or a pass. A successful read can have no rows. Optional records have their own meaning: no verification record on the [board](../../jstack/dashboard/modules/board/README.md#sources) means checks are pending, not passed.

A dropped stream is marked as disconnected until it reconnects. That does not measure the age of every source. A command can return its previous result while refreshing, and the JSON reader can retain its last good value when a present file fails to parse or validate. There is no common stale rule for records.

## When an ==action== can write

Only a declared module action with valid input can write. A page write acts as the chef and needs the key that matches the kitchen's registered owner key. Same-origin alone is not authority. A missing or wrong key is refused before anything runs (`403`). The owning rules still apply after authorisation and can refuse the action with a reason (`409`).

A save must not overwrite newer words. If the text no longer matches what the edit saw, the write refuses with `409` and leaves the newer text intact. The [write handler](../../jstack/dashboard/core/writes.ts#L61-L72) retries a save-time conflict at most twice, then refuses with `409` if it persists. Card writes recheck their rules on the current card; a retry does not permit replacing words that changed.

## What ==evidence== can decide

The board and Verify show recorded claims, evidence and verdicts. The board matches recorded check progress to the card's exact command. A reported pass is not a signed verdict. Neither a badge nor an authorised card action grants a lease or changes jstack's landing policy.

For opening, configuring and using the display, see the [dashboard guide](../../docs/jstack/dashboard.md).