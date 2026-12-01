---
title: jstack
nav: Overview
summary: jstack lets one person run a team of AI coding agents on their own repo, run like a restaurant kitchen. You're the chef. Agents propose the work, cook it and taste it, and what can't be undone waits for you.
order: 0
dog: false
---

I wanted a dozen AI coding agents working on one repo without babysitting each one. jstack is how I do it: shared files you copy into your repo, and these pages, which define them as an interface so any repo can build the same thing.

It's built from Lauren Tan's [pstack](/pstack/), and I kept her restaurant kitchen. You're the chef. The coordinator agent is the executive chef: it runs the kitchen and cooks nothing. The worker agents are cooks, each cooking one piece. Why I built it: [About](/about/).

jstack isn't an agent harness, which turns a model into one agent (Claude Code, Codex, omp), or an orchestrator, which opens many agents and shows them to you (nodeterm, Grok Bot). It sits on top of both and works with any of them: [the two programs underneath](/jstack/orchestrator/).

{% drawing "../jstack/mascot/svg/sitting.svg", "Chipolata, the kitchen's sausage dog, waits under the pass: the counter where cooks hand in their finished work." %}

## The kitchen at a glance

Service starts at the board. Each piece of work is a card, one Markdown file under `.plans/`, in one of five lanes: Ideas, Ready, Doing, Review and Done.

{% drawing "drawings/jstack/kitchen-map.svg", "", 1 %}

You tell the executive chef what you want. It comes back with a card in Ideas: the words, a priority, its estimate of the size, and five researched checks. You approve, reject or edit each check, then approve the card into Ready. Only you can, and then the words are yours.

A Ready card is an order. The executive chef splits it into slices that can each land on their own, and opens one cook per slice with a brief whose first line is: read `worker.md`, the kitchen rules. Beside it sits `craft.md`, how good code looks.

{% drawing "drawings/jstack/kitchen-map.svg", "", 2 %}

Each cook works at its own station: a git worktree at `.stations/<slice>` on the branch `slice/<slice>`, held by a lease it checks before every edit. If a cook goes quiet, the executive chef takes the lease back and puts a fresh cook there. Two cooks never edit the same files.

A finished cook hands its plate in at the pass, its commits and a written reply, and retires. One that retires without a plate is the fault to catch.

{% drawing "drawings/jstack/pass.svg", "", 1 %}

Agents that didn't cook it taste every plate: the gates, the app's invariants, live use of the app, and a review. Each says PASS, ISSUES or BLOCKED.

{% drawing "drawings/jstack/pass.svg", "", 2 %}

The executive chef lands what passes on main, one slice at a time, and pushes. The cooks claim the card's checks with evidence, each change its own commit, and hand it back to you in Review. You mark it Done.

{% drawing "drawings/jstack/pass.svg", "", 3 %}

Faults go to the sous chef, who changes the kitchen so they can't come back: [how the kitchen learns](/jstack/sous-chef/).

{% drawing "drawings/jstack/kitchen-map.svg", "", 3 %}

## Who decides what

Agents make every choice that can be undone, say what and why, and get on with it. You keep releases, deploys, anything that costs money, and Done. You never size work: the agent does, and you can change it.

{% drawing "drawings/jstack/who-decides.svg" %}

When the executive chef needs you, it asks one question, with at least three researched options and "Something else". It never nags, and your phone buzzes only when you're needed. Every decision is a row in the decision trail, one TSV file per order, so you can walk away and read it later.

## What you copy in

Gates: hooks in `hooks/` refuse a risky move before it runs (a write outside the repo, a delete, an in-place edit, a paid run, telemetry, a claim no command showed), and git's gates in `git-hooks/` check every commit, whoever makes it. A command line tool, `jstack.ts`, with nine commands: `sync`, `check`, `hooks`, `card`, `station`, `canvas`, `commit`, `integrate` and `line-check`. The executive chef's skill and ten playbooks. And the kitchen display on `127.0.0.1`, a core plus modules (the board, cooks, tastings, trail, faults) reading the kitchen's own records, so you and the agents see the same thing.

It's copied, not linked. `sync` puts it in `kitchen/` and `dashboard/` with a hash per file, and `check` refuses a copy edited in place. A fix goes into jstack first, then every kitchen syncs it.

{% drawing "drawings/jstack/group.svg" %}

## Start on your repo

You need macOS, Node 24 or later, and an open-coding-tools checkout beside your repo. From your repo's root, run `../open-coding-tools/prep/prep`. Prep copies jstack in, wires the gates for Claude Code and git, builds and starts the display with its owner key in your Keychain, and commits. Then open the executive chef's skill, `kitchen/executive-chef/SKILL.md`, say what you want, and approve its first card. The steps by hand: [start on your repo](/jstack/adopting/). The kitchen words: [glossary](/glossary/).
