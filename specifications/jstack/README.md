---
title: jstack
summary: The shared toolkit every kitchen is built from. It owns the kitchen's rules, records, stations, verification and landing, and is the one door every agent passes through.
swipe: jstack
type: overview
status: partial
availability: The toolkit and manual station commands ship. Fixtures cover pinned macOS checks, sealed native hand-in and recovery of protected Git landing. The managed routes the three agents need are specified, not built. The build levels below say what is built first.
order: 60
related:
  - architecture.md
  - api-contract.md
  - ../dashboard/README.md
  - ../craft/README.md
  - ../chiperus/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What it ==is==

jstack is the toolkit every kitchen is built from. It owns the kitchen's rules, its records, its stations and leases, the checks that verify work, and the landing that puts work on main. It is neither an agent nor a process orchestrator: it decides nothing an agent should decide, and it refuses anything its rules don't allow.

Every agent changes a kitchen only through jstack. [Chiperus](../chiperus/README.md) opens cooks, runs gates and lands through it. [Chipwarden](../chipwarden/README.md) reads kitchens and gives directions through it. [Detective Chip](../detective-chip/README.md) hands in her report through it. A cook checks its lease with it before every edit. The chef switches kitchens, approves outcomes and grants checkouts with it. The [architecture](architecture.md) says how, and the [API contract](api-contract.md) lists every route.

## What it ==owns==

| Area | Where it is set out |
|---|---|
| Stations, leases and recovery | [Architecture](architecture.md#station-leases) |
| Sealing a hand-in, the gates, review and landing | [Architecture](architecture.md#review-and-land) |
| The event log, operations and records | [Architecture](architecture.md#the-event-log) and [API contract](api-contract.md#records) |
| The plans, approvals and grants | [Private plans](plans.md) and [Architecture](architecture.md#grants) |
| Commands, arguments and results | [CLI contract](../../jstack/cli/CONTRACT.md) and [API contract](api-contract.md#the-cli) |
| What jstack ships and what each kitchen supplies | [Kitchen interface](../../jstack/interface.md) and [kitchen settings](api-contract.md#kitchen-settings) |
| How a cook works inside a station | [Worker rules](../../jstack/worker.md) |
| How changes are chosen and proved | [Craft](../craft/README.md), [invariants](../../jstack/invariants/README.md) and [formal laws](../../jstack/formal/README.md) |
| Decisions and evidence | [Decision trail](../../jstack/trail/README.md) and the [kitchen display](../dashboard/README.md) |

## Build ==levels==

jstack is built in levels, in the order the agents need it. Each level works on its own and is built on the one before. Each agent's own build levels say which jstack level they wait for.

| Level | What works | Unblocks | Requirements |
|---|---|---|---|
| 1. Records | Every write has an operation ID and replays safely. The trail has planned and result rows. Every record has its event in the kitchen's log, and records can be read by ID. Pushes reach the chef once. | Chiperus 1 | [R-JSTK-3](api-contract.md#r-jstk-3), [R-JSTK-10](api-contract.md#r-jstk-10), [R-JSTK-11](api-contract.md#r-jstk-11), [R-JSTK-12](api-contract.md#r-jstk-12), [R-JSTK-14](api-contract.md#r-jstk-14) |
| 2. Stations and cooks | The kitchen switch, the card check list, card edits, managed cook launch within the cook limit, parallel slices, park and resume, the line check, and launch and admission records. | Chiperus 2, Chipwarden 2 | [R-JSTK-1](api-contract.md#r-jstk-1), [R-JSTK-2](api-contract.md#r-jstk-2), [R-JSTK-4](api-contract.md#r-jstk-4), [R-JSTK-5](api-contract.md#r-jstk-5), [R-JSTK-6](api-contract.md#r-jstk-6), [R-JSTK-7](api-contract.md#r-jstk-7), [R-JSTK-13](api-contract.md#r-jstk-13) |
| 3. Gates, review and landing | Gate runs, the reviewing cook, local landing, repairs, the red-main hold, card moves and card verification as routes; the shipped landing and board writes refuse in a managed kitchen. The investigator's launch and report check. | Chiperus 3, Detective Chip 1 | [R-JSTK-9](api-contract.md#r-jstk-9), [R-JSTK-15](api-contract.md#r-jstk-15) |
| 4. The Plans writer | Per-requirement approvals, card writing in one commit, card snapshots and admission, finding routing, proposals and fault rows. | Chiperus 4, Detective Chip 2 and 3 | Chiperus's [R-STC-2 to R-STC-7](../chiperus/spec-to-cards.md#write-the-cards) and Detective Chip's [R-DC-3 to R-DC-5](../detective-chip/architecture.md#where-findings-go) |
| 5. Many kitchens | Actor grants, the kitchen index, signed reads, revocation, kitchen events, drift, directions, cook limits and cook slots. | Chipwarden 1 to 4, and Chiperus answering directions | [R-JSTK-8](api-contract.md#r-jstk-8), [R-JSTK-16](api-contract.md#r-jstk-16) |
| 6. Releases | Release preparation pinned to one commit, release records and staged builds. | Chiperus 5 | Chiperus's [R-CREL-1 to R-CREL-3](../chiperus/api-contract.md#preparing-a-release) |

Where a level has few requirements of jstack's own, the agents' requirements it unblocks are the tests that prove it.
