---
title: Chipolata
summary: A terminal coding agent that does the cook's job. It works one slice, or your own project when you run it yourself. Run in other modes, it is also Chiperus and Chipwarden.
swipe: Chipolata
type: overview
status: shipped
availability: The native standalone and managed cook paths are implemented under chipolata/native/ for Apple Silicon Macs.
order: 30
related:
  - ../chiperus/README.md
  - ../jstack/README.md
  - ../craft/languages.md
mascot: chipolata.svg
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What it ==is==

Chipolata is a terminal coding agent for Apple Silicon Macs that does the cook's job. It runs a coding model in one terminal pane and gives the model a small set of tools. It never gives the model a shell. The same program, started in its executive chef or outer-loop supervisor mode, is [Chiperus](../chiperus/README.md) or [Chipwarden](../chipwarden/README.md); this page covers the cook and running it yourself.

It runs two ways.

| | On your own | As a cook |
|---|---|---|
| Who starts it | You, from a terminal in your project. | [jstack](../jstack/README.md), when [Chiperus](../chiperus/README.md) hands a slice to a cook. |
| Where it works | The workspace you choose. | The slice's station, under its lease. |
| What it may change | Nothing in place. With write paths, it proposes a patch for you to approve. | The paths in the slice's brief. |
| Which checks it runs | The checks you name at launch. | The one check assigned to the slice. |
| What it returns | A reviewed patch, published as a local Git bundle when you approve it. | A [hand-in](managed-hand-in.md), reviewed by another cook. |

## Where ==authority== comes from

The launch grant decides what Chipolata may read, write and check. It is fixed for the life of the pane. A prompt, a project rule file or a model sign-in never widens it. A refused or failed check never counts as verified work.

Read access is also access to share. During a model turn, your prompts and the file and check excerpts the model asks for go to the model provider. Chipolata blocks protected paths, such as credential files and Git internals, but a secret in an ordinary file is still sent if it is read. Only open a workspace you may share.

Chipolata does not approve, land or push work. It never talks to [Chipwarden](../chipwarden/README.md) or another cook. As a cook, it takes its brief from Chiperus and hands in. [Architecture](architecture.md) shows how each tool call is checked against the grant.

Chipolata always applies its [development philosophy](development-philosophy.md), and gives the model the [language styles](../craft/languages.md) for the languages in its work. Neither changes the grant.

The [implementation reference](../../chipolata/README.md) covers install and confinement, and the [Chipolata guide](../../docs/chipolata/index.md) explains how to use it.
