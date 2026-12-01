---
title: Michelin kitchens for coding agents
nav: Start here
section: home
summary: My take on Lauren Tan's pstack, mixed with a lot of other references into a stack that works for me. Not meant to be used on its own. Read it as inspiration for your own kitchen.
swipe: kitchens
order: 0
---

I wanted a dozen AI coding agents working on one repo without babysitting each one. I also have a strong dislike of being the meat proxy, the person carrying results between tools by hand. This site is how I run them, written down.

None of it starts with me. It starts from [Lauren Tan's pstack](/pstack/), the skills she built to ship thousands of changes a month, and her picture of engineering with agents as running a Michelin kitchen. As the kitchen grows, the chef cooks less and organises more. Your work moves from cooking to setting up the stations.

<aside class="callout heads-up">

**Not to be used by itself.** This is one person's kitchen, written down. Copying it whole gives you rules shaped by my repos, my machines and my mistakes, not yours.

</aside>

## The kitchen, in one go

You're the chef. You set the intent and the standard, you taste, and you own the result. The executive chef is a coordinator agent that splits the order and checks the plates. It cooks nothing. The cooks are agents at their own stations, one slice each. The knives are skills and small CLIs with fixed names.

Tasting is checks by agents that didn't cook the plate, the kitchen display, and your own sample of finished work. And the sous chef turns every repeated mistake into a rule in the kitchen, so it can't happen again.

## What I mixed in

I took Lauren's words and patterns and mixed in other work I trust. Birgitta Böckeler's [*Harness Engineering*](https://martinfowler.com/articles/harness-engineering.html) says an agent is a model plus a harness, and the harness is the part you own. Jake Van Clief and David McDermott's [*Interpretable Context Methodology*](https://arxiv.org/abs/2603.16021) picks plain folders and readable Markdown over hidden state. [Bend 2](https://bend2.dev/learn/types-as-specifications/) laws hold the rules every part of an app must keep, and I [chose it over TLA+ and Quint](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/decisions/formal-tool.md).

Then I went back through my own agent sessions: about fifty Claude Code and omp sessions across two repos, mined for the corrections I gave more than once. "Read the logs." "Don't make me do it." "Your memories mean nothing." A correction that showed up in two sessions became a rule, in config, hooks and scripts, never agent memory.

The people I learned the most from have their own pages in [Chefs I admire](/chefs/). Lauren is first.

## Made for one person

jstack is the part of this site you can run: a set of shared files that lets one person run a team of AI coding agents on their own repo. A coordinator agent proposes the work and splits it, worker agents each cook one piece, and other agents taste every piece before it reaches main. My own two kitchens are the examples.

I work on a much smaller scale and budget than Lauren's team. pstack assumes cloud agents with their own computers, several model families per role, and swarms of verifiers on every pull request. I have one person, a few Macs, private repos and GitHub Pro, and no paid services beyond it. So jstack keeps her ideas and changes the machinery: my own machines instead of the cloud, a few tastings instead of a swarm, and nothing that costs money without my say-so.

## How the three fit

pstack came first:

{% drawing "drawings/home/fit.svg", "", 1 %}

Then each repo's kitchen is built from jstack:

{% drawing "drawings/home/fit.svg", "", 2 %}

Then the kitchens feed back what they sharpen:

{% drawing "drawings/home/fit.svg", "", 3 %}

## If you want to use it

Use it as inspiration, not a kit. It's my kitchen, shaped by my work, but it's also built so you can try it: [start on your repo](/jstack/#start-on-your-repo).

Either way, start from [pstack](/pstack/) and from your own past sessions. What did you correct twice? Read [what jstack is](/jstack/), keep what matches your work and drop the rest. Before you copy any CI or sandbox rule, look at [where cooking happens](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md), because those choices depend most on your money, your machines and your team.

And name your knives after your own commands. The words matter less than having one name for each thing. Mine are in the [glossary](/glossary/), and every part of a kitchen is in [the interface reference](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md) on GitHub.

<div class="cards">
  <a class="card sk" href="/pstack/"><strong>pstack</strong><span>Lauren Tan's skills, playbooks and principles, and the mental models behind them.</span></a>
  <a class="card sk" href="/jstack/"><strong>jstack</strong><span>Shared files that let one person run a team of coding agents on their own repo.</span></a>
  <a class="card sk" href="/kitchens/"><strong>Kitchens</strong><span>mstack and psstack: two example kitchens built from jstack.</span></a>
  <a class="card sk" href="/glossary/"><strong>Glossary</strong><span>Every term on this site, filterable by where it comes from, with its kitchen word and synonyms.</span></a>
</div>

The pictures of how things connect are drawn by hand. Every page has its Markdown beside it for agents, linked at the foot, and [`/llms.txt`](/llms.txt) lists every page with its summary. The site loads nothing from the internet and sends nothing anywhere.
