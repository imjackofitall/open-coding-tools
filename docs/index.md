---
title: Michelin kitchens for coding agents
nav: Start here
section: home
summary: My take on Lauren Tan's pstack, mixed with a lot of other references into a stack that works for me. Not meant to be used on its own. Read it as inspiration for your own kitchen.
swipe: kitchens
order: 0
---

I wanted a dozen AI coding agents working on one repo without babysitting each one. What I had were agents that guessed.

In four sessions I had to tell an agent to read the logs, because it had told me where things stood from inference. In another repo the agents shared one checkout, and two renames deleted live working directories. And in the middle of it all was me, carrying results from one tool to the next by hand. I have a strong dislike of being that meat proxy. It felt like herding cats with laser pointers:

{% drawing "drawings/home/cats.svg" %}

This site is how I run them now, written down. The goal is to get from there to here:

{% drawing "drawings/home/zen.svg" %}

<aside class="callout heads-up">

**Not to be used by itself.** It's one person's kitchen. Copy it whole and you get rules shaped by my repos, my machines and my mistakes, not yours.

</aside>

## It starts in Lauren's kitchen

None of this starts with me. It starts with [Lauren Tan's pstack](/pstack/), the skills she built to ship thousands of changes a month, and with her picture of engineering with agents as running a Michelin kitchen. As the kitchen grows, the chef cooks less and organises more.

In that kitchen you're the chef. You set the intent and the standard, and whatever goes out is yours. You don't cook much, though. An order goes to the executive chef, a coordinator agent that never cooks either. It cuts the order into slices and hands each one to a cook, another agent, working at its own station, a separate copy of the repo. Cooks work with knives, the skills and small CLIs they run, and every knife has one fixed name. A finished slice is a plate, and nothing goes anywhere until it's been tasted: by agents that didn't cook it, on the kitchen display, and by you having a taste yourself. When a mistake keeps happening, the sous chef turns it into a rule, so it can't happen again.

## Then I made it smaller

Lauren works at a scale and budget I don't have. pstack assumes cloud agents with computers of their own, several model families per role, and a swarm of verifiers on every pull request. I'm one person with a few Macs, private repos and GitHub Pro, and I pay for nothing beyond that.

So [jstack](/jstack/) keeps her ideas and swaps the machinery. My own machines, not the cloud. A few gates and one reviewing cook, not a swarm of verifiers. Nothing that costs money without my say-so. It's a set of shared files that lets one person run a team of AI coding agents on their own repo, and it's the part of this site you can run.

The rules came from my own sessions. I went back through about fifty Claude Code and omp sessions across two repos, looking for the corrections I'd given more than once. "Read the logs." "Don't make me do it." "Your memories mean nothing." Any correction that showed up in two sessions became a rule, written into config, hooks and scripts. Never agent memory. That last quote is why.

I borrowed from other people whose work I trust, too. From Birgitta Böckeler's [*Harness Engineering*](https://martinfowler.com/articles/harness-engineering.html), the idea that an agent is a model plus a harness, and the harness is the part you own. From Jake Van Clief and David McDermott's [*Interpretable Context Methodology*](https://arxiv.org/abs/2603.16021), plain folders and readable Markdown over hidden state. And the rules every part of an app must keep are written as [Bend 2](https://bend2.dev/learn/types-as-specifications/) laws, which I [picked over TLA+ and Quint](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/decisions/formal-tool.md). The people I learnt the most from are in [Chefs I admire](/chefs/).

## How it all fits

pstack came first. Her words and patterns became jstack:

{% drawing "drawings/home/fit.svg", "", 1 %}

Then each of my repos got a kitchen built from jstack. My two are [mstack and psstack](/kitchens/), and they're where those agents misbehaved:

{% drawing "drawings/home/fit.svg", "", 2 %}

And whatever the kitchens sharpen comes back:

{% drawing "drawings/home/fit.svg", "", 3 %}

## If you want to try it

I wouldn't copy it. You can run it as it is ([start on your repo](/jstack/#start-on-your-repo)), but if I were you I'd start where I did, with pstack and your own old sessions. What did you have to correct twice? Keep what matches your work and bin the rest.

Be most wary of my CI and sandbox rules. Mine were set for my few Macs and my wallet, and they lean hardest on your money, your machines and your team. [Where cooking happens](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md) explains them, if you want to take any.

And name your knives after your own commands, not mine. Having one name for each thing matters more than which name. Mine are in the [glossary](/glossary/).

<div class="cards">
  <a class="card sk" href="/pstack/"><strong>pstack</strong><span>Lauren Tan's skills, playbooks and principles, and the mental models behind them.</span></a>
  <a class="card sk" href="/jstack/"><strong>jstack</strong><span>Shared files that let one person run a team of coding agents on their own repo.</span></a>
  <a class="card sk" href="/chipolata/"><strong>Chipolata</strong><span>A local coding assistant with scoped edits, authorised checks and resumable sessions.</span></a>
  <a class="card sk" href="/kitchens/"><strong>Kitchens</strong><span>mstack and psstack, my two kitchens built from jstack, and what went wrong in each.</span></a>
  <a class="card sk" href="/glossary/"><strong>Glossary</strong><span>Every term on this site, filterable by where it comes from, with its kitchen word and synonyms.</span></a>
</div>

The pictures are drawn by hand. The site loads nothing from the internet and sends nothing anywhere.
