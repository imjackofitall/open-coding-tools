---
title: Play Pen and the agents
nav: Play Pen
summary: Play Pen is the Mac app you run every kitchen from. It starts three kinds of terminal coding agent, shows you what each is doing, and lets you talk to any of them.
order: 7
dog: sitting
---

Birgitta Böckeler says "an agent is a model plus a harness". Here there are three kinds, all terminal coding agents: each wraps a model, gives it a fixed set of tools, and checks every tool call against what it's allowed to do. They differ in how much they look after, who they talk to, and what they may approve. Play Pen, a Mac app, starts every one of them and shows them all to you. jstack sits underneath, keeping the rules and the records.

## Three layers

{% drawing "drawings/jstack/layers.svg" %}

At the bottom, a model in its terminal coding agent. In the middle, Play Pen, which starts each agent in the right place, wakes it when its input is ready, and shows you its state. On top, the kitchen: one project's rules, skills, gates and checks, in files every agent reads.

{% drawing "drawings/jstack/orchestrator-lauren.svg" %}

Lauren's kitchen is pstack's skills and playbooks. Her orchestrator is Grok Bot, which runs routines a message or a webhook wakes, and her posts describe launching cloud agents with it. Her harness is Cursor's agent; pstack also runs in Claude Code through an adapter.

## Who talks to whom

| Agent | Job | Looks after | Talks to |
|---|---|---|---|
| [Chipolata](/chipolata/) | Cook | One slice | Nobody; it hands in to the executive chef |
| Chiperus | Executive chef | One kitchen | Its cooks |
| Chipwarden | Outer-loop supervisor | Every kitchen | Each kitchen's executive chef |

Each talks only to the level it looks after, so no agent polls another and you never carry messages between them. Chipwarden never talks to a cook: to move a cook between kitchens, it tells one executive chef to free it and another to take it. It also reads every kitchen's records itself, so it can spot an executive chef drifting off plan. You can talk to any of them at any time.

## What you see

Play Pen opens on Chipwarden's **Overview**: every kitchen's plan, its executive chef's state, and how many cooks are working or parked. A cook is working when it has sent a heartbeat in the last 10 minutes; a parked cook still holds its card and station but has gone quiet. You switch a kitchen on or off from its card here. Only you do; Chipwarden never pauses a kitchen.

The sidebar lists Chipwarden, then each kitchen. Each has an **Overview** and a **Chat**. A kitchen also has its **Board**, and its **Cooks**, each named after the slice it's working, such as `STU-20-S1`. A cook's Overview shows its brief, what it's doing, its changes and how much disk its station holds. Chat is a terminal to that agent, wrapped so you can read it.

## Cooks

Every cook is a Chipolata in its own station. It runs project code under macOS Seatbelt and hands in a checked commit for review; it never lands or pushes. The executive chef sets each cook's model, because a small slice doesn't need the largest one.

On a large checkout, put `Check inputs: path/to/file, path/to/directory` in the cook's brief, listing every workspace path the check reads. Chipolata then verifies those inputs without scanning the whole workspace. The hand-in still runs the same check against the exact commit.

For a Rust check, write `Check toolchain: cargo` in the brief. Install Rust 1.99.1 and select an Apple macOS SDK. If the check needs dependencies or Node, place the lockfile-matched offline vendor directory at `~/.chipolata/libexec/cargo-vendor` and the native Node binary at `~/.chipolata/libexec/node`. The check runs without network or your usual Cargo home, and puts its build products in `CARGO_TARGET_DIR`.

A cook can hand in changes in a registered direct submodule. List the nested file paths in `Owns:`, including any generated files its Git hooks must update. At hand-in the clean check sees the exact child commit the parent names, not files from the live checkout.

After a hand-in, the cook's pane keeps the checked result in view. In Ghostty, Chip falls asleep at the bottom right after 30 seconds. The footer shows the API estimate from reported tokens. A cook stops at the first reported usage worth at least its spending stop at Standard API rates: US$25 unless you set another amount in Play Pen's Settings. That isn't a charge or a hard cap: usage can pass the estimate before it's reported. A stopped cook keeps any saved changes in its station and doesn't hand in.

## Your go-ahead

You approve a kitchen's outcome and checkout grant once, signed with your key. macOS asks for your fingerprint each time, naming the program asking. Revoking the grant stops new writes and landing. Removing a kitchen's approval cancels its sessions and takes back the unchanged files and hooks it wrote; it never overwrites your later edits or rewrites history.

## Phone pushes

Your phone buzzes only when you're needed. The executive chef does for a question, a sign-off, or work done or blocked, and never to remind you of one you haven't answered. An omp cook shows on its Nodeterm node when it works, waits on a question, finishes or fails, so whoever opened it can see it; Nodeterm sends a cook's finish, failure or question to your phone only while you're away from the Mac.
