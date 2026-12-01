---
title: Orchestrator and agent harness
nav: Orchestrator and harness
summary: Two programs sit under every kitchen. An agent harness, such as Claude Code, Codex, omp or Cursor, runs one agent. An orchestrator, such as nodeterm or Lauren Tan's Grok Bot, opens many agents and wakes each in turn. jstack sits on top of both and depends on neither.
order: 7
dog: sitting
---

Two programs sit under every kitchen. An agent harness runs one AI coding agent: Claude Code, Codex, omp or Cursor. An orchestrator opens many agents, wakes each when its turn comes, and shows them all to you: nodeterm for me, Grok Bot for Lauren Tan. jstack's files sit on top of both, so you can swap either without touching your kitchen.

"Harness" gets used for both. Here it only ever means the agent harness. The program that runs many is the orchestrator.

## Three layers

{% drawing "drawings/jstack/layers.svg" %}

Birgitta Böckeler says "an agent is a model plus a harness", and that's the bottom layer: a cook is a model in an agent harness. The executive chef is an agent too, so it runs in one as well, and uses the orchestrator to open, wake and read its cooks. Above both sits the kitchen: one repo's rules, skills, gates and tastings, in files every agent reads.

{% drawing "drawings/jstack/orchestrator-lauren.svg" %}

Lauren's kitchen is pstack's skills and playbooks. Her orchestrator is Grok Bot, which runs routines a message or a webhook wakes; pstack's `make-bot-ui` skill builds a page whose buttons wake one, and her posts describe launching cloud agents with it. Her harness is Cursor's agent. pstack also runs in Claude Code through an adapter that skips the steps only Cursor can do.

{% drawing "drawings/jstack/orchestrator-nodeterm.svg" %}

Mine is three harnesses, Claude Code, Codex and omp, under nodeterm, all reading the same kitchen. nodeterm is a canvas of agent sessions. It opens almost any agent CLI into a worktree, starts a session when the ones it waits on finish, links each session's work back to the one that opened it, and shows each one's state. omp runs in it as a custom agent. Switching a cook from Claude Code to Codex changes nothing in the kitchen and nothing in nodeterm.

## What jstack asks of an orchestrator

Open a cook at its station: jstack's `open-cook.ts` makes the station first, so the lease is held from the start, then opens a nodeterm terminal there running the cook command from `kitchen.config`'s `[team]`. Wake an agent when its input is ready: nodeterm's `--after` and `--after-success`. Read back each cook's work, through linked context and the plate the cook hands in at the pass. Show each cook working, idle or needing you. Check with other agents: nodeterm's `verify` opens reviewers that each look through one lens. And leave what can't be undone to you: no orchestrator pushes or releases.

On the canvas the executive chef is always top left, at the size you gave it, the largest window. Your view sits to its right. The cooks' areas go in a row below both, evenly spaced.

## Phone pushes

Your phone buzzes only when you're needed. Cooks never notify you. The executive chef does for a question, a sign-off, or an order done or blocked, and never to remind you of one you haven't answered.

nodeterm pushes every time a session finishes a turn or waits on you, and its switches cover the whole machine, so ten omp sessions buzzed my phone ten times in a few minutes. jstack's omp bridge, `jstack/runtimes/omp/nodeterm-status.ts`, sorts pushes by who's asking. A cook (`COOK_SLICE` set) reaches the phone never. The executive chef, any other omp session in a folder with `kitchen.config`, reaches it with its questions, tools waiting for your approval, and an order it says is done or blocked. Any other omp session behaves as it always did.

The executive chef says an order is done or blocked with its `tell_chef` tool: the order's name, `done` or `blocked`, and one line for your lock screen, pushed when the turn ends. A turn that ends without it reaches no phone. Only the chef's own session has the tool; its subagents report back to it. A question's push carries its first 120 characters.

In nodeterm every move into "done" pushes, so a quiet turn end clears the session's state instead. The cost: `--after` waits for "done", so it can't wait on an omp cook, which hands in its plate at the pass instead, an event file in the folder `COOK_EVENTS` names. The bridge never waits on nodeterm, bar half a second for the last post as a session shuts down. nodeterm's own settings still apply: keep `mobilePushDone` on, and `mobileLiveActivities` shows working sessions, cooks included, on the lock screen without an alert.

Install it once per machine, from jstack's main checkout, not a station. It backs up the file there and points omp at jstack's copy:

```sh
f=~/.omp/agent/extensions/nodeterm-status.ts; [ -L "$f" ] || [ ! -e "$f" ] || mv "$f" "$f.bak-$(date +%Y%m%d%H%M%S)"; ln -sfn "$PWD/jstack/runtimes/omp/nodeterm-status.ts" "$f"
```

## What jstack asks of a harness

The kitchen rules from the repo (`AGENTS.md`, `worker.md`) and its skills, so every cook follows the same ones and a skill improved once reaches all of them. The kitchen's hooks, or an equivalent guard, before a tool runs, so the gates hold for every cook. A model per cook, because a small slice doesn't need the largest model. And the station's sandbox, so a cook can't wander into another station or out of the repo.

## Why keep them apart

A Codex cook and a Claude Code cook work side by side on one board. Grok Bot, nodeterm or a plain terminal can all open the same kitchen, because the kitchen is files in the repo. jstack names neither: a kitchen names its commands in `kitchen.config`'s `[team]`, and jstack only says what each layer must do. And one word per thing: the kitchen isn't a harness, and [About](/about/) says why the word doesn't fit.
