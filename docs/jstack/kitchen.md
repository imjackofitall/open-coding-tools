---
title: jstack and your kitchen
summary: Your repo keeps its own copy of jstack, not a link to it. A copy is never edited where it sits, and a fix one kitchen makes goes into jstack first, so every kitchen gets it.
order: 6
---

A repo built from jstack is a kitchen. Several kitchens built from one jstack are a restaurant group, and each kitchen runs its own executive chef with its own board, stations and trail. Toward another kitchen, an executive chef only says what landed in jstack and why. What that means over there is that kitchen's chef's call.

## Copied, with a lock

Your repo keeps its own copy of jstack, not a link. `sync` copies the shared parts in and records each file's hash, with jstack's version, in `kitchen/jstack.lock`. Your kitchen keeps working while jstack changes, and only takes [a new version](/jstack/adopting/#a-new-jstack-version) when you say so.

{% drawing "drawings/jstack/group.svg", "", 1 %}

Into `kitchen/` go the kitchen rules (`worker.md`), `craft.md`, the executive chef's skill and its ten playbooks, the gates in `hooks/` and `git-hooks/` with their tests, the command line tool and the contract every kitchen's own commands follow, the decision trail tool, the card tool, the invariants check, and the Bend 2 laws for jstack's own rules. Into `dashboard/` go the display's core, app, generic modules, `bin/dash` and build config. jstack's own `README.md`, `test.sh` and the display's tests stay behind.

## An edit in place is refused

`check` refuses any copy that no longer matches its hash, and names the file. `sync` refuses too, and writes nothing, rather than copy over your edit. Your edit stays put, and the fix line `check` prints copies it back into jstack.

{% drawing "drawings/jstack/group.svg", "", 2 %}

## A fix goes to jstack first

A change to a shared part lands in jstack, with its tests, and passes against every kitchen's sample data, kept in jstack. Then each kitchen takes it with `sync`, which lists what changed. A command, a display module or a gate a second kitchen needs moves into jstack, and the part only one kitchen needs stays behind an adapter. A kitchen's sous chef can propose a jstack change. You approve it.

{% drawing "drawings/jstack/group.svg", "", 3 %}

{% drawing "drawings/jstack/adopting.svg" %}

## What stays yours

`sync` never writes your kitchen's own files: `dashboard/dash.config.ts`, `dashboard/adapters/`, `dashboard/modules/<kitchen>/`, `kitchen.config`, the board under `.plans/`, and the rest of your repo. If jstack starts shipping a file where you already have one, `sync` refuses, and its fix line renames yours to `<file>.kitchen`. Your own commands, verification skills and display modules are yours too: [the interface](/jstack/interface/) says which is which.
