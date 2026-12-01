---
title: Drawing rules
nav: "House style: drawing rules"
summary: The house style for pictures here and in every kitchen built from jstack. Six rules for showing state, after Lauren Tan's, then how this site draws.
order: 12
---

House style, for anyone drawing for these docs or a kitchen's display. You don't need it to use jstack.

## The rules

1. **Generated wherever it can drift.** Architecture comes from the code or `kitchen.config`, numbers from measurements, and a drifted picture fails the check. No picture claims a check that doesn't run: rules behind behaviour are [Bend 2 laws](/jstack/decisions/formal-tool/), proved, not drawn.
2. **In the reader's words.** A state is what the reader sees, "Lease reclaimed, A quiet". An arrow is what happens. No variable or function names.
3. **Broken states are red,** with the shortest path to them in plain words. A check you've never seen fail proves nothing, so show a rule failing once, without its guard.
4. **Small.** About 20 arrows at most. A summary has six boxes or fewer, eight words a box. No boxes with nothing between them, no status lists.
5. **Built up, not dumped.** Three or more moving parts get a short series, each drawing adding one part, like [the overview](/jstack/#the-kitchen-at-a-glance) and [opening a cook](/jstack/executive-chef/#opening-a-cook).
6. **The right picture for the fact.** A drawing for how things connect, a chart for numbers, a screenshot for a screen. A table isn't a picture. Never an invented number or a screen nobody captured.

## How this site draws

How things connect is drawn by hand as a small scene from the kitchen, so the picture says what the page says before you read a word. The chef's order is a ticket on a rail, jstack is a knife block, a kitchen is a stove or a little restaurant. Each is an SVG in `docs/drawings/<page>/`, written into the page at build time:

```text
{% raw %}{% drawing "drawings/jstack/pass.svg", "A caption, if the page needs one", 2 %}{% endraw %}
```

The number is the step in a series. One file holds every step: a part between `<!--from 2-->` and `<!--/from-->` appears from step 2 and is marked new there, and a part between `<!--only 2-->` and `<!--/only-->` appears in step 2 alone, which is how each step gets its own title and description.

The SVG sits in the page, not an `<img>`, and every colour is a class from `packages/design/css/components.css`, so light and dark come free. The words are real text. Each role keeps its colour on every page and a label always names the thing, so colour never carries the meaning alone. The roles live in `docs/colours.json`: the chef blue, whoever directs purple (pstack too, as Lauren's cookbook), whoever does the work tan, verification teal, skills, rules, gates and jstack itself pink, and machinery plain paper.

{% drawing "drawings/jstack/cast.svg" %}

Chipolata, the kitchen's dog, is the exception: fixed Sketchbook colours, so its black coat stays black on dark paper, held off it by a thin paper edge. Its poses live in `jstack/mascot/`, and the site serves them from there.

Numbers are Mermaid `xychart-beta` blocks, drawn to SVG at build time by Pele, the renderer pstack's statechart skill uses, so no page needs a script. Every chart has an `accTitle` and an `accDescr` with its values, and goes horizontal with bars largest first when the labels are long. Pele 1.9 ignores a chart's own palette, so every bar is the theme's teal, from the `--pele-*` variables. A diagram too wide for the column is laid out again, then drawn at no less than 80% and scrolls; on a phone it shrinks to fit.

Tables: the first column is the key you scan, headers three words or fewer, text left-aligned and only plain numbers right. A cell holds 25 words at most and no commands. Past about 12 rows, split it. A connection is a diagram; a value someone looks up is a table.
