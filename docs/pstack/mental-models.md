---
title: Lauren's mental models
nav: Mental models
summary: Six pictures behind pstack, as Barnaby Robson drew them from Lauren Tan's essays and interview. jstack takes its vocabulary from them.
order: 2
---

The six-way split and the numbering are Barnaby Robson's, in [On pstack](https://barnabyrobson.org/on-pstack/); the pictures and the quoted words are Lauren's. The skills that put them to work are on the [Overview](/pstack/).

## 1. The Michelin kitchen

A factory suggests volume. A Michelin kitchen keeps the volume and adds craft. As the kitchen grows, the chef cooks less and organises more, and the chef's name stays on every plate.

| In the kitchen | With agents |
|---|---|
| Chef | you: set the intent and the standard, and own the result |
| Executive chef | a coordinator agent that delegates and supervises, and cooks nothing |
| Cooks | sub-agents that write, run and check the code |
| Knives | skills, small CLIs and verification tools |
| Kitchen layout and prep | the codebase, its types and its lint rules |
| Tasting | sampling merged work |

In practice, your work moves from cooking to preparing stations: tools, rules and a codebase that guides each cook. A cook's career runs home cook, family in the kitchen, head chef, restaurant group, and each stage needs the one before.

## 2. The trust ladder

The more you trust your agents, the larger the order and the more cooks at once. Agents earn trust with evidence, and "[trust to me is really about trust in your own tools](https://www.youtube.com/watch?v=MN9dGgmLyso&t=3693s)."

{% drawing "drawings/pstack/ladder.svg" %}

In practice, each rung is a tool that lets cooks prove their own work, and you build it. Stuck low, you micromanage and never sharpen the knives. The top rungs need work that can be verified.

## 3. Inner and outer loops

The agents work toward "[a snapshot of my intent](https://www.youtube.com/watch?v=MN9dGgmLyso&t=2132s)", and the snapshot goes stale. The outer loop brings in fresh orders; the inner loop cooks, tastes and corrects until the dish passes.

{% drawing "drawings/pstack/loops.svg" %}

In practice, you stop carrying context to the agents by hand and give them enough to work alone. Related reports go to one project, so each fix happens once. Running the loops unattended is [automatic mode](/pstack/automatic-mode/).

## 4. The gardener

"[every team needs a gardener](https://x.com/poteto/status/2090546476464451907). someone quietly watching the stream of PRs flowing into your codebase, noticing the smells". And "every weed you pull becomes a rule, so it can't grow back."

In practice: queue the smells without fixing them, group them by cause, sample merged work, and change the bed when several agents take the same shortcut. Put each correction [as high as it goes](https://x.com/poteto/status/2089067865098113024): the architecture or the data structures, then a lint rule or a test, then a skill or a rule. A human reviewing the code is last ("ngmi"). jstack calls this role [the sous chef](/jstack/sous-chef/).

## 5. Hands and eyes

An agent with hands and eyes runs the app, uses it as a person would, debugs it and takes traces, so it keeps going without you in the middle. "[The most critical skill to have in your toolbox is a high quality verification skill.](https://x.com/poteto/status/2094457600259842065)"

In practice, build that skill first, keep it sharp each day, and give it a map of every feature and how to reach it.

## 6. Measure a hundred times, cut once

Her heading, in [Part 2 of her guide](https://x.com/poteto/status/2097732320606507506). Once agents can verify, the question is what to build: "I do plan, but I do so through code."

In practice, the agent restates the problem in its own words before any code. Then you plan with code: two or three prototypes behind a switcher, each driven and measured, and a written plan only once the design settles. Never take the first design.
