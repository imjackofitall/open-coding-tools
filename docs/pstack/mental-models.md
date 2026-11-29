---
title: Lauren's mental models
nav: Mental models
summary: Six pictures behind pstack, as Barnaby Robson drew them from Lauren Tan's essays and interview. jstack takes its vocabulary from them.
order: 1
---

The numbering and the six-way split are Barnaby Robson's synthesis in [On pstack](https://barnabyrobson.org/on-pstack/); the pictures and the quoted words are Lauren's.

## 1. The Michelin kitchen

A factory suggests volume. A Michelin kitchen keeps the volume and adds craft. As the kitchen grows, the chef cooks less and organises more, and the chef's name stays on every plate.

| In the kitchen | With agents |
|---|---|
| Chef | you: set the intent and the standard, and own the result |
| Executive chef | a coordinator agent that delegates and supervises, and cooks nothing |
| Cooks | sub-agents that write, run and check the code |
| Knives and a garlic press | skills, small CLIs and verification tools |
| Kitchen layout and prep | the codebase, its types and its lint rules |
| Orders from the floor | bug reports and requests from chat, email and the tracker |
| Tasting | sampling merged work |
| The chef's own knives | each engineer's personal skills |

A cook's career has four stages, each needing the one before: the home cook who does everything; a family in the kitchen with more hands and no system; the head chef who builds the environment; the restaurant group, where each kitchen runs without the chef and the chef visits to taste.

## 2. The trust ladder

The more you trust your agents, the larger the order and the more cooks at once. Trust is earned with evidence, and "trust to me is really about trust in your own tools."

```mermaid
flowchart TB
  A[Micromanage one agent] --> B[See you are the bottleneck]
  B --> C[Verification: hands and eyes]
  C --> D[A prepared environment]
  D --> E[Agents merge their own code]
```

Low on the ladder, people get stuck: micromanaging leaves no time to sharpen knives. And the top rungs depend on how far the work can be verified.

## 3. Inner and outer loops

The agents work toward "a snapshot of my intent", and the snapshot goes stale. The outer loop brings in fresh orders; the inner loop cooks, tastes and corrects until the dish passes.

```mermaid
flowchart TB
  O[Outer loop: fresh orders] --> P[A project's coordinator]
  P --> I[Inner loop: implement, run, correct]
  I --> E[Evidence to the chef]
  E --> O
```

Related reports go to one project, so one coordinator sees the shared cause and each fix happens once.

## 4. The gardener

"Every team needs a gardener." Watch the stream of work, queue the smells without fixing them, group them by cause, sample merged work, then change the bed so the weed cannot return. The order of value: fix it in the architecture or the data structures; else a lint rule or a test; else a skill or a rule. A human reading the diff is last. jstack keeps the role and gives it a kitchen name: [the sous chef](/jstack/sous-chef/).

## 5. Hands, eyes and a map

Verification is "the single most important skill": the agent runs the app, uses it as a person would, debugs it and takes traces. Three parts: a verification skill that launches and drives the real app; a small CLI with named commands such as `doctor`, `snapshot`, `screenshot` and `send`; and a Feature Map, a searchable map of every feature and how to drive it. For orderings tests cannot reach, a formal verification skill and `statechart` check every reachable state and draw the result.

## 6. Measure a hundred times, cut once

Draw out understanding first: restate the problem in your own words, then `how`, `why` and `teach`, and `recall` past transcripts. Then plan with code: the README before the code, two or three prototypes behind a switcher, `architect` across model families, and a multi-phase plan only after the design settles. "I do plan, but I do so through code."
