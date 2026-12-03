---
name: fast-checks
description: Use whenever you write, choose, run or fix a check, acceptance command, taste or landing gate. Smallest, fastest check first; widen slowly, one step at a time, only on a real failure.
---

# Fast checks

A check proves one claim about one change. The right check is the **smallest, fastest command that fails without
the change and passes with it**. Start there. Widen only when it fails or misses something, one step at a time.

Speed is a requirement, not a nice-to-have. Ben's time and the machine's CPU are the budget.

## The ladder

Stop at the first rung that covers the claim.

| Rung | Command | Budget |
|---|---|---:|
| 1 | One named test: `bun test <file> --test-name-pattern '<name>'` or `go test ./<pkg>/ -run <Name>` | seconds |
| 2 | The test files of the changed code and its direct callers | under 30 s |
| 3 | Types and invariants for the touched files | under 30 s |
| 4 | The kitchen gate, `[tests] command` in `kitchen.config` | once, at landing |

Every check a card names runs on every commit, so it must sit on rungs 1 to 3: **10 s target, 60 s hard cap**.

## Never on every commit

These answer a one-time question, such as which implementation to keep or whether a speed claim holds. Run them
once, when that decision is made, save the output as evidence on the card, and don't put them in a check.

- Repeats: benchmarks run 9 or 11 times, fuzzing, "run it twice to prove determinism".
- Cold rebuilds to prove builds match byte for byte.
- Replays that clone, install and run a whole suite inside another suite.
- Side-by-side parity runs of two implementations.

Measured on MBT001 (`75695e0`): BT-6's five named doc tests took 0–2 s each, and the five caller maps 0 s each. The
cold rebuilds took 29–84 s, the parity, cutover and speed proofs 51–151 s, and the nested installed replay 255 s,
five times. The one-off proofs were nearly all of a 15-minute taste.

## Writing a check

1. One claim per check, proved by a named test, never a whole suite.
2. Run it on the base commit and see it **fail**. Run it on the change and see it **pass**. Only then hand it out.
3. Time it. Over 10 s? Make it smaller before anything else.
4. It must never run another suite, clone, install or benchmark inside itself.
5. Never rerun a check that already passed on the same commit and tree.

## When a check fails: adjust slowly

1. Read the log. Find the first real error, not the last line.
2. Reproduce it with that single test, alone, with nothing else running.
3. Change one thing. Rerun only that test.
4. Green? Go up one rung. Red? Back to step 1.

Don't:

- rerun hoping for green
- widen to a suite, or add parallelism, runners, pools or caches to make heavy checks bearable. Parallel runs squeeze
  the same CPU into less time; cut the work instead
- run two tastes, suites or heavy jobs at once
- edit a check so it passes. A changed check is a changed scope: Ben sees the before and after.

## Before adding machinery

Ask, in order: can the check be smaller? Can it be skipped because this commit already passed it? Only then consider
making the runner faster.
