---
title: Lauren's mental models
nav: Mental models
summary: The six pictures behind pstack, as Barnaby Robson drew them out of Lauren Tan's essays and interview, and the reason this whole site talks about chefs, cooks and knives.
order: 2
---

These six pictures are why this site talks about chefs, cooks and knives at all. jstack takes its words from them, and the skills on the [Overview](/pstack/) are how pstack puts them to work.

The pictures and the quoted words are [Lauren's](/chefs/lauren-tan/). Splitting them six ways and numbering them was Barnaby Robson, in [On pstack](https://barnabyrobson.org/on-pstack/). Both are in [Chefs I admire](/chefs/).

## 1. The Michelin kitchen

A Michelin kitchen turns out a factory's volume, and every plate still has craft in it. As the kitchen grows, the chef cooks less and organises more, and the chef's name stays on every plate.

With agents, you're the chef. You set the intent and the standard, and the result is yours. The executive chef is a coordinator agent that hands out the work and watches over it, and never cooks. The cooks are sub-agents that write, run and check the code. Their knives are skills, small CLIs and verification tools. The kitchen's layout and prep are the codebase, its types and its lint rules. And tasting is sampling the work once it's merged.

So your job moves from cooking to setting up stations: the tools, rules and codebase that guide each cook. A chef's career runs home cook, family in the kitchen, head chef, restaurant group, and you can't skip a stage.

## 2. The trust ladder

The more you trust your agents, the bigger the order you give them and the more cooks you run at once. They earn that trust with evidence. Lauren says "[trust to me is really about trust in your own tools](https://www.youtube.com/watch?v=MN9dGgmLyso&t=3693s)."

{% drawing "drawings/pstack/ladder.svg" %}

Each rung is a tool you build that lets the cooks prove their own work.

## 3. Inner and outer loops

The agents work towards "[a snapshot of my intent](https://www.youtube.com/watch?v=MN9dGgmLyso&t=2132s)", and a snapshot goes stale. So there are two loops. The outer one brings in fresh orders. The inner one cooks, tastes and corrects until the dish passes.

{% drawing "drawings/pstack/loops.svg" %}

You stop carrying context to the agents by hand and give them enough to work alone. Related reports go to one project, so each fix happens once. Running both loops with nobody watching is [automatic mode](/pstack/automatic-mode/).

## 4. The gardener

"[every team needs a gardener](https://x.com/poteto/status/2090546476464451907). someone quietly watching the stream of PRs flowing into your codebase, noticing the smells". And "every weed you pull becomes a rule, so it can't grow back."

The gardener doesn't fix the smells. It queues them, groups them by cause, samples merged work, and changes the garden bed when several agents take the same shortcut. Each correction goes [as high as it can](https://x.com/poteto/status/2089067865098113024): the architecture or the data structures first, then a lint rule or a test, then a skill or a rule. A human reading the code comes last ("ngmi"). jstack calls this role [the sous chef](/jstack/sous-chef/).

## 5. Hands and eyes

Give an agent hands and eyes and it runs the app, uses it the way a person would, debugs it and takes traces. It keeps going without you in the middle. "[The most critical skill to have in your toolbox is a high quality verification skill.](https://x.com/poteto/status/2094457600259842065)"

So build that skill first, sharpen it every day, and give it a map of every feature and how to get to it.

## 6. Measure a hundred times, cut once

That's her heading, in [Part 2 of her guide](https://x.com/poteto/status/2097732320606507506). Once agents can check their own work, the question becomes what to build: "I do plan, but I do so through code."

Before any code, the agent says the problem back in its own words. Then you plan with code: two or three prototypes behind a switcher, each one driven and measured, and a written plan only once the design settles. Never take the first design.
