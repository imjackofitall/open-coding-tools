---
title: Building a kitchen
summary: How a repo builds its kitchen from jstack, in the order that removes the chef as meat proxy first, and how kitchens feed what they sharpen back into jstack.
order: 6
---

## In order

| Step | Delivers | Done when |
|---|---|---|
| 1 | Copy jstack in: `worker.md`, the decision trail, the lanes, the shared gates | `jstack check` passes |
| 2 | Knives: the fixed verbs, mapped onto what the repo already has | a fresh session reaches its first edit with no step from the chef |
| 3 | Hands, eyes and the map: the verification skill and its Feature Map | a cook drives one mapped feature end to end and keeps the evidence |
| 4 | The kitchen display: jstack's core, the kitchen's adapters and modules | `dash check` passes on the kitchen's real data |
| 5 | Invariants and statecharts: Bend 2 laws per part, TLA+ models for the kitchen's own states | proofs pass, charts regenerate, the chef accepted each law |
| 6 | The executive chef's loop on one real order with two cooks | every plate passes every lane, with a trail row each |
| 7 | Unattended runs | one night with no step from the chef; the report shows trails and charts |
| 8 | The sous chef's review | every new fault links the kitchen change that removed it |

## How kitchens improve jstack

```mermaid
flowchart TB
  K[A kitchen sharpens a knife] --> S[A second kitchen needs it]
  S --> J[It moves into jstack]
  J --> All[Every kitchen syncs it]
```

1. Kitchens copy jstack rather than link it, and record its version and file hashes. `jstack check` refuses a copied file that was edited in place: a change to a shared part lands in jstack first.
2. `jstack sync` copies a new version into a kitchen and lists what changed.
3. A knife or module that a second kitchen needs moves into jstack, with the kitchen-specific part behind an adapter.
4. A jstack change passes against every kitchen's fixtures, kept in jstack as sample data.
5. A kitchen's sous chef can propose a jstack change. The chef approves it.

## Layout of the jstack folder

```
jstack/
  worker.md            the kitchen rules every cook reads first (planned)
  executive-chef/      the loop skill and generic playbooks (planned)
  hooks/               the gates every kitchen keeps (five ship today)
  cli/                 the verb contract and shared helpers (planned)
  trail/               decision-trail script and header (planned)
  dashboard/           core and generic modules (planned)
```

The documentation, the source of truth for the interface, lives in `docs/jstack/`.
