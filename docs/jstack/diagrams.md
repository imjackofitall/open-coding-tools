---
title: Diagrams of state
summary: How jstack shows application and architecture state, following Lauren Tan's rules. Pictures are generated from checked models or from the code, in the reader's words, small, and built up one part at a time.
order: 4
---

## The rules

1. **Drawn from a checked model, never by hand.** Behaviour is a statechart generated from a TLA+ model by pstack's `statechart`, so the picture and the model cannot drift. Pure rules are Bend 2 laws. Architecture is drawn from the code or `kitchen.config`. A drifted picture fails the kitchen's check.
2. **In the reader's words.** A state is what the reader sees: "Lease reclaimed, A quiet". An arrow is what happens: "the executive chef reclaims the lease". No variable or function names.
3. **Broken states are marked.** A state that breaks a rule is red, and the report gives the shortest path to it in plain words. A check you have never seen fail proves nothing, so a model is shown failing once, without its guard.
4. **Small.** A statechart has about 20 arrows or fewer. A summary picture has at most six boxes, with at most eight words each. Never boxes with nothing connecting them, never a status list.
5. **Built up, not dumped.** For three or more moving parts, draw a short series. Each diagram redraws the last and adds one part.
6. **The right picture for the fact.** Mermaid for how things connect, a chart for numbers, a screenshot for a screen. A table is not a picture. Never an invented number, never a screen that was not captured.

## How this site draws

| Kind | Source | Drawn by |
|---|---|---|
| Statechart | a TLA+ spec, a view in the reader's words, a config per chart (`models/`) | pstack's `statechart` with TLC, then Pele |
| Flow and structure | an SVG drawing in `docs/drawings/` | by hand, written into the page at build time |
| Numbers | an `xychart-beta` block with measured values | Pele, at build time |

Pele is the Mermaid renderer pstack's statechart skill uses. It draws SVG at build time, so a page needs no script to show a picture. A diagram wider than the text column is laid out again to fit; one that still does not fit is drawn at no less than 80% of full size and scrolls sideways, so its words stay readable. A statechart that big breaks rule 4: split it.

## Drawing one here

### Drawings

How things connect is drawn by hand: a small scene from the kitchen, so the picture says what the page says before the reader has read a word of it. The chef's order is a ticket on a rail, jstack is a knife block, a kitchen is a stove or a little restaurant. Each drawing is an SVG file in `docs/drawings/<page>/`, written into the page at build time:

```text
{% raw %}{% drawing "drawings/jstack/pass.svg", "A caption, if the page needs one", 2 %}{% endraw %}
```

The step (here 2) is for a series, where each drawing redraws the last and adds one part. One file holds every step: a part between `<!--from 2-->` and `<!--/from-->` appears from step 2 on, and is marked as new in step 2 (a marker swipe on its label and a "new" note); a part between `<!--only 2-->` and `<!--/only-->` appears in step 2 alone, which is how each step gets its own title and description.

The SVG sits in the page itself, not in an `<img>`, so the scheme colours it. Every colour is a class from `packages/design/css/components.css` (`f-chef`, `ln`, `lbl` and the rest), never a colour of its own, so light and dark come free. The words in a drawing are real text, in the page's own words. Each role keeps its colour on every page, and a label always names the thing, so neither the picture nor the colour carries the meaning alone. The roles live in `docs/colours.json`.

{% drawing "drawings/jstack/cast.svg" %}

| Role | Colour | For | Drawn as |
|---|---|---|---|
| `chef` | blue | a person, and what they ask or get | the chef in a blue jacket |
| `coord` | purple | who directs: the executive chef, an orchestrator, the router, a merge | the executive chef with a clipboard |
| `upstream` | purple | pstack, on the repo maps | Lauren's cookbook |
| `cook` | tan | who does the work: cooks, agents, a kitchen | a cook at a stove, a stove, a little restaurant |
| `check` | teal | verification: lanes, checks, CI, the kitchen display | a lane with a tasting spoon and a tick |
| `knife` | pink | skills, rules, hooks, gates, playbooks, and jstack itself | a knife, the knife block |
| none | paper | machinery, files and outputs | pots, pans, tickets, plates under a cloche |

Statecharts are drawn from models, not by hand: they pick colours by name in their `view.mjs`, with the same meanings, plus orange for recovery and red for a broken rule.

### Mermaid, as Pele reads it

Bar charts, and any flowchart not drawn yet, are Mermaid blocks. Pele reads Mermaid 12.1 syntax with its own layout: no ELK, no Mermaid themes.

```text
flowchart TB                        TB for a chain of four or more; LR only for three short nodes
  accTitle: Short title             every diagram needs one; charts also get accDescr with their values
  C@{ icon: "oct:hat", form: "rounded", label: "The chef", h: 64 }        one tile per line
  E@{ icon: "oct:clipboard", form: "rounded", label: "Executive chef", h: 64 }
  C -->|the order| E                then the edges
  E -.->|comes back| C              dotted: an edge that returns
  E --> A & B                       fan out; A & B --> D fans in
  class C chef                      then the roles (a role cannot follow @{ } on its line)
  class A,B new
```

- Colour with a class and nothing else. `classDef`, `style` and `linkStyle` colours are fixed and ignore the scheme and dark mode. Pele 1.9 also ignores a chart's own `plotColorPalette`, so every bar takes the theme's teal.
- Labels: a box at most five words, an edge at most four.
- Charts with long labels go `xychart-beta horizontal`, with bars sorted largest first.
- The theme is in `packages/design/css/components.css`: `--pele-*` variables set from the scheme's tokens, so light and dark come free.

### Tables

- The first column is the key the reader scans. Headers are three words or fewer, with no asides in brackets.
- Every table has a header row. Text is left-aligned; only a column of plain numbers is right-aligned (`---:`).
- A cell is at most about 25 words, with no commands in it. Past about 12 rows, or when a cell needs more than two sentences, split the table into sections or a list.
- A `#` column is a numbered list. A connection is a diagram; a value someone looks up is a table.

## Splitting a statechart

A model too big for one small chart is told in scenes. Each scene is a config of the same TLA+ spec: its own `INIT` and `NEXT`, made of the spec's own actions, so a scene cannot say anything the model does not. One view gives every scene the same words, so a state keeps its name from one chart to the next. Every scene is checked against the same rules, and the whole model is checked too, so a break that only shows across scenes still fails.

```text
models/station/
  Station.tla         the spec, with the scenes' INIT and NEXT beside Spec
  view.mjs            the reader's words, shared by every scene
  OneCook.cfg         INIT Init       NEXT OneCookNext
  ReclaimNoCheck.cfg  INIT Init       NEXT ReclaimNext   CheckLease = FALSE
  Reclaim.cfg         INIT Init       NEXT ReclaimNext   CheckLease = TRUE
  Replace.cfg         INIT Reclaimed  NEXT Next          CheckLease = TRUE
  Station.cfg         the whole model, checked, not shown
```

[Executive chef and cooks](/jstack/executive-chef/#a-station-when-a-cook-goes-quiet) shows the result, and is this site's example of rule 5: one cook; then the executive chef reclaims the lease, first without the guard so the break shows once; then with it; then a fresh cook takes over. [Automatic mode](/pstack/automatic-mode/#a-pr-under-autopilot-full) splits pstack's autopilot the same way.
