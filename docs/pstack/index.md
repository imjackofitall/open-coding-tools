---
title: pstack
nav: Overview
summary: Lauren Tan's agent skills for Cursor, the kit everything here grew from. Give it a task and it picks a playbook, hands every agent the same short contract, and won't call the work done until it's been proven on the real app.
order: 0
---

I've watched all of [Lauren Tan](/chefs/lauren-tan/)'s published videos, and I'd tell you to do the same. You might see them as the goldmine I have. pstack is her set of agent skills for Cursor, and I downloaded it to study it. Everything on this site grew out of that.

She keeps it, MIT licensed, in the `pstack/` folder of [`cursor/plugins`](https://github.com/cursor/plugins/tree/main/pstack). It's 59 skills, 24 of them principles, and two agents. I read version 0.15.48. Lauren also leads [Chefs I admire](/chefs/), the people this site learnt from.

That's a lot of files. The quickest way to get it is to give it a task and watch what happens, so let's follow one.

## You type one command

You type `/poteto-mode` with your task. The router, a skill that reads the task, matches it to one of 22 playbooks, anything from a bug fix to shipping. Before it does anything else, it copies that playbook's steps into its to-do list. Then it works down the list and calls other skills as the steps need them. If you want to see every playbook, they're all in its [`SKILL.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md).

{% drawing "drawings/pstack/route.svg", "", 1 %}

{% drawing "drawings/pstack/route.svg", "", 2 %}

Some things it won't do on its own. Reversible work just goes ahead. Deploys, deleted data, force-pushes to shared branches and customer messages always pause.

My executive chef in [jstack](/jstack/executive-chef/) works the same way, with ten playbooks of its own. It matches the situation to one, copies the steps into its to-do list, and follows them.

## Every agent gets the same first line

Most playbooks open other agents, and every kickoff starts with the same line: `Read <path>/worker.md before anything else.` There's a reason for that. The router's rules load only from a slash command, "so they reach another agent no other way."

So [`worker.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/worker.md) carries them, in nine rules. The kickoff sets the whole bar, and nothing past it. An agent holds only for a failing run or a bug a user would hit. And it never asks a person a question. It makes the choice it can undo, and says why.

I took that one whole. My cooks start from their own `worker.md`, and its second rule is the same: never ask the chef.

{% drawing "drawings/pstack/evidence.svg" %}

## Then they prove it on the real app

The work isn't finished until it's been shown on the real app. [`create-verification-skill`](https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md) writes a `verify-<app>` skill for your project, plus a Feature Map with one file per feature a user can see. Then it runs its own steps before handing over, because "A generated skill that was never executed is a draft, not a deliverable."

In jstack, that's the Live tasting: an agent that didn't cook the plate drives the real app.

## The principles have names

The 24 principles each have a name, and the name is the useful bit, because a name [steers in one line](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md): "apply prove it works. show me the real output, not the build log." If you only read three, start with Prove It Works, Build the Lever and Encode Lessons in Structure.

## Where people trip

Her guide ends with [prompts to copy and common mistakes](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md). Naming skills in your prompt reorders steps the playbook already sequences, so state the goal instead. A loop that can't verify its own work "only makes unchecked work faster."

And parallel agents in one worktree overwrite each other. I learnt that one the hard way, in [psstack](/kitchens/psstack/).

Next is why any of this is a kitchen at all: [Lauren's mental models](/pstack/mental-models/). After that, what happens when nobody's watching: [Automatic mode](/pstack/automatic-mode/).
