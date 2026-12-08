---
title: Authority
summary: The chef approves the outcome and grants checkout authority. Chiperus chooses the smallest complete implementation.
swipe: Authority
type: contract
status: partial
availability: The chef's preview and verification can bind signed scope for a managed project. Installed admission, launch and landing paths do not yet consume that decision.
order: 44
related:
  - spec-to-cards.md
  - ../jstack/README.md
  - ../play-pen/README.md
  - ../chipwarden/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What the chef ==grants==

The chef makes two decisions. One authenticated action can record both.

- **Checkout grant.** It registers the project in the managed-project binding that [kitchen identity](../jstack/plans.md#kitchen-identity) sets out. The binding holds the code and private plans locations, the allowed refs, the write actions and the check authority. The grant names a commit. jstack runs only the checks saved in the project's `jstack-checks.json` at that commit. The grant also says whether [Detective Chip's investigator checks](../detective-chip/architecture.md#what-she-may-touch) may run. If they may, they run only in scratch worktrees. Revoking the grant stops new writes and landing.
- **Outcome approval.** It binds the project and the approved requirements to their text at a pinned spec revision. A new or changed outcome needs the chef's explicit approval. A moved heading or an unrelated commit does not revoke an unchanged approval.

Neither decision alone admits work. A spec commit, prompt, card note or menu gives no authority. jstack checks both decisions against the current records on every managed route that writes live work, assigns a cook or lands code. Draft planning may go ahead under a planning-only grant.

Before the chef signs a managed grant, the [chef's preview](../../jstack/executive-chef/spec-card-owner.ts) shows the full integration ref, the literal repository-relative paths, the permitted actions and the pinned check revision. The check revision names a full commit on the integration ref. It is not a command that [Chiperus](README.md) supplies. The one-card pilot has no managed scope, so it cannot authorise managed dispatch.

The installed host must choose the project from a trusted registration. It must pin the checkout and the chef, and use a controlled execution environment. Reading private records needs the chef's authentication and a signed managed-project binding, but no outcome approval. Managed work needs both decisions together. Routing is never permission to write.

## What Chiperus can ==request==

| Request | Limit |
|---|---|
| Save a draft menu | Writes planning records only. It writes no live cards and launches no cooks. |
| Apply the scoped plan | Uses the [spec-to-card workflow](spec-to-cards.md) to write only uncovered work. There is [no separate menu approval](decisions/0001-no-menu-approval.md). |
| Assign or request review | Needs the admitted outcome, an eligible card, an accepted brief and checks, and repair budget left. jstack enforces this on every managed launch, including `--serves`. jstack never rewrites an active brief. The reviewing cook must not have worked on the candidate. |
| Request local landing | Names the exact reviewed candidate. [jstack](../jstack/README.md) checks the grant and evidence at landing. It never pushes, tags, releases or waives a check. |
| Prepare a release | Gathers the exact commit, its checks and the release notes, then asks the chef to publish. Preparing never pushes, tags or releases. |

Chiperus asks for these actions. It has no direct write access to protected state and no credential of the chef's. jstack checks each request against the current records. It refuses a stale approval, a revoked grant or a project mismatch, and writes nothing.

## What stays with the ==chef==

A new outcome, wider permissions or check authority, and publishing stay with the chef. Chiperus may archive cards, and from level 4 merge them. Each such change shows in the board's History. From level 4 the chef can undo it. Chiperus chooses the implementation and checks within the grant. It cannot widen either decision. [Play Pen](../play-pen/README.md) runs processes. [Chipwarden](../chipwarden/README.md) sets priorities across kitchens. Neither gives the chef's approval.
