---
title: jstack
nav: Overview
summary: jstack lets one person run a team of AI coding agents on their own repo, run like a restaurant kitchen. You're the chef. Agents propose the work, cook it and taste it, and what can't be undone waits for you.
order: 0
dog: false
---

I have a strong dislike of being the meat proxy, the person carrying results between tools by hand. I wanted a dozen AI coding agents working on one repo without babysitting each one. jstack is how I do it: a set of shared files you copy into your repo, and these pages, which define them as an interface so any repo can build the same thing. It's for a developer working alone, or nearly alone.

It's built from Lauren Tan's [pstack](/pstack/), and borrows her restaurant kitchen and its words. You're the chef. The coordinator agent is the executive chef: it runs the kitchen and cooks nothing. The worker agents are cooks, each cooking one piece. Why I built it: [About](/about/).

jstack isn't an agent harness, which turns a model into one agent (Claude Code, Codex, omp), or an orchestrator, which opens many agents and shows them to you (nodeterm, Grok Bot). It sits on top of both and works with any of them: [the two programs underneath](/jstack/orchestrator/).

{% drawing "../jstack/mascot/svg/sitting.svg", "Chipolata, the kitchen's sausage dog, waits under the pass: the counter where cooks hand in their finished work." %}

## The kitchen at a glance

Service starts at the board. Each piece of work is a card, one Markdown file under `.plans/`, sitting in one of five lanes: Ideas, Ready, Doing, Review and Done.

{% drawing "drawings/jstack/kitchen-map.svg", "", 1 %}

You tell the executive chef what you want. It comes back with a card in Ideas: the words, a priority, its guess at the size, and five checks it researched. You approve, reject or edit each check, then approve the card into Ready, and from then on the words are yours. The executive chef can move a card to Ready too, once its checks are complete. That move shows in your History with Undo, and undoing it stops the work.

A Ready card is an order. The executive chef splits it into slices that can each land on their own, and opens one cook per slice with a brief. The brief's first line is always the same: read `worker.md`, the kitchen rules. Beside it sits `craft.md`, how good code looks here.

{% drawing "drawings/jstack/kitchen-map.svg", "", 2 %}

Each cook gets its own station, a git worktree of the repo, held by a lease it checks before every edit. If a cook goes quiet, the executive chef takes the lease back and puts a fresh cook there. Two cooks never edit the same files.

A finished cook hands its plate in at the pass, its commits and a written reply, and retires. One that retires without a plate is the fault to catch.

{% drawing "drawings/jstack/pass.svg", "", 1 %}

Then the plate gets tasted, by agents that didn't cook it: the gates, the app's invariants, live use of the app, and a review. Each says PASS, ISSUES or BLOCKED.

{% drawing "drawings/jstack/pass.svg", "", 2 %}

The executive chef lands what passes on main, one slice at a time, and pushes. The cooks claim the card's checks with evidence, each change its own commit, and hand the card back to you in Review. You mark it Done.

{% drawing "drawings/jstack/pass.svg", "", 3 %}

When something goes wrong, the sous chef changes the kitchen so it can't happen again: [how the kitchen learns](/jstack/sous-chef/).

{% drawing "drawings/jstack/kitchen-map.svg", "", 3 %}

## Who decides what

Agents make every choice that can be undone, say what and why, and get on with it. You keep releases, deploys, anything that costs money, and Done. You never size work. The agent does, and you can change it.

{% drawing "drawings/jstack/who-decides.svg" %}

When the executive chef needs you, it asks one question, with at least three researched options and "Something else". It never nags, and your phone only buzzes when you're needed. Every decision it takes is a row in the decision trail, one TSV file per order, so you can walk away and read it later.

## What's in the kitchen

The walls go up first. Hooks in `hooks/` stop a cook before a risky move: a write outside the repo, a delete, an in-place edit, a paid run, a telemetry package, or a claim no command backed up. Git's own gates, in `git-hooks/`, look at every commit, whoever makes it.

Then the knives. One small command line tool, `jstack.ts`, with nine of them: `sync`, `check`, `hooks`, `card`, `station`, `canvas`, `commit`, `integrate` and `line-check`. The executive chef gets its skill and ten playbooks for the situations it meets.

And the kitchen display, a dashboard on your own machine. It opens on the board, and modules beside it show the cooks, the tastings, the trail and the faults, all read from the kitchen's own records, so you and the agents see the same thing.

None of it is linked. `sync` copies it into your `kitchen/` and `dashboard/` folders with a hash per file, and `check` refuses a copy edited in place. A fix goes into jstack first, then every kitchen syncs it.

{% drawing "drawings/jstack/group.svg" %}

## Start on your repo

You need macOS, Node 24 or later, and an open-coding-tools checkout beside your repo. From your repo's root, run `../open-coding-tools/prep/prep`. Prep copies jstack in with `sync`, wires the gates for Claude Code and git with `hooks`, sets up the display with `dash init`, `dash install` and `dash start` (the owner key goes in your macOS Keychain), and commits. Then run `dashboard/bin/dash open`, open an agent with the executive chef's skill, tell it what you want, and approve its first card. The same steps by hand are on [start on your repo](/jstack/adopting/), and the kitchen words are in the [glossary](/glossary/).

Building a kitchen, or an agent working in one? Every path, command, gate and commit rule is in [the interface reference](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md), on GitHub.
