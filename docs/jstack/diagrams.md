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
| Flow and structure | a `mermaid` block in the page | Pele, at build time |
| Numbers | an `xychart-beta` block with measured values | Pele, at build time |

Pele is the Mermaid renderer pstack's statechart skill uses. It draws SVG at build time, so a page needs no script to show a picture. A diagram wider than the text column is laid out again to fit; one that still does not fit is drawn at no less than 80% of full size and scrolls sideways, so its words stay readable. A statechart that big breaks rule 4: split it.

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
