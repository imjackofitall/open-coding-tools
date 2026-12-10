---
title: Hand-in
summary: Chipolata checks the exact station commit, and jstack accepts it only with matching durable evidence.
swipe: Hand-in
type: contract
status: shipped
availability: Implemented for native jstack cooks in an Apple Silicon Mac terminal. No automatic reconciliation or replay of an unresolved hand-in.
order: 54
related:
  - ../jstack/README.md
  - api-contract.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What the allocation ==authorises==

[jstack](../jstack/README.md) launches Chipolata in the registered station for the current slice, holder, card and allocation. The launcher binds one accepted, self-contained TypeScript check to that allocation and the exact brief. The brief sets writable paths and declares check inputs. The model can request the assigned check, not supply one. A changed grant, lease, brief or approved check blocks finalisation; an existing pass must be reconciled, not overwritten.

## What Chipolata ==checks==

The assigned check must pass after the last edit, with the checked inputs unchanged during the run. jstack must confirm that the allocation and approval are still current before Chipolata can finalise. Under the station lock, Chipolata checks that the inputs still match, including after the Git gate runs, and reruns the same check from a clean checkout of the exact station commit. A failed, refused or interrupted check, or a truncated log, cannot support a hand-in.

The assigned check keeps its own deadline and can be cancelled. Waiting for the check does not use up model turn time or suspend the cook's overall limits.

A version 2 launch names its HEAD and the allocation base separately. If a clean station's verified launch HEAD is strictly ahead of that base, Chipolata checks and hands in that exact commit. A clean station at its base still refuses an empty hand-in.

## When jstack ==accepts the receipt==

A completion must match a durable station pass and a completed private session journal for the same allocation, commit and approved check. Both must point to the same retained check log, which jstack checks exists and matches the recorded size. A process exit, a terminal message or a pass file alone is not a receipt.

If finalisation was authorised but the evidence does not establish a complete hand-in, the result is **unresolved**. A commit or pass may already exist. Inspect station HEAD, the pass, the journal and the logs before relaunching. Matching evidence can establish a hand-in even if the launcher cannot confirm lease release. **Handed in; release unconfirmed** is not an instruction to rerun the cook.

The receipt is evidence of the cook's own check, not [another cook's review, approval or landing](../jstack/architecture.md#review-and-land). Chipolata does not land or push the commit.

## ==References==

[Chipolata sessions guide](../../docs/chipolata/sessions.md) · [API contract](api-contract.md)

Implementation: [native check and hand-in](../../chipolata/native/src/managed.rs), [allocation and check setup](../../jstack/executive-chef/open-cook.ts), [jstack launcher](../../jstack/cli/go/init_chipolata.go) and [receipt validation](../../jstack/cli/go/init_chipolata_finish.go).
