---
title: Drawing rules
nav: "House style: drawing rules"
summary: The house style for pictures here and in every kitchen built from jstack. Six rules for showing state, after Lauren Tan's, then how this site draws.
order: 12
---

House style, for anyone drawing for these docs or a kitchen's display. You don't need it to use jstack.

## The rules

1. **Generated wherever it can drift.** Architecture comes from the code or `kitchen.config`, numbers from measurements, and a drifted picture fails the check. Rules behind behaviour are [Bend 2 laws](/jstack/decisions/formal-tool/), proved, not drawn.
2. **In the reader's words.** A state is what the reader sees, "Lease reclaimed, A quiet". No variable or function names.
3. **Broken states are red,** with the shortest path to them in plain words. A check you've never seen fail proves nothing.
4. **Small.** About 20 arrows at most. A summary has six boxes or fewer, eight words a box, and something connecting them.
5. **Built up, not dumped.** Three or more moving parts get a short series, each drawing adding one part, like [the overview](/jstack/#the-kitchen-at-a-glance).
6. **The right picture for the fact.** A drawing for how things connect, a chart for numbers, a screenshot for a screen. Never an invented number.

## How this site draws

How things connect is drawn by hand as a small scene from the kitchen. The chef's order is a ticket on a rail, jstack is a knife block, a kitchen is a stove or a little restaurant. Each is an SVG in `docs/drawings/<page>/`, written into the page at build time:

```text
{% raw %}{% drawing "drawings/jstack/pass.svg", "A caption, if the page needs one", 2 %}{% endraw %}
```

The number is the step in a series. A part between `<!--from 2-->` and `<!--/from-->` appears from step 2 and is marked new there; one between `<!--only 2-->` and `<!--/only-->` appears in step 2 alone.

Every colour is a class from `packages/design/css/components.css`, so light and dark come free, and the words are real text. Each role keeps its colour on every page, listed in `docs/colours.json`: the chef blue, whoever directs purple, whoever does the work tan, verification teal, skills, rules, gates and jstack pink, machinery plain paper. A label always names the thing, so colour never carries the meaning alone.

{% drawing "drawings/jstack/cast.svg" %}

Chipolata, the kitchen's dog, keeps fixed Sketchbook colours, so its black coat stays black on dark paper. Its poses live in `jstack/mascot/`.

Numbers are Mermaid `xychart-beta` blocks, drawn to SVG at build time by Pele, so no page needs a script. Every chart has an `accTitle` and an `accDescr` with its values. Pele 1.9 ignores a chart's own palette, so every bar is teal.

Tables: the first column is the key you scan, headers three words or fewer, a cell 25 words at most and no commands. A connection is a diagram; a value someone looks up is a table.
