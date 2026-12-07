---
title: jstack
summary: The shared toolkit every kitchen is built from. It owns the kitchen's rules, records, stations, verification and landing, and every change to a bound kitchen goes through it.
swipe: jstack
type: overview
status: partial
availability: The toolkit and manual station commands ship. Fixtures cover pinned macOS checks, sealed native hand-in and recovery of protected Git landing. The broker and the managed routes that Chiperus, Chipwarden and Detective Chip need are specified, not built. The build levels below say what is built first.
order: 60
related:
  - architecture.md
  - api-contract.md
  - plans.md
  - ../dashboard/README.md
  - ../craft/README.md
  - ../chiperus/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What it ==is==

jstack is the toolkit every kitchen is built from. It owns the kitchen's rules, records, stations and leases, the checks that verify work, and the landing that puts work on main. It is not an agent or a process orchestrator. It decides nothing that Chiperus, Chipwarden, Detective Chip or a cook should decide. It refuses anything its rules don't allow.

Every change to a bound kitchen goes through jstack's broker, as one operation that is done once and recovers from a crash. [Chiperus](../chiperus/README.md) opens cooks, runs gates and lands through it. [Chipwarden](../chipwarden/README.md) reads kitchens and gives directions through it. [Detective Chip](../detective-chip/README.md) hands in her report through it. A cook checks its lease with it before every edit. The chef switches kitchens, approves outcomes and grants checkouts with it. Only the chef's key or a granted actor key authorises a write. The [architecture](architecture.md) says how, and the [API contract](api-contract.md) lists every route.

## What it ==owns==

| Area | Where it is set out |
|---|---|
| Doing every write once, and recovering it | [Every write](api-contract.md#every-write) |
| Every route that can change a kitchen, and the route manifest | [Every route that writes](api-contract.md#every-route-that-writes) and [the route manifest](api-contract.md#the-route-manifest) |
| What a cook, a check or an investigator can reach | [The trust boundary](architecture.md#the-trust-boundary) |
| Stations, leases, the one launch and recovery | [Architecture](architecture.md#station-leases) and [allocations](architecture.md#allocations) |
| Sealing a hand-in, the gates, review, landing and evidence keys | [Review and land](architecture.md#review-and-land) and [evidence keys](architecture.md#evidence-keys) |
| The event log and records | [The event log](architecture.md#the-event-log) and [records](api-contract.md#records) |
| The plans, approvals and grants | [Private plans](plans.md) and [grants](architecture.md#grants) |
| Commands, arguments and results | [CLI contract](../../jstack/cli/CONTRACT.md) and [the CLI](api-contract.md#the-cli) |
| What jstack ships and what each kitchen supplies | [Kitchen interface](../../jstack/interface.md) and [kitchen settings](api-contract.md#kitchen-settings) |
| How a cook works inside a station | [Cook rules](../../jstack/worker.md) |
| How changes are chosen and proved | [Craft](../craft/README.md), [invariants](../../jstack/invariants/README.md) and [formal laws](../../jstack/formal/README.md) |
| Decisions and evidence | [Decision trail](../../jstack/trail/README.md) and the [kitchen display](../dashboard/README.md) |

## Build ==levels==

jstack is built in levels, in the order Chiperus, Chipwarden and Detective Chip need them. Each level works on its own and is built on the one before. The build levels of Chiperus, Chipwarden and Detective Chip each name the jstack level they wait for. The [route manifest](api-contract.md#the-route-manifest) gives each route's first jstack level and first caller level.

| Level | What works | Unblocks | Requirements |
|---|---|---|---|
| 1. Records | The broker. Every write is an operation that records its request, authority, expected versions and events before any effect, and recovers from its record. Replay keyed by caller and destination, lookups and the fence. The event log in commit order. Chiperus's actor. The binding, the Plans writer's core with typed calls, foreign commits and undo, and the fenced cutover. Every older route in a bound kitchen goes through the broker or refuses before any effect. `integrate` lands locally and pushes only with the chef's signed `--push`. | Chiperus 1 | [R-JSTK-3](api-contract.md#r-jstk-3), [R-JSTK-10](api-contract.md#r-jstk-10), [R-JSTK-11](api-contract.md#r-jstk-11), [R-JSTK-12](api-contract.md#r-jstk-12), [R-JSTK-14](api-contract.md#r-jstk-14), [R-JSTK-18](api-contract.md#r-jstk-18), [R-JSTK-19](api-contract.md#r-jstk-19), [R-JSTK-21](api-contract.md#r-jstk-21), [R-JSTK-22](api-contract.md#r-jstk-22), [R-JSTK-23](api-contract.md#r-jstk-23), and [R-PLANS-1 to R-PLANS-11, R-PLANS-14, R-PLANS-15, R-PLANS-18 to R-PLANS-21 and R-PLANS-23 to R-PLANS-25](plans.md#build-levels) |
| 2. Stations and cooks | The kitchen switch, card edits, the one launch through jstack's own launcher, a watcher that ends a launch's process group when its parent dies, the trust boundary checked at every launch, leases and heartbeats as broker actions, park, resume and reconcile, and the line check. | Chiperus 2 | [R-JSTK-1](api-contract.md#r-jstk-1), [R-JSTK-2](api-contract.md#r-jstk-2), [R-JSTK-4](api-contract.md#r-jstk-4), [R-JSTK-5](api-contract.md#r-jstk-5), [R-JSTK-6](api-contract.md#r-jstk-6), [R-JSTK-7](api-contract.md#r-jstk-7), [R-JSTK-13](api-contract.md#r-jstk-13), [R-JSTK-17](api-contract.md#r-jstk-17), [R-JSTK-20](api-contract.md#r-jstk-20), [R-JSTK-24](api-contract.md#r-jstk-24), [R-JSTK-32](api-contract.md#r-jstk-32), and [R-PLANS-12, R-PLANS-13 and R-PLANS-22](plans.md#build-levels) |
| 3. Gates, review and landing | Gate runs, the reviewing cook, `land` by evidence keys with landing recovery, repairs, the red-main hold, card moves, card verification and look passes. Every run of a long job in its own folder, ending one of five ways, never reported running without a live process group, kept for `[runs] keep_days`, and retried only as a new attempt. The investigator's waiting requests, launch, snapshot reads and report check. The chef's `integrate` refuses in a bound kitchen. | Chiperus 3, Detective Chip 1 | [R-JSTK-9](api-contract.md#r-jstk-9), [R-JSTK-15](api-contract.md#r-jstk-15), [R-JSTK-25](api-contract.md#r-jstk-25), [R-JSTK-26](api-contract.md#r-jstk-26), [R-JSTK-27](api-contract.md#r-jstk-27), [R-JSTK-31](api-contract.md#r-jstk-31), [R-JSTK-33](api-contract.md#r-jstk-33), [R-JSTK-34](api-contract.md#r-jstk-34), [R-JSTK-35](api-contract.md#r-jstk-35), [R-JSTK-36](api-contract.md#r-jstk-36), [R-PLANS-16 and R-PLANS-17](plans.md#build-levels), and Detective Chip's [R-DC-1, R-DC-2 and R-DC-9](../detective-chip/architecture.md#how-her-report-is-checked) |
| 4. The Plans writer | The calls that write many records at once, through the writer's core from level 1. Per-requirement approvals, compare records, `publish_cards` in one commit, card snapshots and admission, report filing, proposals, `/fault`, and fault rows written from their sources. | Chiperus 4, Detective Chip 2 and 3 | Chiperus's [R-STC-2 to R-STC-7](../chiperus/spec-to-cards.md#write-the-cards) and Detective Chip's [R-DC-3 to R-DC-7 and R-DC-10 to R-DC-16](../detective-chip/architecture.md#where-findings-go) |
| 5. Many kitchens | Chipwarden's actor and every Chipwarden route, the kitchen index, signed reads, revocation, kitchen events, `drift_check`, directions, cook limits, account cook slots, and Dog Pen's launch on the one launch. | Chipwarden 1 to 4, Chiperus answering directions, Dog Pen's cook launch | [R-JSTK-8](api-contract.md#r-jstk-8), [R-JSTK-16](api-contract.md#r-jstk-16), [R-JSTK-28](api-contract.md#r-jstk-28) |
| 6. Releases | Release preparation pinned to one commit, with the kitchen's check, the release checks, the checklist and its signed looks, and the publish command, all at that commit. The release baseline and the chef's signed release record. | Chiperus 5 | [R-JSTK-29](api-contract.md#r-jstk-29), [R-JSTK-30](api-contract.md#r-jstk-30), and Chiperus's [R-CREL-1 to R-CREL-3](../chiperus/api-contract.md#preparing-a-release) |

Each level is proved with only its own routes and those of the levels before it switched on. Every write's tests run in one shared crash test. It kills the broker before each effect, after each effect and before the reply. Then it restarts the broker and repeats the request, once with the same input and once with changed input. The crash test also races a competing writer and a grant change against each commit. It checks the refs, index, files, plans, records, processes, network calls and events, as well as the reply.

Dog Pen's launch arrives at level 5, not before. Until then, cooks open only through jstack's own launcher in Nodeterm, as [allocations](architecture.md#allocations) sets out.
