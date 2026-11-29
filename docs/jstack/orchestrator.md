---
title: Orchestrator and agent harness
nav: Orchestrator and harness
summary: Two layers under every kitchen, and not the same thing. An agent harness runs one agent, such as Claude Code, Codex, omp or Cursor. An orchestrator opens, wakes and sequences many agents, whichever agent harness each one runs in. Lauren Tan's orchestrator is Grok Bot; this site's chef uses nodeterm. jstack defines the kitchen on top of both and depends on neither.
order: 0.5
---

"Harness" gets used for two different things. On this site it means only the **agent harness**: the program that runs one agent. The program that runs many agents is the **orchestrator**. You can put different agent harnesses under one orchestrator, and change either without touching the kitchen.

## Three layers

| Layer | What it is | Lauren Tan | This site's chef |
|---|---|---|---|
| Agent harness | turns a model into one working agent: the loop, its tools and permissions, the rules file, the skills and hooks it loads | Cursor; Claude Code through pstack's adapter | Claude Code, Codex, omp |
| Orchestrator | opens agents, gives each a place to work, wakes one when another is done, and shows them all to the chef, whatever agent harness each runs in | Grok Bot | nodeterm |
| Kitchen | one repo's rules, knives, map, lanes and gates, in files every agent reads | pstack's skills and playbooks | built from jstack |

In the kitchen's words: an agent harness is **the cook's kit**, the orchestrator is **the pass**, and the kitchen is the Michelin kitchen. Birgitta Böckeler's sentence, "an agent is a model plus a harness", is about the first layer: a cook is a model in an agent harness. The executive chef is an agent too, so it also runs in an agent harness. It works the pass: it uses the orchestrator to open, wake and read its cooks.

## Lauren's setup

```mermaid
flowchart TB
  L[Lauren] -->|a message or a webhook| B[Grok Bot: the orchestrator]
  B -->|launches| A[Cloud agents]
  A -->|run with| P[pstack's skills]
```

Grok Bot runs routines that a message or a webhook wakes; pstack's `make-bot-ui` skill builds a page whose buttons wake one. Her posts describe launching cloud agents with it. Her agent harness is Cursor's agent; pstack also runs in Claude Code through an adapter that skips the steps only Cursor can do.

## This site's chef's setup

```mermaid
flowchart TB
  C[The chef] -->|a team, a worktree each| N[nodeterm: the orchestrator]
  N -->|opens| CC[Claude Code]
  N -->|opens| CX[Codex]
  N -->|opens| O[omp]
  CC & CX & O -->|read| K[The kitchen's files]
```

Three agent harnesses side by side under one orchestrator, all reading the same kitchen. omp runs in nodeterm as a custom agent. Changing a cook from Claude Code to Codex changes nothing in the kitchen and nothing in nodeterm.

nodeterm is a canvas of agent sessions. It opens a session of almost any agent CLI (Claude Code, Codex, Cursor, Gemini, opencode, Grok, Copilot, or a custom one) into a worktree, starts a session when the ones it waits on finish, links each session's work back to the one that opened it, shows each session's state, and keeps a board of the work.

## What jstack asks of an orchestrator

Each need comes from the kitchen: one slice per cook at its own station, no polling, the chef never the meat proxy, tasting by cooks who did not cook the plate, and the sign-off list.

| Need | In nodeterm |
|---|---|
| Open a cook at its station | `open-worktree`, then `open-agent` into that worktree, with `--agent` naming the agent harness |
| Wake a cook when its input is ready | `--after` waits for a turn to end; `--after-success` waits for the cook to report success |
| Read back each cook's work | each session it opens is linked back to the opener, and read with linked context |
| Show each cook's state | the canvas (working, idle, needs you) and the board's columns |
| Taste with other cooks | `verify`: reviewers who each look through one lens |
| Leave the irreversible to the chef | merging and "done" stay with the person |

## What jstack asks of an agent harness

- **The kitchen rules from the repo** (`AGENTS.md`, `worker.md`), so every cook follows the same kitchen, whichever agent harness it runs in.
- **Knives from the repo**, so a skill sharpened in one kitchen reaches every cook there.
- **The kitchen's hooks, or an equivalent guard, before a tool runs**, so the gates hold for every cook, not only the careful ones.
- **A model per cook**, a cost lever: a small slice does not need the largest model.
- **The station's sandbox**, so a cook cannot edit another station, or anything outside the repo, by accident.

## Why keep them apart

- **Swap an agent harness, keep everything else.** A Codex cook and a Claude Code cook work side by side on one board, against the same kitchen.
- **Swap the orchestrator, keep the kitchen.** The kitchen is files in the repo. Grok Bot, nodeterm or a plain terminal opens the same kitchen.
- **jstack names neither.** A kitchen writes which orchestrator and which agent harnesses it uses in `kitchen.config`; the interface only states what each must do.
- **One word per thing.** On this site "harness" alone means the agent harness. The kitchen is not a harness: the [About](/about/) page says why the word does not fit.
