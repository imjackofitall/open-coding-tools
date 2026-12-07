---
title: Architecture
summary: How a model's tool call reaches your files, what the model sees, and where project guidance comes from.
swipe: Architecture
type: contract
status: shipped
availability: Shipped in the native app under chipolata/native/.
order: 51
related:
  - README.md
  - api-contract.md
  - managed-hand-in.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## Every tool call is ==checked==

{% drawing "../../docs/drawings/chipolata/tool-loop.svg" %}

The model never touches files or runs commands itself. It asks [Chipolata](README.md) to use a tool, and Chipolata checks the launch grant and the request first. An allowed call returns its result. A refused call returns the reason, the lines needed to recover, and what to try next, and changes nothing.

Only a cook can write, and only inside its [station](../jstack/architecture.md#station-leases). Only the checks named at launch, or the one check assigned to a cook, can run. The [API Contract](api-contract.md#model-tools) lists every tool and the grant each one needs.

## What Chipolata ==refuses==

A refusal goes to the model, with a reason, a next step and evidence when there is some. The model can correct its request within the grant. You only need to act when going on needs your approval or a different grant.

| Blocked | What happens |
|---|---|
| A cook's edit with a stale snapshot, unseen lines or mismatched anchors | The edit is rejected. The model gets the current lines when they fit. |
| A write without station authority, outside the grant, or to a protected path | The action stays blocked. The model cannot change the grant. |
| A check not named at launch | The check does not run. The model cannot choose a substitute command. |
| A cook claiming "Verification: passed" without a current pass | Chipolata stops the claim and asks the model once to report the real status. |

## Where checks ==run==

Checks and standalone `/run` commands run in a macOS sandbox with no network. They can write to temporary scratch space, not to the project. A standalone check runs on the proposed commit, outside the live checkout, before you can approve the review.

A failed check ran and returned a failure. A refused check did not run. A connection timeout is neither: the model's turn stopped before it finished. None of them is a pass, and neither are save-time TypeScript diagnostics or a ticked-off task list.

## What the model ==sees==

{% drawing "../../docs/drawings/chipolata/context.svg" %}

The model gets small replies, not whole files or logs. File tools return matching lines or requested ranges. Each reply carries a snapshot tag for the file's version and an anchor for each line. An edit must name the current tag and lines it was shown, so the model cannot edit a file it has not read. A check returns a short result and a log ID; the model reads more of the log in slices.

## Where project ==guidance== comes from

{% drawing "../../docs/drawings/chipolata/project-guidance.svg" %}

At the start of a turn, Chipolata loads the workspace's root `AGENTS.md`. When the model first asks for a file under a folder with its own rules, Chipolata returns those rules before the file, and the model retries. Skills under `.agents/skills/` show only a name and description until the model asks for one.

Rules and skills are project content, not permission. Neither can widen the launch grant.
