---
title: Kitchen display
summary: The dashboard shows a kitchen's work, agents and evidence, and sends authorised actions to the kitchen that owns them.
swipe: display
type: overview
status: shipped
availability: Implemented under jstack/dashboard/.
order: 80
related:
  - ../jstack/README.md
  - sources-actions.md
updated: "2026-12-06"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## What it ==shows==

The display reads the kitchen's configured sources. Its modules show cards, agent and station activity, verification, results, decisions and faults from their owning records. A missing source or a refusal should be visible as such, not shown as an empty or passing result.

A separate staged private profile can read cards for one signed project. It checks the current installation and authenticates the chef before returning cards. It exposes no stream, writes, menus or evidence, and does not replace the normal dashboard. [Who can read what](../jstack/plans.md#who-can-read-what) sets out what the display may read and write once a kitchen is bound.

A card in review shows its candidate; [how that detail view is built](decisions/0001-review-detail-view.md) is still a proposal.

## Shared ==navigation== and work items

Kitchens use the shared navigation, board controls and work-item modal without sharing their records. Menus, Cards and Slices keep distinct IDs. A Menu opens its configured document; a Card shows its checks and their recorded decisions.

**Needs executive chef** opens the pending decision or exception for the executive chef to triage. Actions that require the chef's approval still require it. Wide Kanban groups decisions by action; narrow layouts show one at a time. The [Board reference](../../jstack/dashboard/modules/board/README.md#what-it-shows) describes the controls and responsive behaviour.

## Work ==status== API

The read-only local `GET /api/board` returns the same progress that Overview shows: Doing and Review, unblocked Ready work, blockers, completed cards and actions needing the executive chef. Menu cards can declare `dependsOn` with stable card IDs, including from another menu. Membership or list order alone does not block work. A missing dependency or cycle is reported instead of being treated as ready. A board without readable records reports that explicitly.

The **Dependency map** shows each connected card once, across menus, including finished prerequisites, current work and planned successors. Choosing one plan keeps every card linked to it. Dependencies come only from what cards declare, never from status, dates or menu membership. If the kitchen has a private implementation checklist, show independently retained evidence and blockers in that view and the local API. Keep fixture proof distinct from installed proof and from card status. **Verify** lists cards with recorded verdicts and cards without complete proof. It shows the checker, evidence references, and matching command runs without asking the reader to decide a verdict. Displaying a status does not run a check or provide approval.

## Where it can ==act==

The board gives the chef access to kitchen operations. Those operations use kitchen records and policy; the dashboard does not maintain a second board, grant a lease on its own or decide which commits may land. A kitchen supplies its configuration and adapters. jstack supplies the shared core and modules.

See [Sources and authorised actions](sources-actions.md) for what the display reads, what the chef can change and how a save can be refused.

The [dashboard guide](../../docs/jstack/dashboard.md) describes its surfaces. The [package reference](../../jstack/dashboard/README.md) explains configuration, modules and checks.
