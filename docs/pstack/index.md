---
title: pstack
nav: Overview
summary: Lauren Tan's agent skills for Cursor, the kit everything here grew from. Give it a task and it picks a playbook, hands every agent the same short contract, and won't call the work done until it's been proven on the real app.
order: 0
---

I've watched every video [Lauren Tan](/chefs/lauren-tan/) has published, and I'd tell you to do the same. You might find them the goldmine I did. pstack is her set of agent skills for Cursor, MIT licensed, in the `pstack/` folder of [`cursor/plugins`](https://github.com/cursor/plugins/tree/main/pstack). I downloaded it to pull it apart, and everything on this site grew out of that.

Pulling it apart took a while. The version I read has 59 skills and two agents, and read cold they're a wall of Markdown. What worked was giving it a task and following that task around. So let's do that.

## Follow one task

You type `/poteto-mode` and say what you want. A router reads it and picks a playbook, the way a signpost picks a road. There's one for fixing a bug, one for shipping, and plenty in between. The first thing it does, before it touches any code, is copy that playbook's steps into its to-do list. Then it works down the list, pulling in other skills when a step needs one.

{% drawing "drawings/pstack/route.svg", "", 1 %}

{% drawing "drawings/pstack/route.svg", "", 2 %}

It doesn't just charge ahead, though. Anything it can undo, it gets on with. A deploy, deleted data, a force-push to a shared branch or a message to a customer waits for a person, every time.

My [executive chef](/jstack/executive-chef/), the agent that hands out the work in my own kitchen, works the same way, with ten playbooks of its own.

## The page every agent reads first

Most playbooks hand work to other agents, and this is the bit I took whole. The router's rules only load from a slash command, so a helper agent would never see them. Lauren's answer is one short page, [`worker.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/worker.md), and every agent she sends off is told to read it before anything else.

The brief sets the whole bar, so nothing gets built past it. And an agent never asks a person a question. It makes the choice it can undo, and says why. I liked that enough to copy it: my cooks start from their own `worker.md`, and its second rule is "never ask the chef".

{% drawing "drawings/pstack/evidence.svg" %}

## Show me

Then it has to prove it. Work isn't done until it's been shown working on the real app, and a build log doesn't count. One skill even writes a verification skill for your project, with a map of every feature a user can see, and then runs it before handing over. Her reason is my favourite line in the kit: "A generated skill that was never executed is a draft, not a deliverable."

In jstack, my version of all this, that became the Live tasting. An agent that didn't do the work drives the real app and shows me.

Her principles work the same way. Each one has a name, and the name is the useful part, because one line [steers an agent](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md): "apply prove it works. show me the real output, not the build log." If you only read three, read Prove It Works, Build the Lever and Encode Lessons in Structure.

## Where I tripped

Her guide ends with [the common mistakes](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/10-recipes-and-pitfalls.md). Name skills in your prompt and you reorder steps the playbook already had in the right order, so say the goal instead. And a loop that can't check its own work "only makes unchecked work faster."

One of them I learnt the hard way. Her guide says parallel agents in one worktree overwrite each other. In [psstack](/kitchens/psstack/), the kitchen for my audio plugin studio, mine shared one anyway, and two renames deleted live working directories.

Next is why any of this is a kitchen at all: [Lauren's mental models](/pstack/mental-models/). Then what happens once nobody's watching: [Automatic mode](/pstack/automatic-mode/).
