---
title: Resume and undo
summary: Preview without writes, rerun a kitchen setup that stopped, or undo a recorded run.
swipe: undo
type: contract
status: shipped
availability: Implemented in the Prep runner. Guided setup is a separate proposal.
order: 10
updated: "2026-12-06"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## Dry run ==writes nothing==

`prep --dry-run` reads the current setup and runs read-only previews where available. It lists commands it cannot preview without running them. The kitchen, source checkout and `HOME` stay unchanged, including runtime caches. No receipt, log or state is written under `.scratch/prep/`.

## Rerun from the ==current state==

There is no command to resume a saved session. Rerun `prep`: it checks the kitchen again, asks for choices it still needs and skips work it finds already done. A workshop rerun starts a new run.

When kitchen work remains, Prep reuses the newest receipt only if it is for that kitchen, has not been undone or finally committed, and accounts for at least one uncommitted path where Prep writes. Every dirty path in that scope must match a file the receipt recorded by hash, or Prep refuses and names the mismatches. One undo covers both attempts when they share a receipt.

## Undo ==only what Prep can identify==

`prep undo [<run>]` uses the named receipt or the newest one. `--dry-run` previews undo without applying it. Undo removes or restores recorded files that still match what Prep left, including watched ignored files. It reports later edits it keeps, including retargeted managed links and changed hook settings. Ignored build and scratch directories absent before the run are removed as units, not checked file by file. The receipt and logs remain.

For a fully committed setup, undo takes back the board, first card and final setup commits only when they are still at the branch tip with no intervening commits from elsewhere. Otherwise it refuses before changing anything. Without a final setup commit, undo leaves the board in place if someone has built on its commits or edited its recorded files, but can still undo other setup work.

Undo restores local hook settings it still owns, stops a display it started if none was running before, and removes the login service and keys it recorded as new. It does not remove an already existing service or key just because Prep used it.

## Source and ==evidence==

The [runner](../../jstack/prep/src/flow.js) defines rerun and preview; the [manifest](../../jstack/prep/src/manifest.js) defines ownership and undo. The [dry-run test](../../jstack/prep/test/dry-run.test.js) compares the kitchen tree, Git state and `HOME` before and after. The [team test](../../jstack/prep/test/team.test.js) asserts a failed run skips completed work on rerun, refuses to overwrite the chef's edit and uses one receipt for both attempts. The [undo tests](../../jstack/prep/test/undo.test.js) assert restoration, preservation of later edits and refusal after a newer commit.
