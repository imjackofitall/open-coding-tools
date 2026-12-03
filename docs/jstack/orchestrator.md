---
title: Orchestrator and agent harness
nav: Orchestrator and harness
summary: Two programs sit under every kitchen. An agent harness, such as Claude Code, Codex, omp or Cursor, runs one agent. An orchestrator, such as nodeterm or Lauren Tan's Grok Bot, opens many agents and wakes each in turn. jstack sits on top of both and depends on neither.
order: 7
dog: sitting
---

Two programs sit under every kitchen. An agent harness runs one AI coding agent: Claude Code, Codex, omp or Cursor. An orchestrator opens many agents, wakes each when its turn comes, and shows them all to you: nodeterm for me, Grok Bot for Lauren Tan. jstack sits on top of both, so you can swap either without touching your kitchen.

"Harness" gets used for both. Here it only means the agent harness.

## Three layers

{% drawing "drawings/jstack/layers.svg" %}

Birgitta Böckeler says "an agent is a model plus a harness", and that's the bottom layer: a cook is a model in an agent harness. The executive chef runs in one too, and uses the orchestrator to open, wake and read its cooks. On top sits the kitchen: one repo's rules, skills, gates and tastings, in files every agent reads.

{% drawing "drawings/jstack/orchestrator-lauren.svg" %}

Lauren's kitchen is pstack's skills and playbooks. Her orchestrator is Grok Bot, which runs routines a message or a webhook wakes, and her posts describe launching cloud agents with it. Her harness is Cursor's agent; pstack also runs in Claude Code through an adapter.

{% drawing "drawings/jstack/orchestrator-nodeterm.svg" %}

Mine is Claude Code, Codex and omp under nodeterm, all reading the same kitchen. nodeterm is a canvas of agent sessions. It opens almost any agent CLI into a worktree, starts a session when the ones it waits on finish, links each session's work back to the one that opened it, and shows each one's state. Switching a cook from Claude Code to Codex changes nothing in the kitchen and nothing in nodeterm.

## What jstack asks of each

Each need comes from how the kitchen works: no agent polls another, and you never carry messages between them. Of the orchestrator: open a cook at its station, which jstack's `open-cook.ts` makes first so the lease is held from the start; wake an agent when its input is ready (nodeterm's `--after`); read back each cook's work; show each cook working, idle or needing you; open reviewers through other lenses (nodeterm's `verify`); and never push or release anything itself.

On the canvas the executive chef sits top left, at the size you gave it, the largest window, and your view to its right: both are yours, and jstack never moves them or your notes. The cooks' areas go in a row below both, evenly spaced: jstack moves only the windows and frames it made.

Run `jstack canvas tidy` from your terminal to close finished cooks in one batch and tidy the remaining windows. Nodeterm handles confirmation. This does not remove stations or close running cooks.

Of the harness: the kitchen rules and skills from the repo (`AGENTS.md`, `worker.md`), so every cook follows the same ones; the kitchen's hooks, or an equivalent guard, before a tool runs; a model per cook, because a small slice doesn't need the largest model; and the station's sandbox.

A kitchen names the commands that start its executive chef and cooks in `kitchen.config`'s `[team]`. jstack names neither layer, only what each must do.

In Nodeterm **Settings → Agents**, add a custom agent based on OpenCode with launch command `bun jstack/executive-chef/open-cook.ts --start` (use `kitchen/` if that's where jstack is installed), set `[team] cook_agent` to its ID, then change only `[team] cook` to switch the CLI that receives `@<brief-file>`.

## Phone pushes

Your phone buzzes only when you're needed. Cooks never notify you. The executive chef does for a question, a sign-off, or an order done or blocked, and never to remind you of one you haven't answered.

nodeterm pushes every time a session finishes a turn or waits on you, and its switches cover the whole machine, so ten omp sessions buzzed my phone ten times in a few minutes. jstack's omp bridge, `jstack/runtimes/omp/nodeterm-status.ts`, sorts pushes by who's asking. A cook (`COOK_SLICE` set) never reaches the phone. Any other omp session in a folder with `kitchen.config` counts as the executive chef, and reaches it with its questions, tools waiting for your approval, and an order it says is done or blocked. An omp session anywhere else behaves as it always did.

The executive chef says an order is done or blocked with its `tell_chef` tool: the order's name, `done` or `blocked`, and one line for your lock screen. A turn that ends without it reaches no phone. Only the chef's own session has the tool; its subagents report back to it. nodeterm's own settings still apply on top: keep `mobilePushDone` on, or an order's "done" never arrives.

An omp cook says it's done by handing in its plate at the pass, an event file in the folder `COOK_EVENTS` names, because nodeterm's `--after` can't wait on it. When the cook's session ends, the omp adapter turns that pass event into a Nodeterm outcome: success if it passed, failure with a note otherwise.

Install it once per machine, from jstack's main checkout, not a station. It backs up the file there and points omp at jstack's copy:

```sh
f=~/.omp/agent/extensions/nodeterm-status.ts; [ -L "$f" ] || [ ! -e "$f" ] || mv "$f" "$f.bak-$(date +%Y%m%d%H%M%S)"; ln -sfn "$PWD/jstack/runtimes/omp/nodeterm-status.ts" "$f"
```
