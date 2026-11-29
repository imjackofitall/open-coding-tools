---
title: pstack
nav: Overview
summary: Lauren Tan's agent skills for Cursor, MIT licensed, version 0.15.48. One router skill sends each task to a playbook; principles shape every choice; verification gives cooks hands and eyes. jstack is built from it.
order: 0
---

pstack is the code form of a way of thinking. Lauren describes engineering with agents as running a Michelin kitchen, and pstack is the kitchen she built for herself: the knives, the recipes and the standard. Its notes here are written from the source with no evaluation; the [source notes](/pstack/notes/) hold the detail.

## What is in the box

| Part | Count | Where |
|---|---|---|
| Skills | 59, all but one loaded only by a slash command or another skill | `skills/` |
| Playbooks, one per kind of task | 22 | `skills/poteto-mode/playbooks/` |
| Principles, read before cited | 24 | `skills/principle-*/` |
| Agents | 2: `poteto-agent` and `comment-sicko` | `agents/` |
| Automations | the Benny pack: triage, reproduce, bounded fix | `automations/benny/` |

## How a task moves

Built up in three steps. The router picks a playbook:

```mermaid
flowchart TB
  T[A task, with /poteto-mode] --> R[The router]
  R --> P[One playbook's steps]
```

The playbook leans on principles and on other skills, read by path:

```mermaid
flowchart TB
  T[A task, with /poteto-mode] --> R[The router]
  R --> P[One playbook's steps]
  P --> Pr[Principles it read]
  P --> S[Skills it calls]
```

Every spawned agent starts from the same contract, and verification closes the loop:

```mermaid
flowchart TB
  R[The router] --> P[One playbook's steps]
  P --> W[Agents start with worker.md]
  W --> V[Verify on the real surface]
  V --> Rep[A reply with evidence]
```

The playbooks, by what they own:

| Kind | Playbooks |
|---|---|
| Understand | investigation, runtime-forensics, trace-forensics, session-pickup |
| Change code | bug-fix, feature, refactoring, perf-issue, hillclimb, visual-parity, prototype |
| Plan and decide | multi-phase-plan, eval, authoring-a-skill |
| Ship | opening-a-pr, babysit, shipping, autopilot-stack, autopilot-full |
| Run unattended | autonomous-run, pause-safely, worktree-cleanup |

## The pages

| Page | What it holds |
|---|---|
| [Lauren's mental models](/pstack/mental-models/) | the kitchen, the trust ladder, the two loops, the gardener, hands and eyes, measure twice |
| [Automatic mode](/pstack/automatic-mode/) | autonomous-run and autopilot, with a statechart of a PR under autopilot |
| [Source notes](/pstack/notes/) | file-by-file notes on the whole package |

Sources: the package (`cursor/plugins`, `pstack/`), its guide, and Barnaby Robson's [On pstack](https://barnabyrobson.org/on-pstack/), which draws her mental models from her essays and her interview with Matt Pocock.
