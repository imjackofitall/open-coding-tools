---
title: No menu approval
summary: The chef approves the outcome and the checkout grant. Menus and cards need no approval of their own.
swipe: approval
type: decision
status: accepted
order: 90
related:
  - ../spec-to-cards.md
  - ../authority.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==question==

When a spec change turns into work, how many times must the chef say yes before a cook starts?

## The ==options==

| Option | Cost |
|---|---|
| Approve the outcome, the menu and each card | The chef reviews the same intent three times, and work waits on the slowest approval. |
| Approve the menu only | The chef approves Chiperus's plan, not what the work must achieve. A plan can change underneath the approval. |
| Approve the outcome and the checkout grant only | Chiperus must keep every card inside the approved outcome, and jstack must check that on every write. |

## The ==decision==

The chef approves two things: the outcome, at a pinned spec revision, and the checkout grant. [Delegated authority](../authority.md) defines both. Chiperus then chooses the implementation, writes the menu and the cards without asking again.

## What ==follows==

- A spec edit alone never starts work. Approving one decision alone never starts work either.
- jstack enforces what it can check: every check proves an approved requirement, and every owned path is inside the grant. Whether a card's words stay inside the outcome is the chef's call on the board, and the reviewing cook's at each review.
- A changed requirement needs its outcome approved again. Unchanged requirements keep their approval.
