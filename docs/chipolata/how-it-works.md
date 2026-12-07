---
title: How Chipolata works
nav: How it works
summary: See how a model turn reaches your files, what Chipolata sends back and which project instructions apply.
order: 45
---

## From prompt to tool result

{% drawing "drawings/chipolata/tool-loop.svg" %}

Chipolata checks what the session allows before acting on a tool request. Only a managed cook can write to its station and request its authorised checks. The model cannot choose shell commands of its own. [Access and checks](/chipolata/access/) shows how grants work and what Chipolata refuses.

## What goes into context

{% drawing "drawings/chipolata/context.svg" %}

The model can search for literal matches instead of opening every file or ask for separate ranges of a file. A snapshot tag identifies the file version; an anchor identifies a line in it. Managed check results include a short preview; longer retained output can be read in slices by log ID.

## Where project guidance comes from

Chipolata always uses one built-in `dev-guidance`: make the smallest complete change, reuse what exists, remove redundant code and verify the result. It has no levels and is not a project skill.

{% drawing "drawings/chipolata/project-guidance.svg" %}

For `src/example.ts`, Chipolata reads applicable rules from the root down to `src/`. When it finds new nested rules, it returns them before releasing file content or making the change. The model can then retry. Skills under `.agents/skills/` list a name and description first; the model requests a body when relevant. `/rules PATH` and `/skills` show what Chipolata can see.

Rules and skills are project content, not permission. They cannot change the [session’s access](/chipolata/access/).
