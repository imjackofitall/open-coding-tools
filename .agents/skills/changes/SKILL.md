---
name: changes
description: >-
  Make minimal, verifiable code changes and remove AI-generated cruft. Use when writing, fixing,
  refactoring or reviewing code, on deslop requests, and when reviewing staged changes or preparing
  a commit.
---

# Changes

Favour caution over speed; use judgement for trivial tasks.

## Before editing

- Read the affected code and its callers. State assumptions and verifiable success criteria. When
  interpretations differ, take the recommended one and record the choice in the plan; ask the user
  only what only they can give.
- Surface simpler approaches and push back when warranted. For multiple steps, give a brief plan
  with a check for each step.
- Follow the project's current instructions and the requirements that own the code. Keep each
  concern in the module that owns it, such as domain logic out of the UI. Edit the source a
  generated file comes from, never the generated file.

## Keep the change surgical

- Implement only what was requested: no speculative features, single-use abstractions, unrequested
  configuration or flexibility, or handling for impossible scenarios. Rewrite an overcomplicated
  solution more simply.
- Match surrounding style. Every changed line must serve the request. Leave unrelated code,
  formatting and comments alone; mention unrelated dead code instead of deleting it unless clean-up
  was requested.
- Remove imports, variables and functions made unused by your change.

## Remove cruft from the selected changes

Use the user's requested scope: outstanding changes against the main branch, staged changes, the
most recent commit, or the branch. Remove cruft introduced there; do not turn a diff clean-up into a
repository audit.

- Remove comments that restate code or conflict with the file's style, unexplained placeholders or
  phase labels, and commented-out code.
- Remove unnecessary factories, wrappers and other overengineering.
- Remove defensive checks and catch blocks that are abnormal for trusted, validated paths. Preserve
  legitimate validation and error handling.
- Do not hide schema mistakes or missing required data behind optional lookups and defaults. Do not
  use optional access, fallback values or swallowed errors to silently turn an invalid required
  value into absence. Preserve meaningful optional values.
- Remove casts to untyped values, forced casts and suppressed type errors used to evade the type
  checker; fix the underlying type issue. Remove other style inconsistencies introduced by the
  change.

## Verify

Turn the goal into an observable check: validation rejects invalid inputs; a regression test
reproduces the bug and passes after the fix; refactoring keeps tests passing before and after.
Use the project's own focused test runner and build or type check rather than inventing a separate
route.

For a clean-up-only request, finish with a 1–3 sentence summary of the changes and verification
limits.
