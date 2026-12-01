---
title: pstack
nav: Overview
summary: Lauren Tan's agent skills for Cursor, MIT licensed, version 0.15.48. A router skill sends each task to a playbook, every spawned agent starts from one short contract, and verification skills prove the work on the real app. jstack is built from it.
order: 0
---

Watch all of [Lauren Tan](/chefs/lauren-tan/)'s published videos. You might see them as the goldmine I have. pstack is her set of agent skills for Cursor, and I downloaded it to study it. Everything on this site grew out of that.

She keeps it, MIT licensed, in the `pstack/` folder of [`cursor/plugins`](https://github.com/cursor/plugins/tree/main/pstack): 59 skills, 24 of them principles, and two agents. I read version 0.15.48. Lauren leads [Chefs I admire](/chefs/), the people this site learned from.

The quickest way to get it is to give it a task and watch what happens.

## The router picks a playbook

You type `/poteto-mode`. The router matches the task to one of 22 playbooks, from bug-fix to shipping. It copies that playbook's steps into its to-do list first, and calls other skills as the steps need them. Its [`SKILL.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md) lists them all.

{% drawing "drawings/pstack/route.svg", "", 1 %}

{% drawing "drawings/pstack/route.svg", "", 2 %}

Reversible work just goes ahead. Deploys, deleted data, force-pushes to shared branches and customer messages always pause.

jstack's [executive chef](/jstack/executive-chef/) works the same way, with ten playbooks of its own. It matches the situation to one, copies the steps into its to-do list, and follows them.

## Every agent gets the same first line

When a playbook opens other agents, every kickoff starts the same way: `Read <path>/worker.md before anything else.` The router's rules load only from a slash command, "so they reach another agent no other way."

So [`worker.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/worker.md) carries them, in nine rules. The kickoff sets the whole bar. An agent holds only for a failing run or a bug a user would hit. And it never asks a person a question: it makes the choice it can undo, and says why.

I took that one whole. jstack's cooks start from their own `worker.md`, and its second rule is the same: never ask the chef.

{% drawing "drawings/pstack/evidence.svg" %}

## They prove it on the real app

[`create-verification-skill`](https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md) writes a `verify-<app>` skill for your project, and a Feature Map with one file per user-facing feature. Then it runs its own steps before handing over, because "A generated skill that was never executed is a draft, not a deliverable."

In jstack, that's the Live tasting: an agent that didn't cook the plate drives the real app.

## Principles have names

The 24 principles have names, and a name [steers in one line](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md): "apply prove it works. show me the real output, not the build log." If you only read three, start with Prove It Works, Build the Lever and Encode Lessons in Structure.

## Where people trip

The guide ends with [prompts to copy and common mistakes](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md). Naming skills in your prompt reorders steps the playbook already sequences, so state the goal instead. A loop that can't verify its own work "only makes unchecked work faster."

And parallel agents in one worktree overwrite each other. I learnt that one the hard way, in [psstack](/kitchens/psstack/).

The ideas behind all of this are next, on [Mental models](/pstack/mental-models/). Running unattended is [Automatic mode](/pstack/automatic-mode/). And Lauren herself is on [her page](/chefs/lauren-tan/) in Chefs I admire.
