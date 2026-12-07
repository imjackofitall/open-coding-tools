---
title: jstack and your kitchen
summary: Your repo keeps its own copy of jstack, not a link to it. A copy is never edited where it sits, and a fix one kitchen makes goes into jstack first, so every kitchen gets it.
order: 6
---

A project built from jstack gets a kitchen: the way its development happens, with its own executive chef, board, stations and trail. Several kitchens built from one jstack are a restaurant group. An executive chef never talks to another kitchen; [Chipwarden](/jstack/orchestrator/#who-talks-to-whom) watches every kitchen and tells each executive chef what comes first.

## Copied, with a lock

Your repo keeps its own copy of jstack, not a link. `sync` copies the shared parts in and records each file's hash, with jstack's version, in `kitchen/jstack.lock`. Your kitchen keeps working while jstack changes, and takes [a new version](/jstack/adopting/#a-new-jstack-version) only when you say so.

{% drawing "drawings/jstack/group.svg", "", 1 %}

Into `kitchen/` go the kitchen rules, `craft.md`, the executive chef's skill and playbooks, the gates and their tests, the command line tool, the trail and card tools, the invariants check, and the Bend 2 laws for jstack's own rules. Into `dashboard/` goes the display's core, its generic modules and `bin/dash`. jstack's own tests stay behind.

## An edit in place is refused

`check` refuses any copy that no longer matches its hash, and names the file. `sync` refuses too, rather than copy over your edit. Your edit stays put, and the fix line that `check` prints copies it back into jstack.

{% drawing "drawings/jstack/group.svg", "", 2 %}

## A fix goes to jstack first

A change to a shared part lands in jstack with its tests, and passes against every kitchen's sample data. Then each kitchen takes it with `sync`, which lists what changed. A command, display module or gate a second kitchen needs moves into jstack, and the part only one kitchen needs stays behind an adapter. [Detective Chip](/jstack/detective-chip/) can propose a jstack change as an Idea, and it goes through like any other work.

{% drawing "drawings/jstack/group.svg", "", 3 %}

{% drawing "drawings/jstack/adopting.svg" %}

## What stays yours

`sync` never writes your kitchen's own files: `dashboard/dash.config.ts`, `dashboard/adapters/`, `dashboard/modules/<kitchen>/`, `kitchen.config`, [the board](/jstack/board/) under `.plans/`, and the rest of your repo. If jstack starts shipping a file you already have, `sync` refuses, and its fix line renames yours to `<file>.kitchen`. Which parts are jstack's and which are yours: [the interface reference](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/interface.md), on GitHub.

## Where it runs

On your own machines first. Every cook works in a sandbox the kitchen writes and no cook relaxes: its own station, the package registries and GitHub, and nothing else, not your home folder, your secrets or another station. A station holds its own copy of each submodule your checkout has set up, sharing your submodule's history, so landing a slice moves your submodule first and then your repo. Heavy builds go to Macs you already own, set up as self-hosted runners. A self-hosted runner never serves a public repo, because a fork's pull request could run code on your machine. The cloud only does what your Macs can't, like a Windows check, at a cost you know before the run.

{% drawing "drawings/jstack/where-to-cook.svg" %}

Every kitchen keeps three budgets in `kitchen.config`: nothing paid beyond GitHub Pro, a polite rate of GitHub API calls, and no telemetry to anything you didn't ask for. The detail, with the questions to answer for your own kitchen, is in [where cooking happens](https://github.com/imjackofitall/open-coding-tools/blob/main/jstack/where-to-cook.md).
