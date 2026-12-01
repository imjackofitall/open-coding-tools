---
title: jstack and your kitchen
summary: Your repo keeps its own copy of jstack, not a link to it. What is copied, why a copy is never edited where it sits, and how a fix one kitchen makes reaches every other.
order: 6
---

Your repo keeps its own copy of jstack, not a link to it. This page says what is copied, why a copy is never edited where it sits, and how what one kitchen learns reaches every other. The rule in one line: a fix to a shared part lands in jstack first, then every kitchen syncs it. Nothing here needs you to act.

A repo built from jstack is a kitchen, and each kitchen runs its own executive chef, the coordinator agent. Several kitchens built from one jstack are a restaurant group. Setting one up is on [Start on your repo](/jstack/adopting/).

## Copied, with a lock

`sync` copies jstack's shared parts into your repo and records each file's hash, with jstack's version, in `kitchen/jstack.lock`. Copied, not linked, so your kitchen keeps working while jstack changes, and takes a new version only when you choose: [a new jstack version](/jstack/adopting/#a-new-jstack-version).

{% drawing "drawings/jstack/group.svg", "", 1 %}

## An edit in place is refused

`check` refuses any copy that no longer matches its hash, and names each file. `sync` refuses too, writing nothing, rather than copy over your edit. Your edit stays where it is, and the fix line `check` prints copies it back into jstack.

{% drawing "drawings/jstack/group.svg", "", 2 %}

## A fix goes to jstack first

A change to a shared part lands in jstack, with its tests, and then every kitchen syncs it. That's how what one kitchen learns reaches every other:

{% drawing "drawings/jstack/group.svg", "", 3 %}

1. A command, a display module or a gate that a second kitchen needs moves into jstack. The part only one kitchen needs stays behind an adapter in that kitchen.
2. A jstack change passes against every kitchen's fixtures, kept in jstack as sample data.
3. A kitchen's sous chef, the role that turns faults into kitchen changes, can propose a jstack change. You approve it.
4. Each kitchen takes it with `sync`, and `sync` lists what changed.

{% drawing "drawings/jstack/adopting.svg" %}

## What is copied

`sync` copies these parts of jstack, the `jstack/` folder in open-coding-tools:

| Part | Copied to | What it is |
|---|---|---|
| `worker.md` | `kitchen/` | the kitchen rules every worker agent (cook) reads first |
| `craft.md` | `kitchen/` | how good code and writing look, for agents and people |
| `executive-chef/` | `kitchen/` | the executive chef's skill and its ten playbooks |
| `hooks/` | `kitchen/` | the gates that refuse an agent's risky action, with their tests |
| `git-hooks/` | `kitchen/` | the gates git runs for every commit, whoever makes it |
| `cli/` | `kitchen/` | `jstack.ts`, with its `sync`, `check`, `hooks`, `card`, `station` and `commit` commands, and the contract every kitchen's own commands follow |
| `trail/` | `kitchen/` | the decision trail tool |
| `orders/` | `kitchen/` | the card tool: checks and lists the board's cards |
| `invariants/` | `kitchen/` | the check that every requirement has its test |
| `formal/` | `kitchen/` | the Bend 2 laws for jstack's own rules |
| the display's shared parts | `dashboard/` | its core, app, generic modules, `bin/dash` and build config |

jstack's own `README.md`, which lists every file, and `test.sh` stay in jstack. So do the display's tests, which read jstack's fixtures.

## What stays yours

`sync` never writes your kitchen's own files: `dashboard/dash.config.ts`, `dashboard/adapters/`, `dashboard/modules/<kitchen>/`, `kitchen.config`, the board under `.plans/`, and everything else in your repo. If jstack starts shipping a file where your kitchen already has one, `sync` refuses, and its fix line renames yours to `<file>.kitchen`.

Your kitchen also supplies its own commands, its own verification skills and its own display modules. Which parts jstack ships and which your kitchen supplies is on [the interface](/jstack/interface/).
