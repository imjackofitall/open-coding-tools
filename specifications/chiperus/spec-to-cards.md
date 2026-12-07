---
title: Spec to cards
summary: You change a spec and approve the outcome. Chiperus finds the missing work, and jstack writes the cards.
swipe: cards
type: contract
status: partial
availability: A one-card pilot supports the chef's approval and writing cards to a separate Plans checkout. Ref notifications and admission to Ready are not built.
order: 45
related:
  - README.md
  - authority.md
  - decisions/0001-no-menu-approval.md
  - ../jstack/README.md
  - ../dashboard/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

As the chef, I want a change to a spec to become cards on its own, so that I never write or approve cards by hand. For now [Chiperus](README.md) compares a spec when the chef asks; comparing on its own when a spec changes comes later.

## How it ==works==

```mermaid
flowchart LR
  accTitle: From a spec change to cards
  accDescr: You commit a spec change. Chiperus compares it with the code and cards. You approve the outcome and grant. jstack writes the cards. A card reaches Ready when its check is accepted.
  Edit["Spec change"] --> Compare["Compare"] --> Approve["Approve"] --> Write["Write cards"] --> Ready["Ready"]
```

You approve the outcome and the checkout grant, and nothing else. There is [no separate approval for menus or cards](decisions/0001-no-menu-approval.md).

## One ==requirement== format

A requirement is one item in a spec's `requirements` block: an ID such as `R-STC-1`, its *when* and *then*, and either a test or a status. Its ID never changes. Its text is the *when* and *then*; changing either changes the requirement. Comparison, approval, cards and admission all read this one format.

## ==Compare== the change

Chiperus starts when you ask it to compare one registered project. It pins the spec, code and Plans revisions it compared, and records what it found in the kitchen's trail before moving on.

Chiperus compares every requirement in the spec, not only the changed ones, so approved work that is still unbuilt stays in view. A requirement is changed when it is new, or its text differs from the spec revision in its last outcome approval. Only a changed requirement needs a new approval.

| Finding | When |
|---|---|
| Met | Its named test exists at the compared code revision and passes. |
| Missing | Its status is `planned`, or its named test is absent, or the test runs and fails on the behaviour. |
| Unclear | Its text can be read more than one way, or its test cannot run for a reason outside the behaviour, such as a broken setup. Chiperus shows which. |
| Stated | Its status is `stated`: no test can fail it, so no card is written. |

Only a Missing requirement becomes work. One card can cover several requirements; it lists each one it serves.

```requirements
story: As the chef, I want work to start only where something is really missing, so that agents never build on a guess.
items:
  - { id: R-STC-1, when: "a requirement is found Unclear", then: "Chiperus shows why and writes no card for it", status: planned }
```

## ==Approve== the outcome

You approve the outcome at a pinned spec revision, and the checkout grant, as set out in [delegated authority](authority.md). Neither one alone admits work.

Each outcome approval covers one requirement: its ID, the digest of its text, and the spec revision. The approvals are kept one record per requirement in the plans, at `approvals/<requirement>.json` in the kitchen's [namespace](../jstack/plans.md#where-the-plans-live), so a card serving three requirements relies on three records. Approvals given in the old format, one `Requirement: REQ-…` line under a heading, are not carried over; each requirement is approved again in this format.

```requirements
story: As the chef, I want my approval to cover exactly what I approved, so that nothing starts on text I have not seen.
items:
  - { id: R-STC-2, when: only one of the outcome approval and the checkout grant exists, then: no card is written, test: neither owner decision alone can create a card on the private board }
  - { id: R-STC-3, when: a requirement changes after its outcome was approved, then: the change needs its own approval, test: an expanded requirement does not inherit approval }
```

## ==Write== the cards

jstack writes the cards through the [Plans writer](../jstack/plans.md#the-plans-writer), after checking the outcome, grant and scope again. Each card has a key that Chiperus chooses, unique within its menu, and keeps for good. Writing a card with the same menu and key updates that card; a new key writes a new one. Each card also carries its slices, its `dependsOn` cards, the paths it owns, and its checks.

Each check names an entry in the kitchen's [check list](api-contract.md#the-check-list) and the requirement it proves. For a requirement with a named test, the entry's `proves` must be that test. A card from a [Detective Chip](../detective-chip/README.md) finding may instead name a [Craft rule](../craft/README.md#code-style) by its ID. The chef owns Craft, so a rule needs no approval record of its own; the checkout grant still applies. jstack refuses a card if any check proves neither an approved requirement nor a Craft rule, if a check for a tested requirement doesn't run its test, or if any owned path is outside the grant.

Cards in one `publish_cards` call are written together or not at all. jstack checks every card first, and one refusal refuses the whole call. It then writes every card and the menu in one plans commit, so a crash leaves either all of them or none.

jstack cannot judge whether a card's words stay inside the outcome. The chef sees them on the board and refines them, and the reviewing cook checks each candidate against the approved outcome.

jstack keeps the chef's edits, active briefs, IDs and evidence, and reports conflicts instead of overwriting newer work. On writing, it records the card's snapshot: the digest of its words, slices, `dependsOn` cards, checks with their requirements, and owned paths, and of each approval it relies on. Writing a card again keeps its ID and the chef's edits, and records a new snapshot. Writing cards never starts a cook.

```requirements
story: As the chef, I want each approved card written once, so that an interruption never leaves a duplicate.
items:
  - { id: R-STC-4, when: writing cards is interrupted and run again, then: the same card is linked and no second card is written, test: replay links one proof-committed card after the menu write is interrupted }
  - { id: R-STC-7, when: "one card in a publish_cards call is refused, or the writer stops partway through a valid call", then: "the board shows either every card from that call or none of them", status: planned }
  - { id: R-STC-6, when: "a card has a check that proves neither an approved requirement nor a Craft rule, a check for a tested requirement that doesn't run its test, or an owned path outside the grant", then: "jstack refuses the card and writes nothing", status: planned }
```

## Admit to ==Ready==

Chiperus chooses each card's checks. The chef sees what was chosen on the card, and can cut or reword checks at any time, the same way a spec gets refined. That is not an approval, and work never waits for it. jstack only runs checks in the kitchen's check list at the commit the grant names. Chiperus then asks to admit the card. The Plans writer moves it from Ideas to Ready only when its snapshot still matches: the same words, slices, `dependsOn` cards, checks and owned paths, every check still in the list, and every approval still current. This records that the card may be worked. It does not start a cook. Checks follow the [candidate review rules](../jstack/architecture.md#review-and-land).

```requirements
story: As the chef, I want only current, approved cards to reach Ready, so that cooks never start on stale work.
items:
  - { id: R-STC-5, when: "anything in a card's snapshot changed since it was written", then: "admission to Ready is refused and the board is untouched; writing the card again keeps its ID and the chef's edits", status: planned }
```

## The ==checklist==

The [kitchen display](../dashboard/README.md) shows one checklist for the project, built from its menus, cards and evidence. It starts with what is ready next, what blocks it, and whether you need to decide anything.

```mermaid
flowchart LR
  accTitle: One card can serve two menus
  accDescr: Approving the checkout unblocks one shared lease card. The cook menu waits for its hand-in, and the display menu waits to show the lease.
  Approval["Approve the checkout<br/>Setup menu · verified"] --> Lease["Bind the signed lease<br/>Cook and display menus · ready"]
  Lease --> HandIn["Keep the exact hand-in<br/>Cook menu · waiting"]
  Lease --> Display["Show the active lease<br/>Display menu · waiting"]
```

