---
title: jstack
nav: Overview
summary: jstack lets one person run a team of AI coding agents on their own repo, run like a restaurant kitchen. You're the chef. You write the spec; the kitchen turns it into cards, cooks them and checks them, and what can't be undone waits for you.
order: 0
dog: false
---

I have a strong dislike of being the meat proxy, the person carrying results between tools by hand. I wanted a dozen AI coding agents working on one repo without babysitting each one. jstack is how I do it: a set of shared files you copy into your repo, and these pages, which define them as an interface so any repo can build the same thing. It's for a developer working alone, or nearly alone.

It's built from Lauren Tan's [pstack](/pstack/), and borrows her restaurant kitchen and its words. You're the chef. Three terminal coding agents do the rest, each with its own scope. The executive chef, Chiperus, runs one kitchen and cooks nothing. The cooks, each a [Chipolata](/chipolata/), cook one slice each. Chipwarden keeps every kitchen on plan. Why I built it: [About](/about/).

jstack itself isn't an agent. It's the rules and the records every kitchen runs on: cards, stations, checks and landing. [Play Pen](/jstack/orchestrator/) is the app you watch and talk to the agents in.

{% drawing "../jstack/mascot/svg/sitting.svg", "Chipolata, Chip for short, the kitchen's sausage dog, waits where cooks hand in their finished work." %}

## The kitchen at a glance

Service starts at your spec: what part of your project must do. The executive chef compares it with the code and writes a card for each piece of missing work, one Markdown file under `.plans/`, sitting in one of five lanes: Ideas, Ready, Doing, Review and Done.

{% drawing "drawings/jstack/kitchen-map.svg", "", 1 %}

You approve what the spec should achieve, and what the work may touch, once. You never write a card or approve one. Each card comes with the checks the executive chef chose, and you see them on [the board](/jstack/board/) and cut or reword any that are junk. A card moves to Ready by itself.

The executive chef splits a Ready card into slices that can each land on their own, and opens one cook per slice with a brief. The brief's first line is always the same: read `worker.md`, the kitchen rules. Beside it sits `craft.md`, how good code looks here.

{% drawing "drawings/jstack/kitchen-map.svg", "", 2 %}

Each cook gets its own station, a git worktree of the repo, held by a lease it checks before every edit. If a cook goes quiet, the executive chef takes the lease back and puts a fresh cook there. Two cooks never share a station. Slices can change the same files: when one lands first, the next merges main into its branch before it lands.

A finished cook hands in its sealed commit and a written reply, and finishes. One that finishes without handing in is the fault to catch.

{% drawing "drawings/jstack/pass.svg", "", 1 %}

Then the hand-in is checked. The gates run first: the kitchen's own check and the app's invariants. Then a reviewing cook, another Chipolata that didn't write it, reads the diff, drives the app where it shows, and gives its verdict: pass, issues or inconclusive.

{% drawing "drawings/jstack/pass.svg", "", 2 %}

The executive chef lands what passes on your machine's main, one slice at a time. The cooks claim the card's checks with evidence, each change its own commit, and the card moves to Review. Once every check has a verified pass, it moves to Done.

{% drawing "drawings/jstack/pass.svg", "", 3 %}

When something goes wrong, Detective Chip finds the cause and the kitchen changes so it can't happen again: [how the kitchen learns](/jstack/detective-chip/).

{% drawing "drawings/jstack/kitchen-map.svg", "", 3 %}

## Who decides what

Agents make every choice that can be undone, say what and why, and get on with it. You keep the spec, the go-ahead for each outcome, switching a kitchen on or off, and anything beyond your machine: pushing, releases, deploys and anything that costs money. You never size work. The agent does, and you can change it.

{% drawing "drawings/jstack/who-decides.svg" %}

When the executive chef needs you, it asks one question, with at least three researched options and "Something else". It never nags, and your phone only buzzes when you're needed. Every decision it takes is a row in the decision trail, so you can walk away and read it later.

## What's in the kitchen

The walls go up first. Hooks in `hooks/` stop a cook before a risky move: a write outside the repo, a delete, an in-place edit, a paid run, a telemetry package, or a claim no command backed up. Git's own gates, in `git-hooks/`, look at every commit, whoever makes it.

Then the knives. One small command line tool, `jstack.ts`, with nine of them: `sync`, `check`, `hooks`, `card`, `station`, `canvas`, `commit`, `integrate` and `line-check`. The executive chef gets its skill and a playbook for each situation it meets.

And the [kitchen display](/jstack/dashboard/), a dashboard on your own machine. It opens on the board, and modules beside it show the cooks, the reviews, the trail and the faults, all read from the kitchen's own records, so you and the agents see the same thing.

None of it is linked. `sync` copies it into your `kitchen/` and `dashboard/` folders with a hash per file, and `check` refuses a copy edited in place. A fix goes into jstack first, then every kitchen syncs it.

{% drawing "drawings/jstack/group.svg" %}

## Start on your repo

You need macOS, Node 24 or later, and an open-coding-tools checkout beside your repo. From your repo's root, run `../open-coding-tools/jstack/prep/prep`. Prep copies jstack in with `sync`, wires the gates with `hooks`, sets up the display with `dash init`, `dash install` and `dash start`, which seals your key to your Mac's Secure Enclave, and commits. Then run `dashboard/bin/dash open`, write your first spec, and approve its outcome and grant when the executive chef shows them to you. The same steps by hand are on [start on your repo](/jstack/adopting/), and the kitchen words are in the [glossary](/glossary/).

Building a kitchen, or an agent working in one? Every path, command, gate and commit rule is in [the interface reference](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md), on GitHub.
