# Drawing rules

House style for every picture on the docs site and in a kitchen's display, after Lauren Tan's rules for showing state. Read it before you draw. Nobody needs it to use jstack, so it lives here, beside the code, not on the site.

## The rules

1. **Generated wherever it can drift.** Architecture comes from the code or `kitchen.config`, numbers from measurements, and a drifted picture fails the check. Rules behind behaviour are [Bend 2 laws](../decisions/formal-tool.md), proved, not drawn.
2. **In the reader's words.** A state is what the reader sees, "Lease reclaimed, A quiet". No variable or function names.
3. **Broken states are red,** with the shortest path to them in plain words. A check you've never seen fail proves nothing.
4. **Small.** About 20 arrows at most. A summary has six boxes or fewer, eight words a box, and something connecting them.
5. **Built up, not dumped.** Three or more moving parts get a short series, each drawing adding one part, like the kitchen map on [the overview](../../docs/jstack/index.md).
6. **The right picture for the fact.** A drawing for how things connect, a chart for numbers, a screenshot for a screen. Never an invented number.

## How this site draws

How things connect is drawn by hand as a small scene from the kitchen. The chef's spec is a ticket on a rail, jstack is a knife block, a kitchen is a stove or a little restaurant. Each is an SVG in `docs/drawings/<page>/`, written into the page at build time:

```text
{% drawing "drawings/jstack/pass.svg", "A caption, if the page needs one", 2 %}
```

The number is the step in a series. A part between `<!--from 2-->` and `<!--/from-->` appears from step 2 and is marked new there; one between `<!--only 2-->` and `<!--/only-->` appears in step 2 alone.

Every colour is a class from `packages/design/css/components.css`, so light and dark come free, and the words are real text. Each role keeps its colour on every page, listed in `docs/colours.json`: the chef blue, whoever directs purple, whoever does the work tan, verification teal, skills, rules, gates and jstack pink, machinery plain paper. A label always names the thing, so colour never carries the meaning alone.

![The cast: the chef in blue, the executive chef in purple, a cook in tan, a check in teal, a knife in pink](../../docs/drawings/jstack/cast.svg)

| Role | Colour | For | Drawn as |
|---|---|---|---|
| `chef` | blue | a person, and what they ask or get | the chef in a blue jacket |
| `coord` | purple | who directs: the executive chef, an orchestrator, the router, a merge | the executive chef with a clipboard |
| `upstream` | purple | pstack, on the repo maps | Lauren's cookbook |
| `cook` | tan | who does the work: cooks, agents, a kitchen | a cook at a stove, a stove, a little restaurant |
| `check` | teal | verification: gates, reviews, checks, CI, the kitchen display | a tasting spoon and a tick |
| `knife` | pink | skills, rules, hooks, gates, playbooks, and jstack itself | a knife, the knife block |
| none | paper | machinery, files and outputs | pots, pans, tickets, plates under a cloche |

Chipolata, the kitchen's dog, is the one exception. The dog keeps fixed colours, every one a Sketchbook token, so its black coat never turns light on dark paper; a thin paper edge holds it off a dark page instead. Its poses are drawn and kept in `jstack/mascot/`, by the rules in its README, and the site serves them from there, never from a copy.

Numbers are Mermaid `xychart-beta` blocks, drawn to SVG at build time by Pele, the Mermaid renderer pstack's statechart skill uses, so no page needs a script. Pele reads Mermaid 12.1 syntax with its own layout: no ELK, no Mermaid themes. Every chart has an `accTitle` and an `accDescr` with its values, and goes `horizontal` with bars sorted largest first when the labels are long. Pele 1.9 ignores a chart's own `plotColorPalette`, so every bar takes the theme's teal, from the `--pele-*` variables in `packages/design/css/components.css`.

A diagram wider than the text column is laid out again to fit. One that still doesn't fit is drawn at no less than 80% of full size and scrolls sideways, so its words stay readable; a picture of states that big breaks rule 4, so split it. On a phone every picture shrinks to the screen's width instead.

Tables: the first column is the key you scan. Headers are three words or fewer, with no asides in brackets. Every table has a header row; text is left-aligned and only a column of plain numbers is right-aligned. A cell is at most about 25 words, with no commands. Past about 12 rows, or when a cell needs more than two sentences, split it. A `#` column is a numbered list. A connection is a diagram; a value someone looks up is a table.
