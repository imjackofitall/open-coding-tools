---
title: Michelin kitchens for coding agents
nav: Start here
section: home
summary: My take on Lauren Tan's pstack, mixed with a lot of other references into a stack that works for me. Not meant to be used on its own. Read it as inspiration for your own kitchen.
swipe: kitchens
order: 0
---

<aside class="callout heads-up">

**Not to be used by itself.** This is one person's kitchen, written down. Copying it whole gives you rules shaped by my repos, my machines and my mistakes, not yours.

</aside>

## What this is

This site is how I run coding agents. It starts from [Lauren Tan's pstack](/pstack/), the skills she built to ship thousands of changes a month, and her picture of engineering with agents as running a Michelin kitchen. I took her words and patterns and mixed in other work I trust:

- Birgitta Böckeler's [*Harness Engineering*](https://martinfowler.com/articles/harness-engineering.html): an agent is a model plus a harness, and the harness is the part you own.
- Jake Van Clief and David McDermott's [*Interpretable Context Methodology*](https://arxiv.org/abs/2603.16021): plain folders and readable Markdown over hidden state.
- [Bend 2](https://bend2.dev/learn/types-as-specifications/) laws for the rules every part of an app must keep, [chosen over TLA+ and Quint](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/decisions/formal-tool.md).
- My own agent sessions: about fifty Claude Code and omp sessions across two repos, mined for the corrections I gave more than once.

**jstack** is the part of this site you can run: a set of shared files that lets one person run a team of AI coding agents on their own repo. A coordinator agent proposes the work and splits it, worker agents each cook one piece, and other agents taste every piece before it reaches main. My own two kitchens are the examples. It fits how I work: one developer, Apple hardware, private repos, no paid services beyond GitHub Pro, and a strong dislike of being the meat proxy, the person carrying results between tools by hand.

<aside class="callout idea" aria-label="Why I adjust Lauren's work">

**Why I adjust Lauren's work.** I work on a much smaller scale and budget than her team. pstack assumes cloud agents with their own computers, several model families per role, and swarms of verifiers on every pull request. I have one person, a few Macs and GitHub Pro. So jstack keeps her ideas and changes the machinery: my own machines instead of the cloud, a few tastings instead of a swarm, and nothing that costs money without my say-so.

</aside>

## How to use it

As inspiration, not a kit. Both are true of jstack: it's my kitchen, shaped by my work, and it's also built so you can try it. If you want to, [start on your repo](/jstack/#start-on-your-repo). Either way:

1. Start from [pstack](/pstack/), and from your own past sessions: what did you correct twice?
2. Read [what jstack is](/jstack/), then keep what matches your work and drop the rest. [The interface reference](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md), on GitHub, lists every part when you build a kitchen.
3. Look at [where cooking happens](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md) before you copy any CI or sandbox rule: those choices depend most on your money, your machines and your team.
4. Name your kitchen's knives after your own commands. The words matter less than having one name for each thing. The [glossary](/glossary/) shows mine.

<div class="cards">
  <a class="card sk" href="/pstack/"><strong>pstack</strong><span>Lauren Tan's skills, playbooks and principles, and the mental models behind them.</span></a>
  <a class="card sk" href="/jstack/"><strong>jstack</strong><span>Shared files that let one person run a team of coding agents on their own repo.</span></a>
  <a class="card sk" href="/kitchens/"><strong>Kitchens</strong><span>mstack and psstack: two example kitchens built from jstack.</span></a>
  <a class="card sk" href="/glossary/"><strong>Glossary</strong><span>Every term on this site, filterable by where it comes from, with its kitchen word and synonyms.</span></a>
</div>

## How the three fit

pstack came first:

{% drawing "drawings/home/fit.svg", "", 1 %}

Then each repo's kitchen is built from jstack:

{% drawing "drawings/home/fit.svg", "", 2 %}

Then the kitchens feed back what they sharpen:

{% drawing "drawings/home/fit.svg", "", 3 %}

## The idea in one table

| In the kitchen | Is |
|---|---|
| The chef | you: set the intent and the standard, taste, own the result |
| The executive chef | a coordinator agent that splits the order and checks plates, and cooks nothing |
| The cooks | agents at their own stations, one slice each |
| The knives | skills and small CLIs with fixed names |
| Tasting | checks by agents that didn't cook it, the kitchen display, and the chef's sample of finished work |
| The sous chef | every repeated mistake becomes a rule in the kitchen |

## Reading this site

Written for people first. Every page's Markdown is published next to it for agents (the link at the foot of each page), and [`/llms.txt`](/llms.txt) lists every page with its summary. Pictures of how things connect are drawn by hand. Charts are drawn at build time by Pele, the Mermaid renderer pstack's `statechart` uses. The site loads nothing from the internet and sends nothing anywhere.

The planning and review skills this repo used to hold are deprecated and archived in `archive/`.
