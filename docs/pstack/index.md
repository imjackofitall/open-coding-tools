---
title: pstack
nav: Overview
summary: Lauren Tan's agent skills for Cursor, MIT licensed, version 0.15.48. One router skill sends each task to a playbook, every spawned agent starts from one short contract, and verification skills prove the work on the real app. jstack is built from it.
order: 0
---

pstack is [Lauren Tan](/pstack/lauren-tan/)'s agent skills for Cursor, MIT licensed, at version 0.15.48. It lives in the `pstack/` folder of [`cursor/plugins`](https://github.com/cursor/plugins/tree/main/pstack): 59 skills, 24 of them principles, and two agents. Its [README](https://github.com/cursor/plugins/blob/main/pstack/README.md) in one line: "if you want to go fast, go deep first."

## The router

`/poteto-mode` matches the task to one of 22 playbooks, copies the playbook's steps into the to-do list first, and calls other skills as the steps need them ([`SKILL.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md)).

{% drawing "drawings/pstack/route.svg", "", 1 %}

{% drawing "drawings/pstack/route.svg", "", 2 %}

Its non-negotiables send one situation to one skill: code across a function boundary to `architect`, prose to `unslop`, a measured number to `benchmark-checklist`. Reversible work goes ahead; deploys, deleted data, force-pushes to shared branches and customer messages always pause.

| Kind | Playbooks |
|---|---|
| Understand | investigation, runtime-forensics, trace-forensics, session-pickup |
| Change code | bug-fix, feature, refactoring, perf-issue, hillclimb, visual-parity, prototype |
| Plan and decide | multi-phase-plan, eval, authoring-a-skill |
| Ship | opening-a-pr, babysit, shipping, autopilot-stack, autopilot-full |
| Run unattended | autonomous-run, pause-safely, worktree-cleanup |

## The contract every agent starts from

Every kickoff opens with `Read <path>/worker.md before anything else.` The router's rules load only from a slash command, "so they reach another agent no other way." [`worker.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/worker.md) has nine rules. The bar in the kickoff is the whole bar. Hold only for a failing run or a bug a user would hit. Never ask a person a question: make the choice you can undo and say why.

{% drawing "drawings/pstack/evidence.svg" %}

## Principles, by name

The router may "Cite only principles whose leaf SKILL.md you read this session," and must name the decision each changed. A name then [steers in one line](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md): "apply prove it works. show me the real output, not the build log." Start with Prove It Works, Build the Lever and Encode Lessons in Structure.

## Verification

[`create-verification-skill`](https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md) writes a project-local `verify-<app>` skill (launch, a read-only doctor check, drive, evidence, cleanup) and a Feature Map, one file per user-facing feature. It runs its own steps before handing over: "A generated skill that was never executed is a draft, not a deliverable." For cases tests rarely reach, `create-formal-verification-skill` checks one property in every case within a stated scope, and `statechart` draws a checked TLA+ model with the shortest path to each state that breaks a rule.

## Measure twice

`/how` walks through a subsystem, `/why` answers from commits and PR discussions, `/teach` weaves both, and `/recall` rebuilds your recent context. `architect` settles the types and boundaries before any code. `arena` runs one brief several times and grafts the best parts; `interrogate` sets other models to break a diff and keeps only findings a run proves.

## Recipes and pitfalls

The guide ends with [prompts to copy and mistakes everyone makes once](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md). Three pitfalls:

- Naming skills in the prompt reorders steps the playbook already sequences. State the goal.
- A loop that cannot verify its own work "only makes unchecked work faster."
- Parallel agents in one worktree overwrite each other.

## The other pages

| Page | What it holds |
|---|---|
| [Lauren Tan](/pstack/lauren-tan/) | who she is, her public work, her ideas in her own words |
| [Mental models](/pstack/mental-models/) | the ideas: the kitchen, the trust ladder, the loops, the gardener, hands and eyes, measure twice |
| [Automatic mode](/pstack/automatic-mode/) | running unattended: autonomous-run, autopilot and their statecharts |

Source: [`cursor/plugins`, `pstack/`](https://github.com/cursor/plugins/tree/main/pstack).
