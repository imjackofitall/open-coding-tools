---
title: How Chipolata works
nav: How it works
summary: See how a model turn reaches your files, what Chipolata sends back and which project instructions apply.
order: 45
---

## From prompt to checked change

{% drawing "drawings/chipolata/tool-loop.svg" %}

You choose the write scope and supply any authorised checks. The model can request those tools, not shell commands of its own. [Access and checks](/chipolata/access/) shows how grants work and what Chipolata refuses.

## What goes into context

{% drawing "drawings/chipolata/context.svg" %}

The model can search for literal matches instead of opening every file. It can request separate ranges at one file snapshot and edit those ranges without resending unchanged lines between them. Longer check output can stay local and be read in slices by log ID. A snapshot tag identifies the file version; an anchor identifies a line in it.

### What the benchmark measured

| Verified task | Bounded tools | Compact tools | Fewer tokens |
|---|---:|---:|---:|
| Search | 23,237 | 18,029 | 22.4% |
| Edit | 61,548 | 45,756 | 25.7% |

Provider-reported tokens from the [benchmark at revision `c7592fdbe3`](https://github.com/imjackofitall/open-coding-tools/blob/c7592fdbe3/chipolata/benchmark.ts), one live pair per task, same observed model and settings within each pair. These are not quota or billing figures and do not predict savings on other tasks. The scripted offline benchmark counts tool payload **bytes**, not model tokens. Use `--metrics ID` to inspect your own session.

## Where project guidance comes from

{% drawing "drawings/chipolata/project-guidance.svg" %}

For `src/example.ts`, Chipolata reads applicable rules from the root down to `src/`. When it finds new nested rules, it returns them before releasing file content or making the change. The model can then retry. Skills under `.agents/skills/` list a name and description first; the model requests a body when relevant. `/rules PATH` and `/skills` show what Chipolata can see.

Rules and skills are project content, not permission. They cannot change the [launch grant](/chipolata/access/). To see what carries into a later turn or session, see [Sessions and jobs](/chipolata/sessions/#what-survives-a-restart).
