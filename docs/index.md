---
title: Michelin kitchens for coding agents
nav: Start here
section: home
summary: My take on Lauren Tan's pstack, mixed with a lot of other references, built into a stack that works for me. It is not meant to be used on its own. Read it as inspiration for adjusting your own kitchen to your own work.
swipe: kitchens
order: 0
---

<aside class="callout heads-up">

**Not to be used by itself.** This is one person's kitchen, written down. Copying it whole will give you rules shaped by my repos, my machines and my mistakes, not yours.

</aside>

## What this is

This site is how I run coding agents. It starts from [Lauren Tan's pstack](/pstack/), the skills she built to ship thousands of changes a month, and her picture of engineering with agents as running a Michelin kitchen. I took her words and her patterns, and mixed in other work I trust:

- Birgitta Böckeler's [*Harness Engineering*](https://martinfowler.com/articles/harness-engineering.html): an agent is a model plus a harness, and the harness is the part you own.
- Jake Van Clief and David McDermott's [*Interpretable Context Methodology*](https://arxiv.org/abs/2603.16021): plain folders and readable Markdown over hidden state.
- [Bend 2](https://bend2.dev/learn/types-as-specifications/) laws for the rules every part of an app must keep, and TLA+ with pstack's `statechart` for the states it moves through.
- What my own agent sessions showed: about fifty Claude Code and omp sessions across two repos, mined for the corrections I gave more than once.

The result is **jstack**: an interface every repo's kitchen is built from, with my own two kitchens as examples. It fits how I work: one developer, Apple hardware, private repos, no paid services beyond GitHub Pro, and a strong dislike of being the meat proxy between my tools.

<aside class="callout idea" aria-label="Why I adjust Lauren's work">

**Why I adjust Lauren's work.** I work on a much smaller scale and budget than her team. pstack assumes cloud agents with their own computers, several model families per role, and swarms of verifiers on every pull request. I have one person, a few Macs and GitHub Pro. So jstack keeps her ideas and changes the machinery: my own machines instead of the cloud, a few verification lanes instead of a swarm, and nothing that costs money without my say-so.

</aside>

## How to use it

Use it as inspiration for your own kitchen, not as a kit.

1. Start from [pstack](/pstack/) itself, and from your own past sessions: what did you correct twice?
2. Read [jstack's interface](/jstack/interface/) as one answer to "what does every kitchen need", then keep the parts that match your work and drop the rest.
3. Look at [where cooking happens](/jstack/where-to-cook/) before you copy any CI or sandbox rule: those choices depend most on your money, your machines and your team.
4. Name your own kitchen's knives after your own commands. The words matter less than having one name for each thing; the [glossary](/glossary/) shows mine.

<div class="cards">
  <a class="card sk" href="/pstack/"><strong>pstack</strong><span>Lauren Tan's skills, playbooks and principles, and the mental models behind them.</span></a>
  <a class="card sk" href="/jstack/"><strong>jstack</strong><span>The abstract kitchen: the interface every kitchen builds from. The source of truth.</span></a>
  <a class="card sk" href="/kitchens/"><strong>Kitchens</strong><span>mstack and psstack: two example kitchens built from jstack.</span></a>
  <a class="card sk" href="/glossary/"><strong>Glossary</strong><span>Every term on this site, filterable by where it comes from, with its kitchen word and synonyms.</span></a>
</div>

## How the three fit

Built up one step at a time. pstack came first:

```mermaid
flowchart TB
  P[pstack: Lauren's kitchen] -->|her words and patterns| J[jstack: the interface]
```

Then each repo's kitchen is built from jstack:

```mermaid
flowchart TB
  P[pstack: Lauren's kitchen] -->|her words and patterns| J[jstack: the interface]
  J --> M[mstack]
  J --> S[psstack]
```

Then the kitchens feed back what they sharpen:

```mermaid
flowchart TB
  P[pstack: Lauren's kitchen] -->|her words and patterns| J[jstack: the interface]
  J --> M[mstack]
  J --> S[psstack]
  M -->|sharpened knives| J
  S -->|sharpened knives| J
```

## The idea in one table

| | |
|---|---|
| The chef | you: set the intent and the standard, taste, own the result |
| The executive chef | a coordinator agent that splits the order and checks plates, and cooks nothing |
| The cooks | agents at their own stations, one slice each |
| The knives | skills and small CLIs with fixed names |
| Tasting | verification lanes, the kitchen display, and the chef's sample of finished work |
| The sous chef | every repeated mistake becomes a rule in the kitchen |

## Reading this site

Written for people first. Every page's Markdown is published next to it for agents (the link at the foot of each page), and [`/llms.txt`](/llms.txt) lists every page with its summary. Diagrams are drawn at build time by Pele, the Mermaid renderer pstack's `statechart` uses; statecharts are generated from TLA+ models that TLC checked. The site loads nothing from the internet and sends nothing anywhere.

The older planning and review skills this repo used to hold are deprecated and archived in `archive/`.
