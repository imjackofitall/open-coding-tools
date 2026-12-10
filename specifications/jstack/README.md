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
  - later-levels.md
  - ../dashboard/README.md
  - ../craft/README.md
  - ../chiperus/README.md
updated: "2026-12-08"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What it ==is==

jstack is the toolkit every kitchen is built from. It owns the kitchen's rules, records, stations and leases, the checks that verify work, and the landing that puts work on main. It is not an agent or a process orchestrator. It decides nothing that Chiperus, Chipwarden, Detective Chip or a cook should decide. It refuses anything its rules don't allow.

Every change to a bound kitchen goes through jstack's broker, as one operation that is done once and recovers from a crash. [Chiperus](../chiperus/README.md) opens cooks, runs gates and lands through it. [Chipwarden](../chipwarden/README.md) reads kitchens and gives directions through it. [Detective Chip](../detective-chip/README.md) hands in her report through it. A cook checks its lease with it before every edit. The chef switches kitchens, approves outcomes and grants checkouts with it. Only the chef's key, a granted actor key, or a reviewer identity jstack issued authorises a write. The [architecture](architecture.md) says how, and the [API contract](api-contract.md) lists every route of levels 1 to 3. [Later levels](later-levels.md) holds the routes and rules of levels 4 to 6.

## Its part of the ==lifecycle==

jstack does the work inside parts 4 and 5 of [the lifecycle](../lifecycle/README.md), where a cook builds a slice and another cook reviews it before it lands. This diagram starts and ends with the lifecycle's hand-offs, in the same words.

```sequence
title: From opening a cook to a green main
desc: Chiperus asks jstack to open a cook. jstack records the operation, admits the launch with its path reservation, and its launcher runs the slice's check before it says go. The cook hands in, and jstack seals the candidate. Chiperus asks for the gates. jstack runs them, issues a reviewer identity, and binds the signed verdict to the candidate. It lands by evidence keys with one compare-and-swap, then runs the check on main.
cast:
  - { id: E, name: Chiperus, look: executive-chef }
  - { id: J, name: jstack's broker, look: audit }
  - { id: L, name: Launcher and watcher, look: mac }
  - { id: K, name: Writing cook, look: cook }
  - { id: R, name: Reviewing cook, look: session }
  - { id: P, name: Plans and main, look: board }
bands:
  - title: "4. A cook builds a slice"
    layer: 4
    steps:
      - { from: E, to: J, say: Open a cook on a slice }
      - { from: J, to: J, say: Record the operation before any effect }
      - { from: J, to: J, say: "Admitted, slice's paths reserved" }
      - { from: J, to: J, say: "Prepared: station, lease, brief, check" }
      - { from: J, to: L, say: Start launcher for the allocation }
      - { from: L, to: L, say: "Spawned: record process, open latch" }
      - { from: L, to: K, say: Brief and launch }
      - { from: K, to: L, say: Ready, reply: true }
      - { from: L, to: P, say: "Confirmed: card moves to Doing" }
      - { from: L, to: L, say: "Run the slice's check at base" }
      - { from: L, to: K, say: Baseline and go }
      - { from: K, to: L, say: Hand-in, reply: true }
      - { from: L, to: L, say: "Record finalise decision: yes" }
      - { from: J, to: J, say: "Seal, then give back lease" }
      - { from: J, to: E, say: Hand-in sealed, reply: true }
  - title: An overlapping launch is refused
    layer: 2
    steps:
      - { from: E, to: J, say: Open a slice on held paths, refused: true }
      - { from: J, to: E, say: "Refused, naming the holding slice", reply: true }
  - title: "5. The gates, another cook's review, and landing"
    layer: 1
    steps:
      - { from: E, to: J, say: Run the gates }
      - { from: J, to: J, say: Gates run on a clean copy }
      - { from: J, to: E, say: Gates passed, reply: true }
      - { from: E, to: J, say: Review this candidate }
      - { from: J, to: J, say: Issue reviewer identity outside lineage }
      - { from: J, to: R, say: Candidate to review }
      - { from: R, to: J, say: Signed verdict, reply: true }
      - { from: J, to: J, say: Bind verdict to the candidate }
      - { from: E, to: J, say: Land it }
      - { from: J, to: J, say: Recheck every evidence key }
      - { from: J, to: P, say: "Compare-and-swap main, check pending" }
      - { from: J, to: E, say: Landed, reply: true }
      - { from: J, to: J, say: Check on main passes }
      - { from: J, to: E, say: Main is green, reply: true }
```

## What it ==owns==

| Area | Where it is set out |
|---|---|
| Doing every write once, and recovering it | [Every write](api-contract.md#every-write) |
| Where each route commits, and how it can end | [Where each route commits](api-contract.md#where-each-route-commits) |
| Every route that can change a kitchen, every protected write, and the route manifest | [Every route that writes](api-contract.md#every-route-that-writes), [protected writes](api-contract.md#protected-writes) and [the route manifest](api-contract.md#the-route-manifest) |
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

jstack is built in levels, in the order Chiperus, Chipwarden and Detective Chip need them. Each level works on its own and is built on the one before. The build levels of Chiperus, Chipwarden and Detective Chip each name the jstack level they wait for. The [route manifest](api-contract.md#the-route-manifest) gives each route's first jstack level and first caller level for levels 1 to 3, and [later levels](later-levels.md) does the same for levels 4 to 6. Levels 1 to 3 are the ones to freeze first. What was moved out of them is listed [below](#after-the-freeze).

| Level | What works | Unblocks | Requirements |
|---|---|---|---|
| 1. Records | The broker. Every write is an operation that records its request, authority, expected versions and events before any effect, and recovers from its record, with one meaning of durable and one order of syncs. One broker-wide operation ID, replay keyed by caller and destination, lookups and the atomic fence, and receipts kept apart from outcomes. The event log in commit order, with its pending marker and wake notice. Chiperus's actor and its reads, `kitchen_status`, `read_trail` and `read_events`. Every write the chef signs as one named verb in one envelope. The binding, the Plans writer's core with typed calls and foreign commits, and the fenced, drained cutover, which makes only a fixture binding live. Every older route in a bound kitchen goes through the broker or refuses before any effect, `commit apply`, `hooks` and `jstack init` included. `init --image` and `init --remove` are the chef's operations, each committing at its installation marker. `integrate` refuses in a bound kitchen, and in an unbound project pushes only with the chef's signed `--push`. | Chiperus 1 | [R-JSTK-3](api-contract.md#r-jstk-3), [R-JSTK-10](api-contract.md#r-jstk-10), [R-JSTK-11](api-contract.md#r-jstk-11), [R-JSTK-12](api-contract.md#r-jstk-12), [R-JSTK-18](api-contract.md#r-jstk-18), [R-JSTK-19](api-contract.md#r-jstk-19), [R-JSTK-21](api-contract.md#r-jstk-21), [R-JSTK-22](api-contract.md#r-jstk-22), [R-JSTK-23](api-contract.md#r-jstk-23), [R-JSTK-45](api-contract.md#r-jstk-45), [R-JSTK-46](api-contract.md#r-jstk-46), and [R-PLANS-1 to R-PLANS-11, R-PLANS-14, R-PLANS-15, R-PLANS-18 to R-PLANS-21, R-PLANS-23 and R-PLANS-25](plans.md#build-levels). Accepted by [R-JSTK-37](api-contract.md#r-jstk-37) and [R-JSTK-40](api-contract.md#r-jstk-40). |
| 2. Stations and cooks | The kitchen switch, `read_board` with card and slice words, and card edits without split, merge or undo, with `scope` for a parked slice. Path reservations, so no two live slices own one file. A baseline run of each slice's check before its cook's first edit. The one launch through jstack's own launcher, with its fail-closed latch, a readiness handshake for every role, compensations, and one commit point, the confirmation that takes the card. A watcher that ends a launch's process group when its parent dies. The trust boundary checked at every launch, with a station repository that holds only its minimal object set and exposes no `.plans/` tree. Leases and heartbeats as broker actions. The card channel with request IDs, park, resume and reconcile, and the durable finalise decision, bound to its snapshot digest. Admission that checks a card when managed work starts, and leaves each existing Doing or Review card that fails unadmitted, with its reasons. The line check. `publish_cards` in one commit, card snapshots and `admit_card`, under today's one-spec approval. A real kitchen is bound from this level. | Chiperus 2 | [R-JSTK-1](api-contract.md#r-jstk-1), [R-JSTK-2](api-contract.md#r-jstk-2), [R-JSTK-4](api-contract.md#r-jstk-4), [R-JSTK-5](api-contract.md#r-jstk-5), [R-JSTK-6](api-contract.md#r-jstk-6), [R-JSTK-7](api-contract.md#r-jstk-7), [R-JSTK-13](api-contract.md#r-jstk-13), [R-JSTK-17](api-contract.md#r-jstk-17), [R-JSTK-20](api-contract.md#r-jstk-20), [R-JSTK-24](api-contract.md#r-jstk-24), [R-JSTK-32](api-contract.md#r-jstk-32), [R-JSTK-42](api-contract.md#r-jstk-42), [R-JSTK-43](api-contract.md#r-jstk-43), [R-PLANS-12, R-PLANS-13, R-PLANS-22 and R-PLANS-26](plans.md#build-levels), and Chiperus's [R-STC-2 and R-STC-4 to R-STC-8](../chiperus/spec-to-cards.md#write-the-cards). Accepted by [R-JSTK-38](api-contract.md#r-jstk-38) and [R-JSTK-40](api-contract.md#r-jstk-40). |
| 3. Gates, review and landing | Gate runs, the reviewing cook under a reviewer identity jstack issues, with the verifier changed to accept only that identity, and `land` by evidence keys with landing recovery and its operation's reflog marker. The check on main, owned by jstack, committed `pending` by the landing's compare-and-swap, with its barrier and its hold, and the one job jstack runs again by itself. One failure record per failure, and up to two corrections per budget key. Card moves, card verification on the move to Review, and look passes. Every run of a long job in its own folder, ending one of five ways, never reported running without a live process group, and retried only as a new attempt. | Chiperus 3 | [R-JSTK-15](api-contract.md#r-jstk-15), [R-JSTK-25](api-contract.md#r-jstk-25), [R-JSTK-26](api-contract.md#r-jstk-26), [R-JSTK-27](api-contract.md#r-jstk-27), [R-JSTK-31](api-contract.md#r-jstk-31), [R-JSTK-33](api-contract.md#r-jstk-33), [R-JSTK-34](api-contract.md#r-jstk-34), [R-JSTK-36](api-contract.md#r-jstk-36), [R-JSTK-41](api-contract.md#r-jstk-41), [R-JSTK-44](api-contract.md#r-jstk-44), and [R-PLANS-17](plans.md#build-levels). Accepted by [R-JSTK-39](api-contract.md#r-jstk-39) and [R-JSTK-40](api-contract.md#r-jstk-40). |
| 4. The Plans writer | The calls that write many records at once, through the writer's core from level 1. Per-requirement approvals, compare records, and splitting, merging and undoing cards. Detective Chip's waiting requests, launch, snapshot reads and report check. Report filing, proposals, `/fault`, and fault rows written from their sources. | Chiperus 4, Detective Chip 1 to 3 | [R-JSTK-9](later-levels.md#r-jstk-9), [R-PLANS-16 and R-PLANS-24](plans.md#build-levels), Chiperus's [R-STC-3](../chiperus/spec-to-cards.md#approve-the-outcome), and Detective Chip's [R-DC-1 to R-DC-7 and R-DC-9 to R-DC-16](../detective-chip/architecture.md#where-findings-go) |
| 5. Many kitchens | Chipwarden's actor and every Chipwarden route, the kitchen index, signed reads, revocation, kitchen events, `drift_check`, directions, cook limits, account cook slots, and Play Pen's launch on the one launch. | Chipwarden 1 to 4, Chiperus answering directions, Play Pen's cook launch | [R-JSTK-8](later-levels.md#r-jstk-8), [R-JSTK-16](later-levels.md#r-jstk-16), [R-JSTK-28](later-levels.md#r-jstk-28) |
| 6. Releases | Release preparation pinned to one commit, with the kitchen's check, the release checks, the checklist and its signed looks, and the publish command, all at that commit. The release baseline and the chef's signed release record. Run retention by `[runs] keep_days`. | Pinned release preparation for the chef | [R-JSTK-29](later-levels.md#r-jstk-29), [R-JSTK-30](later-levels.md#r-jstk-30), [R-JSTK-35](later-levels.md#r-jstk-35) |

Each of levels 1 to 3 is accepted by one scenario on real processes and by the shared crash test, as [acceptance by level](api-contract.md#acceptance-by-level) sets out. Each level is proved with only its own routes and the routes of the levels before it switched on.

Play Pen's launch arrives at level 5, not before. Until then, cooks open only through jstack's own launcher in Nodeterm, as [allocations](architecture.md#allocations) sets out.

## After the ==freeze==

These were moved out of levels 1 to 3, so that the first frozen levels carry only what a real card needs to go from Ready to landed.

| Moved out | Where it goes |
|---|---|
| Detective Chip's investigations, waiting requests and snapshots, and the pane's `/fault`, `/adopt` and `/dismiss` | Level 4, with [R-JSTK-9](later-levels.md#r-jstk-9) and R-PLANS-16 |
| Splitting, merging and undoing cards, by Chiperus or on the display, and Undo in the board's History | Level 4, with R-PLANS-24 |
| Run retention, which must respect release records | Level 6, with [R-JSTK-35](later-levels.md#r-jstk-35) |
| Phone delivery of `ask_chef` and `tell_chef` | No level yet. [Phone delivery (R-JSTK-14)](api-contract.md#r-jstk-14) stays outside the freeze gate. Until then the pane shows every question and report. |
| A repair's diagnosis and its trial of a new approach | No level yet. Levels 1 to 3 have one failure record per failure, and up to two corrections per stable budget key, each keeping the slice's approach. Before diagnosis and trial return, they need a rule for who picks the new approach, and a way to authorise the check that tells the two approaches apart. |
| Chiperus's pane checks | [R-CDISP-1 to R-CDISP-3](../chiperus/display.md#the-pane) stay at Chiperus level 1, but prove the pane, not authorised writes or landing. They are not freeze evidence. |
