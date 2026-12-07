---
title: Philosophy
summary: How Chipolata makes the smallest complete change and shows that it works.
swipe: Philosophy
type: contract
order: 55
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## Make the smallest ==complete change==

Start with what the user needs to be able to do. Read the affected code, callers and project rules before editing. Fix the cause, not each symptom. Reuse existing project code or standard facilities before adding anything. Delete what the change makes unnecessary. YAGNI means no options, abstractions or dependencies for problems the task does not have. It never excuses skipping input validation, error handling, affected callers or requested behaviour.

## Verify ==behaviour==

For a behaviour change, use the existing test runner and one caller-visible regression test at a time. Give the test an expected result from the requirement, not from the implementation. In a writable station, run the test before changing the implementation. Read the failure and check that it demonstrates the bug, rather than a build or fixture problem. Make the smallest fix, rerun the same test, then simplify if useful and rerun after the last edit. Reuse an existing test if it already proves the case. A copy edit or a behaviour-preserving refactor does not need a new test. Test observable behaviour, not private calls or their order. Use real project code and fixtures; substitute only an external boundary when necessary.

A standalone proposal cannot run a newly written test on its own. Include the regression in the proposed change when the grant permits it. With named checks, the model leaves the result to the host, which runs them on the sealed candidate after the turn. You can see red yourself by running the regression against the unchanged implementation. No configured check means verification was not run.

## Carry the work ==through the loop==

| Point | Engineering judgement | What Chipolata enforces |
|---|---|---|
| Start | Find the caller's requirement, the smallest complete change and the check that would prove it. | Load one built-in guidance for every connected coding task. The launch grant, not the task or a project rule, controls access. |
| Steering and continuation | Reconcile the checklist with the latest instruction. Inspect what has already landed or been saved. Don't redo confirmed work. | A reminder carries accepted steering into the next turn. If the provider ends the turn before acknowledging steering, keep the draft and block completion. Reusing a stale edit or submitting a second standalone proposal is refused. |
| Edit | Change only what the outcome needs. Preserve shared callers and trust boundaries. | Enforce the fixed scope and require the current snapshot and shown lines. |
| Verify | Use the nearest public boundary that can catch the bug. Don't weaken the test or replace its expected result to get green. | Run only explicitly authorised checks as model tools or on a sealed candidate. A managed write invalidates previous evidence; the checked snapshot must still match at hand-in. |
| Finish | Say what changed, what actually ran and what's unfinished. Don't say that passing a test makes the whole task correct. | If checklist items remain open after the reminder, neither scope produces a hand-in or a new proposal. Missing current evidence blocks managed hand-in; failed or incomplete candidate checks block standalone approval. Check results and receipts come from host evidence, not the model's prose. |
