---
title: Lauren's mental models
nav: Mental models
summary: Six pictures behind pstack, as Barnaby Robson drew them from Lauren Tan's essays and interview. jstack takes its vocabulary from them.
order: 2
---

These six pictures are why this site talks about chefs, cooks and knives at all. jstack takes its words from them. The pictures and the quoted words are [Lauren's](/chefs/lauren-tan/). The six-way split and the numbering are Barnaby Robson's, in [On pstack](https://barnabyrobson.org/on-pstack/). Both are credited in [Chefs I admire](/chefs/), and the skills that put the pictures to work are on the [Overview](/pstack/).

## 1. The Michelin kitchen

A Michelin kitchen has a factory's volume, plus craft. As the kitchen grows, the chef cooks less and organises more, and the chef's name stays on every plate.

With agents, you're the chef. You set the intent and the standard, and you own the result. The executive chef is a coordinator agent that delegates and supervises, and cooks nothing. The cooks are sub-agents that write, run and check the code. The knives are skills, small CLIs and verification tools. The kitchen's layout and prep is the codebase, its types and its lint rules. And tasting is sampling merged work.

Your work moves from cooking to preparing stations: tools, rules and a codebase that guides each cook. A cook's career runs home cook, family in the kitchen, head chef, restaurant group, and each stage needs the one before.

## 2. The trust ladder

The more you trust your agents, the larger the order and the more cooks at once. Agents earn that trust with evidence, and "[trust to me is really about trust in your own tools](https://www.youtube.com/watch?v=MN9dGgmLyso&t=3693s)."

{% drawing "drawings/pstack/ladder.svg" %}

Each rung is a tool you build that lets cooks prove their own work.

## 3. Inner and outer loops

The agents work towards "[a snapshot of my intent](https://www.youtube.com/watch?v=MN9dGgmLyso&t=2132s)", and the snapshot goes stale. The outer loop brings in fresh orders. The inner loop cooks, tastes and corrects until the dish passes.

{% drawing "drawings/pstack/loops.svg" %}

You stop carrying context to the agents by hand and give them enough to work alone. Related reports go to one project, so each fix happens once. Running the loops unattended is [automatic mode](/pstack/automatic-mode/).

## 4. The gardener

"[every team needs a gardener](https://x.com/poteto/status/2090546476464451907). someone quietly watching the stream of PRs flowing into your codebase, noticing the smells". And "every weed you pull becomes a rule, so it can't grow back."

The gardener queues the smells without fixing them, groups them by cause, samples merged work, and changes the bed when several agents take the same shortcut. Each correction goes [as high as it can](https://x.com/poteto/status/2089067865098113024): the architecture or the data structures first, then a lint rule or a test, then a skill or a rule. A human reviewing the code comes last ("ngmi"). jstack calls this role [the sous chef](/jstack/sous-chef/).

## 5. Hands and eyes

An agent with hands and eyes runs the app, uses it as a person would, debugs it and takes traces, so it keeps going without you in the middle. "[The most critical skill to have in your toolbox is a high quality verification skill.](https://x.com/poteto/status/2094457600259842065)"

So build that skill first, keep it sharp each day, and give it a map of every feature and how to reach it.

## 6. Measure a hundred times, cut once

That's her heading, in [Part 2 of her guide](https://x.com/poteto/status/2097732320606507506). Once agents can verify, the question is what to build: "I do plan, but I do so through code."

The agent restates the problem in its own words before any code. Then you plan with code: two or three prototypes behind a switcher, each driven and measured, and a written plan only once the design settles. Never take the first design.
