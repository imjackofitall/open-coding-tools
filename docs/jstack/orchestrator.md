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

The chef and omp cooks run in Docker Desktop, in a pinned image with no external network, host mounts or credentials. The Mac's omp gateway sends inference requests to the approved provider and model through a private pipe. It does not give the guest an API key or offer a general-purpose proxy.

Install `jstack` and the pinned `omp` in `~/Library/Application Support/jstack/bin/` and create its sibling `grants/` directory as your login user. Do not use `sudo`. Set your Nodeterm cook profile to the absolute path to the installed `jstack` in single quotes, followed by ` launch cook`.

In the main checkout, use `jstack init --image sha256:… --cook-agent <id> --model <provider/model> --owner <dashboard-keychain-account>`. The grant is signed with the existing dashboard owner key. Allow the Keychain request once, never choose Always Allow. The approval protects the runner from unapproved checkouts and confined agents, not from arbitrary software running as your Mac account.

Use `jstack launch chef <brief-path>` from the approved main checkout. `open-cook` passes the installed launcher directly to Nodeterm, so a cached agent profile cannot select a different command. It uses the same launcher headlessly. Review the patch under `.scratch/` before applying it.

To use Chipolata as the cook, install it at `~/.chipolata` and sign in once with `/auth`. Install `git-gate` and `invariants` from the same jstack build alongside the owner launcher. Use Xcode or the Command Line Tools for native Git. Approve the checkout with `--cook-runtime chipolata --model openai-codex/gpt-6.2-sol`. Use `open-cook` with a self-contained TypeScript check. Chipolata runs project code under macOS Seatbelt and hands back a checked commit for review, not a VM patch. The chef still uses the Docker route.

On a large checkout, put `Check inputs: path/to/file, path/to/directory` in the cook brief. List every workspace path the check reads. This lets Chipolata verify those inputs without scanning the whole workspace. The hand-in still runs the same check against the exact commit.

In a colour terminal with room for Chip, she stays visible with the checked commit after the cook exits. The footer shows the API estimate based on reported tokens. A plain terminal prints a receipt instead. Headless runs keep the machine-readable session events. Chipolata stops at the first reported usage worth at least US$5 at Standard API rates. The estimate is not a charge or a hard cap: the response in progress can exceed it before Codex reports its usage. A stopped cook keeps any saved changes in its station and does not hand in a pass.

`jstack init --remove` revokes approval, cancels sessions and takes back unchanged files and hooks written by native adoption. It does not overwrite your later edits. If it reports a Prep run, use the `prep undo` command it prints, then retry removal. Prep owns its commits and display settings; `init --remove` never rewrites history.

## Phone pushes

Your phone buzzes only when you're needed. Cooks never notify you. The executive chef does for a question, a sign-off, or an order done or blocked, and never to remind you of one you haven't answered.

Nodeterm's switches cover the whole machine. The omp bridge, `jstack/runtimes/omp/nodeterm-status.ts`, enables kitchen notifications only in an owner-approved Mac checkout or its linked stations. Cooks do not send kitchen notifications. Without approval a session keeps ordinary Nodeterm status and never gets `tell_chef`.

The executive chef says an order is done or blocked with its `tell_chef` tool: the order's name, `done` or `blocked`, and one line for your lock screen. A turn that ends without it reaches no phone. Only the chef's own session has the tool; its subagents report back to it. nodeterm's own settings still apply on top: keep `mobilePushDone` on, or an order's "done" never arrives.

An omp cook says it's done by handing in its plate at the pass, an event file in the folder `COOK_EVENTS` names, because nodeterm's `--after` can't wait on it. When the cook's session ends, the omp adapter turns that pass event into a Nodeterm outcome: success if it passed, failure with a note otherwise.

Install it once per machine, from jstack's main checkout, not a station. It backs up the file there and points omp at jstack's copy:

```sh
f=~/.omp/agent/extensions/nodeterm-status.ts; [ -L "$f" ] || [ ! -e "$f" ] || mv "$f" "$f.bak-$(date +%Y%m%d%H%M%S)"; ln -sfn "$PWD/jstack/runtimes/omp/nodeterm-status.ts" "$f"
```

The same extension adds card lint findings to omp's `write` and anchored `edit` results when they save a card in the current kitchen. It reads only the saved card and does not run checks, require runner approval, use Nodeterm or notify your phone. Restart omp to load the change.
