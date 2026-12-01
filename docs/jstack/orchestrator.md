---
title: Orchestrator and agent harness
nav: Orchestrator and harness
summary: Two programs sit under every kitchen. An agent harness, such as Claude Code, Codex, omp or Cursor, runs one agent. An orchestrator, such as nodeterm or Lauren Tan's Grok Bot, opens many agents and wakes each in turn. jstack sits on top of both and depends on neither.
order: 7
dog: sitting
---

Two programs sit under jstack, and this page says what each does and what jstack asks of it. An agent harness runs one AI coding agent: Claude Code, Codex, omp or Cursor. An orchestrator opens many agents, wakes each when its turn comes, and shows them all to you: nodeterm here, Grok Bot for Lauren Tan. jstack's files sit on top of both, so you can swap either without touching your kitchen. Nothing here needs you, unless you use nodeterm and want [phone pushes](#phone-pushes).

"Harness" gets used for two things. On this site it means only the **agent harness**, the program that runs one agent. The program that runs many is the **orchestrator**.

## Three layers

{% drawing "drawings/jstack/layers.svg" %}

| Layer | What it is | Lauren Tan | This site's chef |
|---|---|---|---|
| Agent harness | turns a model into one working agent: the loop, its tools and permissions, the rules file, the skills and hooks it loads | Cursor; Claude Code through pstack's adapter | Claude Code, Codex, omp |
| Orchestrator | opens agents, gives each a place to work, wakes one when another is done, and shows them all to the chef | Grok Bot | nodeterm |
| Kitchen | one repo's rules, skills, gates and tastings, in files every agent reads | pstack's skills and playbooks | built from jstack |

Birgitta Böckeler's "an agent is a model plus a harness" is about the first layer: a worker agent (a cook) is a model in an agent harness. The coordinator agent (the executive chef) is an agent too, so it also runs in an agent harness, and uses the orchestrator to open, wake and read its cooks.

## Lauren's setup

{% drawing "drawings/jstack/orchestrator-lauren.svg" %}

Grok Bot runs routines that a message or a webhook wakes; pstack's `make-bot-ui` skill builds a page whose buttons wake one. Her posts describe launching cloud agents with it. Her agent harness is Cursor's agent; pstack also runs in Claude Code through an adapter that skips the steps only Cursor can do.

## This site's chef's setup

{% drawing "drawings/jstack/orchestrator-nodeterm.svg" %}

Three agent harnesses under one orchestrator, all reading the same kitchen. omp runs in nodeterm as a custom agent. Changing a cook from Claude Code to Codex changes nothing in the kitchen and nothing in nodeterm.

nodeterm is a canvas of agent sessions. It opens a session of almost any agent CLI (Claude Code, Codex, Cursor, Gemini, opencode, Grok, Copilot, or a custom one) into a worktree, starts a session when the ones it waits on finish, links each session's work back to the one that opened it, and shows each session's state.

## What jstack asks of an orchestrator

Each need comes from how the kitchen works: one slice per cook at its own station, no agent polling another, the chef never carrying messages between agents, every plate checked by agents that didn't cook it, and what can't be undone left to the chef.

- **Open a cook at its station.** jstack's `open-cook.ts` makes the station itself, so the cook's lease is held from the start, then opens a nodeterm terminal there running the cook command from `kitchen.config`'s `[team]`. nodeterm's own `open-worktree` and `open-agent` do the same for a session outside a kitchen.
- **Wake an agent when its input is ready.** nodeterm's `--after` starts a session once another's turn ends; `--after-success` once it reports success.
- **Read back each cook's work.** Each session nodeterm opens is linked back to the one that opened it, and read with linked context. A cook also hands in its plate at the pass: one event file, which the board reads.
- **Show each cook's state.** nodeterm's canvas shows each session working, idle or needing you.
- **Check with other agents.** nodeterm's `verify` opens reviewers who each look through one lens.
- **Leave what can't be undone to the chef.** jstack asks no orchestrator to push or release. The executive chef lands passed plates on main and pushes it itself; releases, deploys and marking a card Done are yours.

## Phone pushes

The rule: the chef's phone buzzes only when he's needed. Cooks never notify him. The executive chef does only for a question, a sign-off, or an order done or blocked, and never to remind him of a question he hasn't answered.

nodeterm pushes to the chef's phone each time a session finishes a turn ("done") or waits on him ("needs you"). Its switches for that cover the whole machine, not one window, so a kitchen of ten omp sessions buzzed his phone ten times in a few minutes. jstack's omp bridge, `jstack/runtimes/omp/nodeterm-status.ts`, sorts what reaches the phone by who the session is.

| Session | Reaches the phone | Canvas |
|---|---|---|
| A cook (`COOK_SLICE` set) | nothing, ever | working while it works, then no state |
| The executive chef (any other omp session in a folder with `kitchen.config`) | its questions, tools waiting for his approval, and an order it says is done or blocked, with what it said | working while it works, then no state; idle after a "done", needs you after a "blocked" |
| Any other omp session | every turn end, question and approval, as nodeterm's own omp bridge did | as before |

The executive chef says an order is done or blocked with its `tell_chef` tool: the order's name, `done` or `blocked`, and one line the chef reads on his lock screen. The push goes when that turn ends. A turn that ends without it reaches no phone. The tool needs no approval, and only the chef's own session has it: its subagents don't, so they report back and it tells him. A question's push carries the first 120 characters of the question form's text.

Why it works this way: in nodeterm every move into "done" pushes, and nothing can be marked done quietly. So a quiet turn end clears the session's state instead (nodeterm's copilot `SessionEnd` event), which pushes nothing. One cost: nodeterm's `--after` waits for "done", so it can't wait on an omp cook. An omp cook says it's done by handing in its plate at the pass instead: an event file in the folder `COOK_EVENTS` names.

The bridge never waits on nodeterm, so a stuck nodeterm can't hold up an omp session: only the last post, as the session shuts down, is waited on, for half a second at most.

nodeterm's own settings still apply on top: `mobilePushDone` must stay on for an order's "done" to arrive, and with `mobilePushPresenceAware` on, a push waits while the chef is at the Mac. `mobileLiveActivities` shows working sessions, cooks included, on the lock screen without an alert; turning it off removes those. nodeterm sends every move into working, needs you or done, and every end of one, to the Live Activity, whatever the session, so a cook can only stay off it by showing nothing on the canvas either.

Install it once per machine, from jstack's own checkout (this repo's main checkout, not a station). It backs up the file there and points omp at jstack's copy:

```sh
f=~/.omp/agent/extensions/nodeterm-status.ts; [ -L "$f" ] || [ ! -e "$f" ] || mv "$f" "$f.bak-$(date +%Y%m%d%H%M%S)"; ln -sfn "$PWD/jstack/runtimes/omp/nodeterm-status.ts" "$f"
```

## What jstack asks of an agent harness

- **The kitchen rules from the repo** (`AGENTS.md`, `worker.md`), so every cook follows the same rules whatever agent harness it runs in.
- **Skills from the repo**, so a skill improved once reaches every cook in the kitchen.
- **The kitchen's hooks, or an equivalent guard, before a tool runs**, so the gates hold for every cook, not only the careful ones.
- **A model per cook**, a cost lever: a small slice doesn't need the largest model.
- **The station's sandbox**, so a cook can't edit another station, or anything outside the repo, by accident.

## Why keep them apart

- **Swap an agent harness, keep everything else.** A Codex cook and a Claude Code cook work side by side on one board, against the same kitchen.
- **Swap the orchestrator, keep the kitchen.** The kitchen is files in the repo. Grok Bot, nodeterm or a plain terminal all open it.
- **jstack names neither.** A kitchen names the commands that start its executive chef and its cooks in `kitchen.config`'s `[team]`; jstack only states what each layer must do.
- **One word per thing.** The kitchen is not a harness: the [About](/about/) page says why the word doesn't fit.
