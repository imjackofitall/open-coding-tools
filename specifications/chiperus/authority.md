---
title: Authority
summary: The chef approves the outcome and grants checkout authority. Chiperus chooses the smallest complete implementation.
swipe: Authority
type: contract
status: partial
availability: Owner preview and verification can bind signed scope for a managed project. Installed admission, launch and landing paths do not yet consume that decision.
order: 44
related:
  - spec-to-cards.md
  - ../jstack/README.md
  - ../dog-pen/README.md
  - ../chipwarden/README.md
updated: "2026-12-06"
author:
  by: Codex
  model: openai-codex/gpt-6.2-sol
---

## What the chef ==grants==

The chef makes two decisions. One authenticated action can record both:

- **Checkout grant:** Register the project, code and private plans locations, allowed refs, write actions and check authority, in the managed-project binding set out in [kitchen identity](../jstack/plans.md#kitchen-identity). The grant names a commit; jstack only runs checks saved in the project's `jstack-checks.json` at that commit. A revoked grant stops new writes and landing.
- **Outcome approval:** Bind the project and the approved requirements to their text at a pinned specification revision. A new or changed outcome needs explicit approval. A heading move or unrelated commit does not revoke an unchanged approval.

Neither decision alone admits work. A spec commit, prompt, card note or menu does not confer authority. jstack checks both decisions against current state on every managed route that writes live work, assigns a cook or lands code. Draft planning may proceed under a planning-only grant.

The [owner preview](../../jstack/executive-chef/spec-card-owner.ts) shows the full integration branch ref, literal repository-relative paths, permitted actions and pinned check revision before signing a managed grant. The check revision names a full commit on the integration branch, not a command supplied by [Chiperus](README.md). The one-card pilot lacks managed scope and cannot authorise managed dispatch.

The installed host must choose the project from a trusted registration, pin the checkout and owner, and use a controlled execution environment. Reading private records requires owner authentication and a signed checkout binding, but not approval of an outcome. Use the two decisions together for managed work; never treat routing as permission to write.

## What Chiperus can ==request==

| Request | Limit |
|---|---|
| Save a draft menu | Write planning records only. No live cards or cook launches. |
| Apply the scoped plan | Use the [spec-to-card workflow](spec-to-cards.md) to write only uncovered work. There is [no separate menu approval](decisions/0001-no-menu-approval.md). |
| Assign or request review | Use the admitted outcome, eligible card, accepted brief and checks, and available attempt budget. Enforce this on every managed launch, including `--serves`. Do not rewrite an active brief. The reviewing cook must not have worked on the candidate. |
| Request local landing | Name the exact reviewed candidate. [jstack](../jstack/README.md) checks the grant and evidence at landing. No push, tag, release or waiver of a check. |
| Prepare a release | Gather the exact commit, its checks and the release notes, then ask the chef to publish. Preparing never pushes, tags or releases. |

Chiperus requests these actions without direct write access to protected state or an owner credential. The registered writer checks the request on current records and refuses a stale approval, revoked grant or project mismatch without a write.

## What stays with the ==chef==

A new outcome, wider permissions or check authority, and publication stay with the chef. Chiperus may archive and merge cards; each shows in the board's History, and the chef can undo it. Chiperus chooses implementation and checks within the grant; it cannot widen either decision. [Dog Pen](../dog-pen/README.md) runs processes; [Chipwarden](../chipwarden/README.md) sets priorities across projects. Neither supplies the chef's approval.
