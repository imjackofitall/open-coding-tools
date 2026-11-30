---
title: Invariants
summary: Every requirement the kitchen states, the test that relies on it and its proof, with what owes a test first.
---
# invariants

The kitchen's requirements and their evidence, ported from makersketch's Invariants tab. It reads one
command, `invariants.py --json`, and draws what it prints. It changes nothing: a requirement's words are
the human's, in the file the check names.

## What it shows

- **Counts first, and the filter.** One row: All, each status with its count, then Proved (requirements
  with a proof whose every law Bend 2 proved). Picking one shows only those. The choice is kept for the
  browser tab, so a reload keeps it (INV-2). A status that owes a test is loud when it has any: No test
  in rose, Not marked in apricot.
- **The list.** Each requirement's ID and name, where it lives (`file:line`), its test (and how many more),
  each law of its proof with the result and the proof file, and its status. What owes a test comes first
  and is tinted: no test, not marked, or a proof that fails (INV-1). Then planned, tested and stated,
  each by ID. The Proof column shows only when some requirement has a proof.
- **The detail.** Enter or a click opens one requirement: its status and what that means, where it
  lives, every test, every law with its result, and what to do next. Escape, Close or a click outside
  closes it, and focus goes back to its row.
- **Missing.** Output that is not the envelope, or an envelope without `data.requirements`, shows as
  Missing with the command and the check's own error and fix, never as an empty list (INV-3).

| Status | Shown as | Means |
|---|---|---|
| `missing` | No test | It names no test that exists. |
| `unmarked` | Not marked | A test names it, but it has no `Relied on` line. |
| `planned` | Planned | It owes a test later. |
| `ok` | Tested | Its `Relied on` line names a test that exists. |
| `stated` | Stated | It owes no test. |

The keyboard: Tab reaches the filter (the arrow keys move between statuses) and then the list. In the list
Up and Down move between requirements, Home and End go to the first and last, and Enter opens one.

## Overview and history

The tile reads "Missing a test" with the count of `missing`, and its `metric` is the same count, out of
every requirement, with its 30-day trend; fewer is better. The tone is bad when a proof fails, warn when
anything owes a test, ok otherwise. The badge counts the loud requirements. The module records
`invariants.missing`, `invariants.unmarked` and `invariants.proved`.

## Source

One allowlisted command, `invariants`, run from the repo root with no shell, at most once a minute. By
default `python3 kitchen/invariants/invariants.py --json`, where `jstack sync` puts jstack's tools. It
prints the CLI envelope (`jstack/cli/CONTRACT.md`) with
`data.requirements: [{ id, name, file, line, status, tests, proved: [{ file, law, result }] }]`, where
`result` is `proved`, `failed` or `unknown` (shown as not checked). It exits 1 when something owes a
test; the output is still the data. A test may be a name or `{ name, ... }`. The module counts the
statuses and Proved itself, so its counts always match its list.

## In a kitchen

In the kitchen's `dash.config.ts`, with `"invariants"` in the config's `modules`:

```ts
import { invariants } from "./modules/invariants";

const checks = invariants(); // or invariants({ argv: ["python3", "tools/invariants.py", "--json"] })
export const modules = [checks.module /* , ... */];
export const commands = { ...checks.commands /* , ... */ };
```

## Fixture

`fixtures/invariants.json` is a made-up envelope with every status and a law of each result. The tests
read it through the module's own command (`invariants({ argv: ["cat", "fixtures/invariants.json"] })`).
