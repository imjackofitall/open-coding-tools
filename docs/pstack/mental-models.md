---
title: Lauren's mental models
nav: Mental models
summary: The six pictures behind pstack, as Barnaby Robson drew them out of Lauren Tan's essays and interview, and the reason this whole site talks about chefs, cooks and knives.
order: 2
---

This whole site talks about chefs, cooks and knives because of six pictures. They're [Lauren's](/chefs/lauren-tan/), and so are the quoted words. Barnaby Robson pulled them out of her essays and an interview, and split them six ways in [On pstack](https://barnabyrobson.org/on-pstack/). Read in order, they tell one story: how a cook becomes a chef who hardly cooks at all.

## The Michelin kitchen

It starts in a kitchen. A Michelin kitchen turns out a factory's volume, and every plate still has craft in it. As it grows, the chef cooks less and organises more, and the chef's name stays on every plate.

With agents, you're the chef. You set the intent and the standard, and the result is yours. The executive chef hands out the work, watches over it and never cooks. The cooks write, run and check the code, and their knives are skills and small tools. The codebase, its types and its lint rules are the kitchen's layout and prep. Tasting is sampling the work once it's merged.

So your job moves from cooking to setting up stations. There's a career path, same as in a real kitchen: home cook, family in the kitchen, head chef, restaurant group. You can't skip a stage.

## The trust ladder

How do you go up a stage? You trust your cooks more. More trust means bigger orders and more cooks at once, and they earn it with evidence. Lauren puts it as "[trust to me is really about trust in your own tools](https://www.youtube.com/watch?v=MN9dGgmLyso&t=3693s)."

{% drawing "drawings/pstack/ladder.svg" %}

Every rung is a tool you built so the cooks can prove their own work. That's the whole climb.

## Two loops

Near the top, you can stop standing over them. There's a catch, though. What they're cooking towards is "[a snapshot of my intent](https://www.youtube.com/watch?v=MN9dGgmLyso&t=2132s)", and snapshots go stale. So the work runs in two loops. The outer one brings in fresh orders. The inner one cooks, tastes and corrects until the dish passes.

{% drawing "drawings/pstack/loops.svg" %}

You stop carrying context to the agents by hand and give them enough to work alone. Related reports go to one project, so each fix happens once. Run both loops with nobody watching and you've got [automatic mode](/pstack/automatic-mode/).

## The gardener

But if nobody's watching, who notices when something starts to smell? "[every team needs a gardener](https://x.com/poteto/status/2090546476464451907). someone quietly watching the stream of PRs flowing into your codebase, noticing the smells". And "every weed you pull becomes a rule, so it can't grow back."

The gardener doesn't fix the smells itself. It queues them, groups them by cause and samples merged work. When several agents take the same shortcut, it changes the garden bed. Each fix goes [as high up as it can](https://x.com/poteto/status/2089067865098113024): the architecture or the data structures first, then a lint rule or a test, then a skill or a rule. A human reading the code comes last ("ngmi"). In jstack the gardener is [the sous chef](/jstack/sous-chef/).

## Hands and eyes

None of it works if the cooks can't see. "[The most critical skill to have in your toolbox is a high quality verification skill.](https://x.com/poteto/status/2094457600259842065)" Give an agent hands and eyes and it runs the app, uses it the way a person would, debugs it and takes traces. It keeps going without you in the middle.

So you build that skill first, sharpen it every day, and give it a map of every feature and how to get to it.

## Measure a hundred times, cut once

Which leaves the chef one job the cooks can't take. Once agents can check their own work, the hard question is what to build. That's the heading of [Part 2 of her guide](https://x.com/poteto/status/2097732320606507506), and her answer sounds odd at first: "I do plan, but I do so through code."

Before any code, the agent says the problem back in its own words. Then you plan with code: two or three prototypes behind a switcher, each one driven and measured, and a written plan only once the design settles. Never take the first design.
