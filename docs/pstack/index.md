---
title: pstack
nav: Overview
summary: Lauren Tan's agent skills for Cursor, MIT licensed, version 0.15.48. A router skill sends each task to a playbook, every spawned agent starts from one short contract, and verification skills prove the work on the real app. jstack is built from it.
order: 0
---

pstack is [Lauren Tan](/chefs/lauren-tan/)'s set of agent skills for Cursor, and the cookbook this whole site starts from. She keeps it, MIT licensed, in the `pstack/` folder of [`cursor/plugins`](https://github.com/cursor/plugins/tree/main/pstack): 59 skills, 24 of them principles, and two agents. What I describe here is version 0.15.48. Lauren leads [Chefs I admire](/chefs/), the people this site learned from.

## The router

You start with `/poteto-mode`. The router matches the task to one of 22 playbooks, copies that playbook's steps into its to-do list first, and calls other skills as the steps need them ([`SKILL.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md)).

{% drawing "drawings/pstack/route.svg", "", 1 %}

{% drawing "drawings/pstack/route.svg", "", 2 %}

It has a few non-negotiables, and each one sends a situation to one skill. Code across a function boundary goes to `architect`. Prose goes to `unslop`. A measured number goes to `benchmark-checklist`. Reversible work goes ahead without asking. Deploys, deleted data, force-pushes to shared branches and customer messages always pause.

The 22 playbooks come in six kinds. Three help you understand: investigation, runtime-forensics and trace-forensics. Seven change code: bug-fix, feature, refactoring, perf-issue, hillclimb, visual-parity and prototype. Three plan and decide: multi-phase-plan, eval and authoring-a-skill. Three ship: opening-a-pr, babysit and shipping. Three pick up and put down: session-pickup, pause-safely and worktree-cleanup. The last three run unattended, autonomous-run, autopilot-full and autopilot-stack, and they get their own page: [Automatic mode](/pstack/automatic-mode/).

## The contract every agent starts from

When a playbook opens other agents, every kickoff starts with the same line: `Read <path>/worker.md before anything else.` The router's rules load only from a slash command, "so they reach another agent no other way."

So [`worker.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/worker.md) carries them, in nine rules. The kickoff sets the whole bar. An agent holds only for a failing run or a bug a user would hit. And it never asks a person a question: it makes the choice it can undo, and says why. jstack's cooks start from the same idea, with their own `worker.md`.

{% drawing "drawings/pstack/evidence.svg" %}

## Principles, by name

The router may "Cite only principles whose leaf SKILL.md you read this session," and has to name the decision each one changed. A name then [steers in one line](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md): "apply prove it works. show me the real output, not the build log."

If you only read three, start with Prove It Works, Build the Lever and Encode Lessons in Structure.

## Proving it on the real app

[`create-verification-skill`](https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md) writes a project-local `verify-<app>` skill: launch, a read-only doctor check, drive, evidence and cleanup. It also writes a Feature Map, one file per user-facing feature. Then it runs its own steps before handing over, because "A generated skill that was never executed is a draft, not a deliverable."

Some cases tests rarely reach. For those, `create-formal-verification-skill` checks one property in every case within a stated scope, and `statechart` draws a checked TLA+ model with the shortest path to each state that breaks a rule.

## Measure twice

`/how` walks you through a subsystem, `/why` answers from commits and PR discussions, `/teach` does both, and `/recall` rebuilds your recent context. `architect` settles the types and boundaries before any code. `arena` runs one brief several times and grafts the best parts together. `interrogate` sets other models to break a diff, and keeps only the findings a run proves.

## Recipes and pitfalls

The guide ends with [prompts to copy and common mistakes](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md). Naming skills in your prompt reorders steps the playbook already sequences, so state the goal instead. A loop that can't verify its own work "only makes unchecked work faster." And parallel agents in one worktree overwrite each other.

## Where to next

The ideas behind all of this are on [Mental models](/pstack/mental-models/): the kitchen, the trust ladder, the loops, the gardener, hands and eyes, and measure twice. Running unattended, with autonomous-run, autopilot and the rules they keep, is [Automatic mode](/pstack/automatic-mode/). And who Lauren is, her public work, what of hers I use and her ideas in her own words are on [her page](/chefs/lauren-tan/) in Chefs I admire.
