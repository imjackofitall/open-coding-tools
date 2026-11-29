---
title: The interface
summary: What a kitchen must provide to be built from jstack. Fixed names for the parts and the verbs, so any executive chef can work in any kitchen. `jstack check` (planned) verifies each part.
order: 1
---

## The parts

Built up in two steps. What the cooks stand on:

```mermaid
flowchart TB
  L[Kitchen layout and prep] --> K[Knives]
  K --> C[Cooks follow worker.md]
```

Then what keeps them honest:

```mermaid
flowchart TB
  L[Kitchen layout and prep] --> K[Knives]
  K --> C[Cooks follow worker.md]
  C --> V[Verification lanes]
  G[Gates every kitchen keeps] --> C
  V --> D[The kitchen display]
```

## 1. Kitchen layout and prep

- One rules file the cooks read (`AGENTS.md`, with `CLAUDE.md` importing it). It points at enforcement and never restates it.
- Invariants for each part of the app, in two forms. A Requirement ID with one test. And [Bend 2](https://bend2.dev/learn/types-as-specifications/) laws for the part's pure decision rules: `LAWS.bend` (the chef accepts each law), `SPEC.bend`, and `PROOF.bend`, which the cooks write. A conformance test runs each law's cases through the real code, so the model and the code cannot drift. No cook deletes or weakens an accepted law to pass.
- `kitchen.config`: paths, stations, verification lanes, the gate map, budgets, and the [orchestrator and agent harnesses](/jstack/orchestrator/) the kitchen runs on. Every script reads paths from it. Nothing hard-codes a home folder or a repo name.

## 2. Knives

Every kitchen ships one small CLI with these verbs at least. The names are fixed.

| Verb | Answers |
|---|---|
| `doctor` | is this machine and toolchain ready, and is telemetry off |
| `status` | per repo: branch, uncommitted, unlanded, unpushed, last tag |
| `check [--base REF]` | the kitchen's gates for the changed paths, under its locks; one JSON result keyed by tree |
| `ci-status` | runs, queue and failures: local results first, GitHub only with ETag reads and a poll budget |
| `station new <slice>`, `station done` | a worktree with a lease, and its cleanup |
| `snapshot`, `screenshot` | hands and eyes: the app's state and its picture |
| `handover` | a short, task-only file, copied to the clipboard |
| `archive <path>` | move aside instead of `rm -rf` |

The verification skill wraps `snapshot` and `screenshot` with launch, drive, evidence and cleanup steps, and owns the Feature Map: `features/README.md` plus one file per feature, each saying what the feature is, how a user reaches it, how to drive it and what proves it works. Both follow pstack's `create-verification-skill`.

## 3. The kitchen rules

`worker.md` is the first line of every brief: `Read <path>/worker.md before anything else.`

- The brief's bar is the whole bar. With no bar: no worse than the base, and passes its own tests.
- Never ask the chef. Make the choice that can be undone, and say what and why.
- Stop only for what the kitchen's sign-off list names.
- Never claim a state without a command run in this turn.
- Return text: what changed, commands with their output, what is unverified. The executive chef saves it.
- Touch only your station. Files change through edit tools.

## 4. Gates every kitchen keeps

Repo-only paths, scoped searches, no scratch scripts, no in-place edits, archive rather than delete, no paid route without the chef's approval, a status-claim gate (a reply that states run, queue or push state cites a command run this turn), no new telemetry, a cap on hook output, and the same hooks under every agent runtime. The first five ship in `jstack/hooks/`.

## 5. Budgets

- Free only beyond GitHub Pro. GitHub's included Actions compute is one allowance for the whole account, shared by every kitchen. Hosted macOS minutes cost about ten times Linux, so a kitchen's CI runs on its own machines.
- GitHub API: ETag reads, one poll every 30 to 60 seconds, never `gh run watch` at its 3-second default, and an hourly cap per kitchen.
- No telemetry to anything the chef has not asked for or designed: not from the harness, the apps or the tools. `doctor` checks the flags; a gate refuses a new analytics, crash-reporting or tracing dependency.

```mermaid
xychart-beta
  title "Included Actions minutes a month, by runner (GitHub Pro)"
  x-axis ["Linux", "Windows", "macOS"]
  y-axis "Minutes" 0 --> 3200
  bar [3000, 1800, 290]
```

## Not in the interface

Model routing per role. pstack picks a model per role; jstack leaves the model to the runtime, as open-coding-tools' skills already did.

The orchestrator and the agent harnesses. The interface states what each must do ([Orchestrator and agent harness](/jstack/orchestrator/)); the kitchen picks them.
