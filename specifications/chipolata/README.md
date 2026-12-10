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

It runs models from two providers: OpenAI's, such as gpt-6.2-sol, through a ChatGPT sign-in, and Anthropic's, such as Sonnet 5.5 and Opus 5.5, through a Claude sign-in. Each cook's model is set by its brief, so one kitchen can run both. The pane's header names the provider the cook is signed in to, such as **ChatGPT: signed in** or **Claude: signed in**.

```requirements
story: As the chef, I want any cook to run the model its slice needs, from either provider, so that the model choice is never limited by the cook.
items:
  - { id: R-CHIP-1, when: "a cook's brief names an Anthropic model and a Claude sign-in is saved", then: "the cook runs that model, and its pane's header shows Claude: signed in once Anthropic confirms the connection", status: planned }
  - { id: R-CHIP-2, when: "a cook's brief names a model from a provider with no saved sign-in", then: "the cook refuses to start, naming the provider to sign in to, and no model request is sent", status: planned }
```

## Its part of the ==lifecycle==

A Chipolata cook does parts 4 and 5 of [the lifecycle](../lifecycle/README.md): one cook builds a slice and a second cook reviews it. Each part starts and ends with the lifecycle's hand-off, and the steps between come from this spec and jstack's [allocations](../jstack/architecture.md#allocations).

```sequence
title: A cook builds a slice, and another reviews it
desc: jstack launches a writing cook with its brief. The cook says ready, and jstack sends the baseline result and go. Before each edit the cook checks its lease, and a write outside its station is refused. It claims or suggests on the card channel, runs its check, sends the finalise byte and hands in. When asked to park, it commits its work as wip and stops instead. A second cook reviews the candidate and sends a signed verdict.
cast:
  - { id: M, name: Its model, look: screen }
  - { id: K, name: Writing cook, look: cook }
  - { id: J, name: jstack, look: audit }
  - { id: R, name: Reviewing cook, look: session }
bands:
  - title: "4. A writing cook builds a slice"
    layer: 4
    steps:
      - { from: J, to: K, say: Brief and launch }
      - { from: K, to: J, say: Ready, reply: true }
      - { from: J, to: K, say: Baseline and go }
      - { from: M, to: K, say: Edit a file in its paths }
      - { from: K, to: J, say: "lease, before the edit" }
      - { from: J, to: K, say: Lease held, reply: true }
      - { from: K, to: M, say: Edited in the station, reply: true }
      - { from: M, to: K, say: Write outside its station, refused: true }
      - { from: K, to: M, say: "Refusal, reason and next step", reply: true }
      - { from: K, to: J, say: "claim or suggest on the card" }
      - { from: J, to: K, say: Answer naming the same request, reply: true }
      - { from: M, to: K, say: Run the assigned check }
      - { from: K, to: M, say: Result and a log ID, reply: true }
      - { from: K, to: J, say: Finalise byte on descriptor 3 }
      - { from: J, to: K, say: Byte 1 on descriptor 4, reply: true }
      - { from: K, to: K, say: "Commit, rerun the check clean" }
      - { from: K, to: J, say: Hand-in, reply: true }
  - title: When jstack asks it to park
    layer: 3
    steps:
      - { from: K, to: J, say: "lease, before the edit" }
      - { from: J, to: K, say: "Held, park by the deadline", reply: true }
      - { from: K, to: K, say: "Commit its work as wip:" }
      - { from: K, to: J, say: "parked, with that commit" }
  - title: "5. Another cook reviews the candidate"
    layer: 1
    steps:
      - { from: J, to: R, say: Candidate to review }
      - { from: R, to: J, say: "ready, on the hand-in channel" }
      - { from: J, to: R, say: Answer naming the same request, reply: true }
      - { from: R, to: R, say: Check against limits and outcome }
      - { from: R, to: J, say: Signed verdict, reply: true }
```

## Where ==authority== comes from

The launch grant decides what Chipolata may read, write and check. It is fixed for the life of the pane. A prompt, a project rule file or a model sign-in never widens it. A refused or failed check never counts as verified work.

Read access is also access to share. During a model turn, your prompts and the file and check excerpts the model asks for go to the model provider. Chipolata blocks protected paths, such as credential files and Git internals, but a secret in an ordinary file is still sent if it is read. Only open a workspace you may share.

Chipolata never lands or pushes work. Its only approval is a reviewing cook's signed verdict. It never talks to [Chipwarden](../chipwarden/README.md) or another cook. As a cook, it takes its brief from jstack and hands in. [Architecture](architecture.md) shows how each tool call is checked against the grant.

Chipolata always applies its [development philosophy](development-philosophy.md), and gives the model the [language styles](../craft/languages.md) for the languages in its work. Neither changes the grant.

The [implementation reference](../../chipolata/README.md) covers install and confinement, and the [Chipolata guide](../../docs/chipolata/index.md) explains how to use it.
