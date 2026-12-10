---
title: Architecture
summary: How jstack keeps its promises. This page covers the broker, where records live, locks, the event log, the trust boundary, stations, the one launch, review and landing, evidence keys and grants.
swipe: Architecture
type: contract
status: partial
availability: Stations, leases, sealed hand-in and protected landing ship. The broker's operations, the event log, the trust boundary, the one launch, evidence keys and actor grants are specified, not built. The build levels on the overview say what is built first.
order: 61
related:
  - README.md
  - api-contract.md
  - plans.md
  - ../chiperus/architecture.md
  - ../chipwarden/architecture.md
  - ../detective-chip/architecture.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==parts==

jstack is not an agent or a process orchestrator. Every change to a bound kitchen goes through it. It decides nothing that Chiperus, Chipwarden, Detective Chip or a cook should decide.

| Part | What it is |
|---|---|
| CLI | `jstack.ts`, run by Bun, forwards each native verb to the installed tools in `.scratch/jstack-bin`. It never runs a second implementation. |
| Native tools | The Go executables `jstack`, `go-core`, `invariants`, `git-gate` and `tool-hooks`, installed once, with no build at launch. |
| Broker | The trusted host code that holds the locks and makes every protected write, each as one [operation](api-contract.md#every-write). It is not a daemon. Each host call first recovers what its locks guard, then does its own work. A launcher is a host process too, for as long as its cook runs. |
| Plans writer | The one route that writes a bound kitchen's plans, as [private plans](plans.md#the-plans-writer) sets out |
| Kitchen display | Reads the same records, and writes only through the broker, as the chef. It gives no separate route to landing. |

Who calls it, and through what:

| Caller | Through |
|---|---|
| The chef | The CLI and the kitchen display, signed with the chef's key where a route needs it |
| A cook | The channels its launch gives it, for its lease check, its card verbs and its hand-in |
| [Chiperus](../chiperus/README.md) | Its typed tools, each request signed with its actor key |
| [Chipwarden](../chipwarden/README.md) | Its typed tools, each request signed with its actor key, from level 5 |
| [Detective Chip](../detective-chip/README.md) | Her report and her snapshot reads, over her launch's channels |
| [Play Pen](../play-pen/README.md) | Cook launch and station reconcile, from level 5 |

The [route manifest](api-contract.md#the-route-manifest) lists every route, its signer and its level. [Every route that writes](api-contract.md#every-route-that-writes) lists every older way in, and what happens to each.

## Where records ==live==

| Place | Holds | Who can reach it |
|---|---|---|
| The code repository | Code, specs, `kitchen.config`, the check lists and `kitchen/` | The chef. Chiperus reads it. A station holds only part of its history, as [the trust boundary](#the-trust-boundary) sets out. |
| The plans | Cards, menus, approvals, proposals, reports, the trail and the fault log, in the kitchen's namespace of its plans checkout, as in [private plans](plans.md#where-the-plans-live) | The Plans writer. The chef, and Chiperus, Chipwarden and Detective Chip through routes, as in [who can read what](plans.md#who-can-read-what). Never a cook. |
| The kitchen's records | Operations, the event log, leases, allocations, launch records, landings, investigations and the kitchen switch, in `.git/jstack/` of the main checkout. Today some sit in `.scratch/orchestration/`, which this replaces. | The broker only |
| The private review store | Sealed hand-ins, gate receipts, verdicts and stored evidence | The broker only |
| The owner account | Actor grants, the kitchen index, cook limits and cook slots, in `~/Library/Application Support/jstack/` | The broker only |

Every process runs as the chef's macOS user, so the boundary is not the user. It is the sandbox each managed process runs in, which [the trust boundary](#the-trust-boundary) sets out.

## ==Locks==

Each shared record has one lock, and only the broker takes it.

| Lock | Guards |
|---|---|
| Old source | A kitchen's in-repo board, during its cutover. Every old writer holds it shared from its binding check to its commit, and the cutover's fence holds it alone, as [the cutover](plans.md#cutover-from-today-s-board) sets out. |
| Cook slots | The kitchen's live cooks and reservations, and from level 5 the account's. Also the kitchen switch, every revocation, every finalise decision, and every admission the switch governs. It is the revocation lock. |
| Station | One station's lease, repository and hand-in |
| Landing | Main's ref, one landing at a time, and the check on main's state |
| Plans | Every commit to one plans repository |
| Event log | One kitchen's log, its pending marker and every point of no return in that kitchen |

A route takes the locks it needs in the order above and releases them in reverse. So two routes never wait on each other. A write to several kitchens' logs, such as cook limits, takes their event log locks in order of kitchen ID. A crash leaves a lock file behind. The broker removes it only after proving the process that held it has stopped.

The switch decides by admission. A gate run, review, landing or launch is admitted under the cook slots lock, where it reads the switch and records itself admitted. The chef's switch is written under the cook slots lock and then the plans lock. So an operation is admitted either before the switch, and finishes, or after it, and is refused. A plans write that the switch governs, such as filing a report, reads the switch under the plans lock and is ordered the same way. A revocation is written under the cook slots lock too, so it is ordered the same way against every admission and every finalise decision.

## The event ==log==

Each kitchen has one event log in its records, with one line of JSON per event. Only the broker appends to it, under the event log lock. Each event names its record, its operation by the broker-wide ID, and its step within that operation. An operation's record lists every event it will append, by step, before any effect, as [every write](api-contract.md#every-write) sets out.

Order comes from commits. An operation passes each point of no return while it holds the event log lock. Just before, it writes its operation ID, the effect's step and the time to the log's pending marker, and makes the marker durable. Just after, it appends that effect's events, each with the next sequence number and that time, and clears the marker. Every append happens under the same lock, and each holder first drains the marker. If the marker names an operation whose effect happened, the holder appends its missing events, then clears it. So at most one commit can be waiting for its events, and it is appended before any later one. A reader never sees a sequence number before an event that was committed earlier. [What durable means](api-contract.md#what-durable-means) gives the syncs behind each step, and their order.

The log has an epoch ID that changes whenever the log is reset. An event is known by its epoch and sequence number, and across resets by its operation and step.

Beside the log, jstack keeps a wake notice. It is a file in the owner account, at `kitchens/<kitchen ID>/notice`, holding only the epoch and the latest sequence number. jstack rewrites it after each append. A reader can watch it and then call `read_events`; the file authorises nothing. Chiperus instead compares `kitchen_status` with its saved place on its 10-second tick. On start, the broker drops a last line of the log that was only partly written, then rebuilds the notice from the log.

An operation that stops partway has no final event until jstack has recovered it. jstack reports `interrupted` only once it has proved the operation changed nothing. Until then, it refuses any other landing on the same refs.

jstack never trusts a recorded `running`. A launch or a run whose record says it is running is reported so only after jstack has checked that its process group is alive. Every read that would say running does that check first, including a lookup, the line check and a run's status. At the start of every host call, jstack also checks every run its records show running. A run whose group is gone is recorded `interrupted` at that moment, with its event, once. This idea comes from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes), whose runner kept showing a killed run as running.

## The trust ==boundary==

A managed process reaches only what this table gives it. jstack checks each launch against it before the process starts, and refuses the launch if any protected thing is still reachable.

| Process | Git objects and metadata | Files | Inherited descriptors | Credentials | Network |
|---|---|---|---|---|---|
| Writing cook | Its own station repository, below | Its station, and temporary scratch space | 0 to 6, below | Only the model connection its launch gives it, held by Chipolata and never shown to the model | The model provider and the package registries |
| The cook's own check | As its cook | As its cook | 0 to 2. Chipolata never passes on 3 to 6. | None | None |
| Reviewing cook | A read-only station repository at the candidate, by the same rule | Its station, read-only, and scratch | 0 to 4 | Its model connection and its reviewer identity's key, both held by Chipolata | The model provider |
| Checks in the protected runner, for gates, card verification and the check on main | A scratch clone of the pinned commit, by the same rule | That clone, inside a disposable virtual machine | 0 to 2 | None | None |
| Chiperus | Its file tools read the main checkout, but not `.git/jstack/`, `.stations/` or the plans root. Its shell has the same reach, under Seatbelt. | Its shell writes only scratch | Its pane's | Its actor key, held by Chipolata | The model provider. Its shell has none. |

The investigator from level 4 and Chipwarden from level 5 are in [who else runs](later-levels.md#who-else-runs).

A station repository is a standalone Git repository that the broker makes. It is not a linked worktree, so it shares no Git folder, object store, index, hooks or configuration with the main checkout. It has no alternates, no remote, no credential helper and no included configuration. Its only ref is its slice branch. Its hooks are the installed Git gates, which the cook cannot change.

It holds a minimal object set, not trimmed history. At launch that is the base commit, its tree and its blobs, with the base recorded as a shallow boundary, so none of its parents is present. To merge a newer commit of the integration ref, jstack adds the commits between the station's base and that commit, with their trees and blobs. Each added commit whose parent is outside the set is recorded as a shallow boundary too. The station's own commits are the only others. Before the cook can see any object, jstack lists every object in the repository and checks that each one is in that set, and that no tree in it holds a `.plans/` path. So no station needs history from before the cutover, and a later commit that brought `.plans/` back is refused before it is exposed.

The rule is about what a station exposes, its trees, not about where a blob once sat. Git stores one blob for identical bytes, so a blob that once sat under `.plans/` may sit in the set at an allowed path. That exposes no plans record, because no tree in the set names a `.plans/` path.

Before a process starts, the broker checks that:

- the station repository is standalone and holds no object outside its minimal set
- no tree in it holds a `.plans/` path
- the sandbox profile denies the plans root, the main checkout's `.git/`, the kitchen's records, the private review store, the owner account folder, every other station and the chef's home folder
- the environment holds only the variables on the launch's fixed list, with no token, agent socket or password helper
- no descriptor above 6 will be inherited

If any of these fails, the launch is refused, and the steps before it are undone.

Lease checks and heartbeats are broker actions. A cook's lease lives in the kitchen's records, which it cannot reach. The cook checks its lease by sending `lease` on its card channel. Its launcher answers from the record, and records the time as the heartbeat. While a park is asked for, the answer also carries the park signal. A file the cook writes can never stand in for a heartbeat.

## Station ==leases==

jstack owns the station's holder, heartbeat and repository. A quiet or expired lease does not prove that the former cook stopped. A manual lease change does not stop a process. A cook checks its lease before every edit. So a cook that wakes after its lease was taken back stops instead of editing. A cook whose channels have closed cannot check, so it stops too.

In an unbound project, the [station command contract](../../jstack/cli/CONTRACT.md) covers `new`, `lease`, `reclaim` and `done`, as today. In a bound kitchen, those verbs refuse, and the managed routes in the [manifest](api-contract.md#level-2-stations-and-cooks) take their place.

## Station ==recovery==

Parking stops a cook on purpose. jstack asks the cook to reach its next safe point, in the answer to its next lease check. There the cook commits its work on its slice branch as `wip:`, sends `parked` with that commit, and exits. A station whose cook did that is **parked**. The cook may not do it within `[team] park_minutes`, or its commit may be refused. Then jstack stops its process group and leaves its files. That station is **dirty** until the chef commits or archives those files. A station can also have a `yes` finalise decision whose seal or lease release was not confirmed. That station is **unresolved** until the broker's reconcile settles it from that decision and the station's evidence, as [allocations](#allocations) sets out. A station can be resumed once its old process group is proved gone and one of these holds:

- it is parked
- it holds a sealed candidate whose landing was refused
- its cook exited with nothing uncommitted

An unresolved station is never resumed. A dirty station is resumed only once the chef keeps its work. He signs `station keep` naming its slice, allocation and exact HEAD. Under the cook slots lock, jstack checks the allocation, its stopped process group, the branch, HEAD, the station's identity and that the allocation has no seal, as for a release. It then commits every changed and untracked file, ignored files excepted, on the slice branch as `wip: kept after <allocation> stopped`, and the station is `parked`. If any changed path is outside the allocation's paths, it commits nothing, names those paths, and the station stays `dirty`. Keeping loses nothing and lands nothing: the next cook resumes from that commit, and review sees it as the slice's own work. The chef can sign `station release` for an unresolved station by naming its slice, allocation and exact HEAD. Under the cook slots lock, jstack checks the allocation, its stopped process group, the branch, HEAD and cleanliness, and that this allocation has no seal. The worktree and its `.git` directory must each match the device and inode recorded when the allocation was prepared. If no identities were recorded, the chef may sign both current identities for this release only. Adoption cannot override a recorded identity. Missing or mismatched identities refuse release. The durable release record gives the station state `released`, so Chiperus can resume it through the usual route. The repository, finalise decision and journal remain available.

`station reconcile` settles a station after its launch stops. The broker runs it when a launch reaches `stopped`. `park_cook` and `resume_cook` run it too. From level 5, Play Pen calls it with its evidence of how the process exited. jstack proves the stop itself, from the launch record's process identity, as [allocations](#allocations) sets out. Before acting, it checks station ownership, the lease and the repository. If ownership is unknown, or the former cook may still write, jstack reports the station and leaves it alone.

| Established state | Action |
|---|---|
| A `yes` finalise decision, with a pass, a completed journal and a retained log that all name its HEAD, this allocation, its base and its check revision, and with check inputs at that HEAD whose digest is the decision's snapshot digest | Seal that one candidate, as the managed hand-in does, and release the lease. `sealed`. |
| A `yes` finalise decision, with any of that evidence missing or not matching, a clean station with no hand-in included | Leave it untouched and report it. `unresolved`. |
| No finalise decision, or `no`, and clean, or a `wip:` commit | Release the lease. `released`. |
| No finalise decision, or `no`, with uncommitted or untracked work | Keep the repository and flag it. `dirty`. |
| Anything jstack can't prove | Leave it untouched and report it. `unresolved`. |

Reconciliation is safe to repeat, and it lands nothing. It never drops unsaved work or the last reference to an unintegrated commit.

Recovery checks a station's recorded cook the same way. A cook recorded as live counts as live only while its process group is alive, as [the event log](#the-event-log) sets out.

## ==Allocations==

Every process that works on a kitchen runs under an allocation, whether it is a cook, a reviewing cook or an investigator. The allocation names its station and its card or investigation. It names the repositories, paths and operations it may use. It also names the writes that the signed request behind it allows. jstack admits an allocation only within the kitchen's cook limit. Until level 5, that limit is the `kitchen.config` number. From level 5 it is the limit Chipwarden last set, and the allocation also needs a slot in the account's cook slots.

There is one launch, whoever starts it, for every role. Its launch record moves through these states, and each move is written before the next step begins.

```mermaid
stateDiagram-v2
  accTitle: The one launch
  accDescr: A launch is admitted, prepared, spawned, started and confirmed, then stopped. Before it is spawned, a failure runs its compensations and ends undone. After it is spawned, the slot stays charged until the process group is proved gone. The card is taken only at confirmation.
  [*] --> admitted
  admitted --> prepared
  admitted --> undone
  prepared --> spawned
  prepared --> undone
  spawned --> started
  started --> confirmed
  spawned --> stopping
  started --> stopping
  confirmed --> stopping
  stopping --> stopped
  undone --> [*]
  stopped --> [*]
```

1. **Admitted.** Under the cook slots lock, jstack checks the signer, the grant, the binding, the switch, the limit and, for a writing cook, the card's admission at the version the request names and its slice's [path reservation](#path-reservations). If any fails, the reply is `refused` and nothing else is written. If all hold, it writes the launch record with the allocation's ID, reserves the slot, answers `accepted`, and appends `launch started`.
2. **Prepared.** It makes or reuses the station repository and takes the lease. For a writing cook, it writes the brief and the check. For a reviewing cook, it issues the reviewer identity, as [grants](#grants) sets out. It does not touch the card. Then it makes the trust boundary checks. The record lists each step with its compensation.
3. **Spawned.** The pane host starts the launcher with the allocation's ID. That is jstack's launcher in a pane opened by whichever host Chiperus runs in, Nodeterm or Play Pen, from level 2, or `__project-launch-cook` in Play Pen from level 5. The launcher checks that the record is `prepared`, and that the binding and grants still hold. It starts the process group, whose first member is the watcher below. The watcher starts at a latch. It holds the read end of a pipe from the launcher and does nothing but wait on it. The launcher records the process identity, and only then writes to the latch. That record is the process start's point of no return. It is not the launch's commit point, which is confirmation. A launcher that dies before writing leaves the watcher reading end of file, and the watcher exits with nothing else ever started in the group. From here, the slot stays charged until the group is proved gone.
4. **Started.** Once the latch is open, the launcher starts Chipolata in that group, with only descriptors 0 to 6, and records its process ID. Chipolata reaches no model and touches no station file until the next step is done.
5. **Confirmed.** The cook's first message is `ready`, naming its allocation. A writing cook sends it on its card channel, and a reviewing cook on its hand-in channel. The launcher checks the binding and grants again. For a writing cook, it then takes the card under the cook slots and plans locks, with one plans commit at the card's version from admission. A card in Ready moves to Doing, and the slice is marked taken. That plans commit is the launch's commit point. If the card has changed since admission, or the binding or a grant has gone, the launch fails instead. Otherwise it records `confirmed`, confirms the slot as a live cook, and appends `launch confirmed`. For a writing cook, the launcher then runs the slice's check once at the station's base, in the group, under the check's own time limit, and records the baseline. A check that ran records its outcome, passed or failed, and its output. A check that could not run, or timed out, records `blocked` with its output. The launcher checks the binding and grants again, then answers `go`, carrying the baseline. With `blocked` it answers `stop` instead, the group ends, and the station is released with the reason, which Chiperus reports rather than resumes. A kill before `go` is recovered as a kill after `confirmed`, and the resumed cook's launch runs the baseline again. So every cook starts from a run of the real check, and its first failure is known before its first edit. A reviewing cook takes no card, so its commit point is the `confirmed` record. The cook does nothing before `go`. So a cook never works on a start that isn't recorded, and a card never moves for a launch that did not start.
6. **Stopped.** When the cook exits or is stopped, the launcher records `stopping`. Once the group is proved gone, it records `stopped`, appends `launch stopped`, reconciles the station, retires any reviewer identity and gives back the slot. The stop is jstack's own operation, with the launch as its parent, so `launch stopped` never changes how the launch ended.

A failure before `spawned` runs the compensations in reverse, records `undone`, and appends `launch failed`, final. Each compensation has its precondition. The lease is given back only while this allocation still holds it. A station made for this launch is removed only while it holds nothing but its base. Anything else is left as it is and named. A failure after `spawned` stops the group, and keeps the slot, lease and allocation until the group is proved gone. Then it records `stopped` and appends `launch failed`, final. A launcher that sees no `ready` within two minutes of `spawned` stops the group. A record left `prepared` for two minutes, because no pane started its launcher, is undone. If the launcher itself is gone, the next host call that takes the cook slots lock does both.

The process identity is the boot session ID, the launcher's process ID and start time, and the group's ID and its watcher's start time. The group is proved gone in any of three cases:

- The boot session has changed, since a restart ends every process.
- No live process is in the group.
- Every process in it started after the recorded watcher ended, which means the ID was reused.

Only the watcher, Chipolata and its approved check run in the group, and none of them leaves it.

A process that jstack starts never outlives its parent. Every launch and every [run](api-contract.md#runs) of a long job gets its own process group, and its first member is a watcher. The watcher ends the whole group when the jstack process that started it exits, whether that is a launcher or the host running a check. So a dead launcher or host never leaves a cook or a check running on its own, and recovery then finds the group gone. This idea comes from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes).

The launcher holds the other ends of the cook's channels, and nothing else does.

| Descriptor | Channel |
|---|---|
| 0 | The launch request, as one JSON object, then end of file. For a reviewing cook it carries the reviewer identity's private key, which Chipolata holds and never shows the model. |
| 1 and 2 | The cook's terminal |
| 3 and 4 | The hand-in pair. A writing cook sends one byte to finalise and gets one byte back, as [Chipolata's private launch](../chipolata/api-contract.md#private-jstack-launch-and-hand-in) does today. A reviewing cook sends `ready`, then its signed decision, each as one line of JSON with a request ID, and gets one line back for each. |
| 5 and 6 | A writing cook's card channel, one line of JSON each way. Each request is `{request, verb, ...}`, and its answer names the same `request`. The verbs are `ready`, `claim`, `suggest`, `log`, `lease` and `parked`. A reviewing cook has none. |

A request ID is unique within its allocation, and means nothing outside it. A card write is keyed by the allocation and its request ID. A repeat with the same body gets the first answer and writes nothing, and a repeat with another body is refused as a conflict.

Park is signalled in the answer to a lease check. While a park is asked for, every `lease` answer holds `park` with its deadline. The cook commits its work at its next safe point as `wip:`, sends `parked` with that commit, and exits. The launcher records the answer, and stops the group itself only once the deadline has passed.

A restart under a new allocation gets new channels. A process started any other way has no channel, so it can never hand in.

Switch-off, revocation and a hand-in already finalising follow one rule each.

- **Switch-off** stops new admissions. A launch already admitted carries on to `confirmed` or fails, and Chiperus then parks it like any running cook. Finalising is not governed by the switch. A writing cook's hand-in still seals while the kitchen is off, and waits for the gates.
- **Revocation** of the binding or the checkout grant, or of the actor grant behind the allocation's request, is written under the cook slots lock. It ends the allocation. jstack refuses every later request on its channels and stops its group. A launch not yet confirmed fails.
- **Finalising** decides under the same lock. When a writing cook asks to finalise, the launcher takes the cook slots lock, checks the binding, the grants, the allocation and that the launch is `confirmed`, and writes the finalise decision, `yes` or `no`. The decision holds the allocation, its base, the check revision and the checked snapshot's digest. A `no` records the reason. If the grant holds but the launch is not confirmed, the reason names its current state. The launcher makes the record durable, lets the lock go, and only then sends its byte. So a revocation is written either before the decision, which is then `no` and seals nothing, or after it. A `yes` may already have led to a commit, so jstack seals it from its evidence and records it as revoked. A revoked candidate never lands.
- **Recovering a finalise** seals at most one candidate. jstack reads the allocation's one finalise record. With `no`, or with none, it seals nothing. With `yes`, it seals the station's HEAD only if the pass, the completed journal and the retained log all name that HEAD, this allocation, its base and its check revision, and the check inputs at that HEAD give the decision's snapshot digest. jstack works out that digest itself, the way the cook's check did. Anything else is recorded `unresolved`, and nothing seals. That includes a clean station with no hand-in, since a cook can stop after a durable `yes` and before its commit. [Station reconcile](#station-recovery) follows the same rule.

When the broker starts a host call that takes the cook slots lock, it settles every launch record whose operation has no live claim, by its state, first. A launch whose operation has a live claim is left to the process that holds it. Before anything else, jstack looks on the plans branch for the launch's card commit, by its operation trailer.

| Found | What jstack does |
|---|---|
| `admitted` or `prepared`, older than two minutes, or `spawned` with no process identity | Runs the compensations in reverse, then records `undone` and appends `launch failed` |
| `spawned` or `started`, with the launch's card commit on the plans branch | The launch committed. Records `confirmed`, confirms the slot, and appends the `card` and `launch confirmed` events. Then as for `confirmed`, below. |
| `spawned` or `started`, with no card commit, not confirmed within two minutes | Stops the group, then waits for it to be proved gone |
| `confirmed`, with the group alive | Nothing. The cook is live. |
| `spawned` or `started`, with no card commit, and the group proved gone | Records `stopped`, appends `launch failed`, reconciles the station and gives back the slot |
| `confirmed` or `stopping`, with the group proved gone | Records `stopped`, appends `launch stopped`, reconciles the station and gives back the slot |

Play Pen's launch is not available before level 5. At levels 2 to 4, cooks open through jstack's own launcher in a pane of the host Chiperus runs in: a Nodeterm pane through Nodeterm's shim, or a Play Pen pane through Play Pen's `open_pane`, as Chiperus's [architecture](../chiperus/architecture.md#one-program-three-modes) has them. Play Pen's two broker verbs need the account's cook slots and the installed broker's identity, which arrive at level 5. One launcher until then means one set of states to recover. Until level 5, Play Pen's `cook` fails before any effect, because jstack has neither verb.

The investigator's allocation from level 4, and Play Pen's fence on descriptor 3 from level 5, are in [who else runs](later-levels.md#who-else-runs).

### Where a launch ==commits==

A launch has one commit point, confirmation. For a writing cook it is the plans commit that takes the card. For a reviewing cook it is the `confirmed` record. Before it, the card never changes. After it, the launch is never undone, and ends `confirmed` even when the cook stops before `go`. Recording the process identity comes earlier, and is the process start's point of no return. Past it, jstack never undoes the start. It stops the group and waits for proof that the group is gone.

The host call that admits the launch does steps 1 and 2. The launcher does steps 3 to 6. A kill of the launcher also ends its group, because the watcher ends the group when the launcher exits.

| Killed | What recovery finds | Outcome |
|---|---|---|
| Before the launch record is durable | No launch record | Nothing happened. A repeat is admitted afresh. |
| After `admitted`, during prepare | `admitted`, with each prepare step it passed | Compensations in reverse, `undone`, `launch failed` |
| After `prepared`, before the process identity is recorded | `prepared`, or `spawned` with no identity. A watcher already started reads end of file at its latch and exits. | As above |
| After the process identity, before `ready` reaches the launcher | `spawned` or `started`. The group ends with the launcher. | Once the group is proved gone, `stopped` and `launch failed`. Reconcile settles the station and gives back the lease and slot. The card is unchanged. |
| After `ready`, before the card's plans commit | `started`, with no card commit | As above |
| After the card's plans commit, before `confirmed` | `started`, with the card commit and its operation trailer on the plans branch | The launch committed. Recovery records `confirmed`, confirms the slot, and appends the `card` and `launch confirmed` events. Once the group is proved gone, it records `stopped` and appends `launch stopped`. The card stays in Doing with its slice taken. The station holds no work from this cook, so reconcile records it `released`, and Chiperus resumes it. |
| After `confirmed`, before `go` | `confirmed`, with the group gone | Any missing event is appended, then as the row above from `stopped` |
| After `go` | `confirmed` | The cook is live, or stops as any cook does |

A launch inside `request_review` follows the same table without a card. Its kill before `confirmed` ends `launch failed`, and after it ends `confirmed` and then `stopped`.

### Path ==reservations==

Each writing slice holds the paths its card owns, so no two cooks write the same file. A path is a file or a folder, and a folder holds everything under it. Two claims overlap when one is the other or lies under it.

jstack writes the reservation with the launch record, under the cook slots lock, at admission. It refuses a launch whose slice would overlap a path another slice holds, naming that card and slice, before any other effect. That covers launches still being admitted, other slices of the same card, and parked, dirty or unresolved stations, since their work can come back. Each slice reserves its card's whole path set, so one card's slices run one after another. A resume, a replacement and a correction before landing keep their slice's reservation, so they are never refused by it. A correction after landing, for a failed check on main, takes the reservation again like any launch, and is refused if another slice now holds a path, with one exception. While main is on hold for that slice, the correction takes over a path held only by another slice's sealed, unlanded candidate. That candidate cannot land while main is held, and once the fix lands it is refused `main-moved` and merges main as [Chiperus](../chiperus/architecture.md) sets out, so refusing the fix would leave main held for good. A `card_edit` with `scope` is checked against the reservations in the same way.

A slice gives its paths back when its card is archived and its station removed, from level 2, or when it lands, from level 3. Each release is written under the cook slots lock with the operation that causes it, so a crash leaves the reservation either held or released. Then the next slice that needs the paths may start. A slice taking over paths another slice released starts from a base that holds that slice's landed work. A card's `dependsOn` cards are checked at admission too: a card is refused while any of them is not Done.

## Pin the ==candidate==

jstack seals the authenticated [hand-in](../chipolata/managed-hand-in.md) before it releases the lease. The seal binds the project, card, repository, allocation and contributor history to the exact base, the full candidate SHA, the code pins and the accepted check revision. A normal lease release keeps the candidate eligible. A revoked or superseded allocation does not. jstack keeps its own copy of the Git objects of a live candidate. For a retired candidate, it keeps the sealed diff, IDs, findings, receipts and verdict readable after station cleanup.

## Review and ==land==

When a cook's hand-in is sealed, Chiperus asks jstack to run the gates with `run_gates`, and jstack runs them on a clean copy of the candidate. The gates are the kitchen's own check and its invariants. When they pass, the executive chef asks jstack for a reviewing cook, a [Chipolata](../chipolata/README.md) that did not write the candidate. jstack binds its verdict to the candidate before anything lands.

| Host operation | Contract |
|---|---|
| `handIn` | Seal a candidate for the verified allocation and return its ID. Replays return the same candidate. Keep Chipolata's existing hand-in protocol. Chipolata's own receipt is not independent evidence. |
| `getReview` | Return the pinned diff, findings, receipts, artefact references and verdict. A replacement SHA does not inherit evidence. |
| `recordReview` | Bind two things to the candidate and its exact accepted check revision. These are the gate receipt the broker issued, and an independent verdict from a reviewing cook, signed with the reviewer identity jstack issued for that review. Never take independent approval from card text, a caller-supplied identity, any contributor, or a current or former holder of the allocation. |
| `landLocal` | Use the single protected ref update, with the operation's reflog entry. Under the station and landing locks, recheck the grant, admitted scope, sealed allocation, exact current base and candidate, accepted check revision, current verdict and the state of the check on main, by their [evidence keys](#evidence-keys). Fast-forward to the exact approved commit or refuse. |

Every landing route in a bound kitchen uses this one mutation, or refuses. That route is `land`, from level 3. Before level 3 a bound kitchen lands nothing, and `integrate` refuses there at every level. Publishing stays apart from landing, as [every route that writes](api-contract.md#every-route-that-writes) sets out.

The allocation records the permitted repositories, paths and operations. The reviewing cook checks behaviour and all newly reachable history against those limits and the approved outcome. The broker pins the trusted check definitions and executable inputs separately from the candidate. They are the gate policy's `checks` and its `bundle` folder at the grant's check revision. They include any script or fixture that defines the acceptance bar. Checks run on the exact code and dependency pins in the protected runner, as [the trust boundary](#the-trust-boundary) sets out. They never fall back to the host. An authorised change to a check needs three things: a new grant naming a new check revision, an independent review against the original outcome, and fresh receipts. So a candidate can never weaken the checks that judge it.

Landings are serialised per repository. When a changed base needs a new commit, that new final commit needs its own gates and review. So does a commit that combines parallel slices for one outcome. Landing keeps unrelated dirty files. It refuses when the landing changes or overlaps a path with unsaved changes. It also refuses unauthorised submodule ref changes.

Before it touches refs, the index or the files, jstack records the operation with the old and new refs and the before and after content of every path the landing touches. The ref's compare-and-swap is the point of no return. Its reflog entry names the operation, so recovery can tell jstack's own move from someone else's move to the same commit. After it, recovery finishes the index and files path by path, and leaves any path that holds neither its before nor its after content, as [recovery](api-contract.md#recovery) sets out. The same compare-and-swap commits the check on main as `pending`, and that check then runs as its own operation, as [the check on main](api-contract.md#the-check-on-main) sets out. Ancestry alone does not prove a landing. A local landing does not add a records commit, rebuild, push, tag or publish. The host operations above run only in the broker. They are not cook commands.

## Evidence ==keys==

Each piece of evidence counts only for the exact things its key names. A changed part of the key means the evidence no longer counts, and is never carried over.

| Evidence | Its key |
|---|---|
| Gate receipt | The kitchen, the candidate SHA, its base SHA, the check revision the grant names, the digest of `jstack-checks.json` at that revision, and the runner image's digest |
| Current review | The candidate SHA, its base SHA, the check revision, the gate receipt's ID, and the reviewing allocation and its reviewer identity. It is current while it is neither withdrawn nor superseded. |
| Landing | The kitchen, the integration ref, main before and after, which must be the candidate SHA, the card and slice, the gate receipt's ID, the review's ID and the operation ID |
| Check on main | The landing, the landed commit, the check revision, the digest of `jstack-checks.json` and its `bundle` folder at that revision, and the runner image's digest |
| Card verification | The card, the commit, the landing ID of every slice in the card's slice list at that commit, the check list revision, and for each check its ID, the digest of its text and its result. For a look check, the result is the chef's signed pass at that commit for that text. |

What makes evidence stop counting:

- **A superseded candidate.** A resume with `merge-main`, or any new commit on the slice, makes a new candidate. Its old gate receipt and review keep their old SHA, so they never count for it. A superseded candidate never lands.
- **A changed slice list.** Card verification counts only the slices in the card's current slice list. A slice added after a verification, or a split or merge that changes the list, means the card is verified again. A landing of a slice no longer in the list counts for nothing.
- **A changed check.** A new grant names a new check revision. A candidate not yet landed then needs fresh gates and review. For card verification, a check whose text or list entry changed has no result until it is run again, and a look needs the chef's pass for the new text.

A card moves to Review only with a landing key for every slice in its slice list. It moves to Done only with a card verification key at one commit that holds them all, whoever asks, the chef included.

## The Plans ==writer==

Every write to a bound kitchen's plans goes through the Plans writer, under the plans lock, as one commit per call. The plans branch is the authority for every read. A call is a list of typed mutations. Each names the version of the record it read. The writer checks each record the call changes against its record rules before it commits. A card's admission rules are checked when managed work is admitted, not on every write. [Private plans](plans.md#the-plans-writer) covers the writer, the two layouts, how jstack finds a kitchen's plans from its binding, who may read them, where evidence lives, and the cutover from today's board.

Before it writes live work or admits a managed allocation, jstack enforces the [outcome approval and the checkout grant](../chiperus/authority.md), the accepted checks and the [repair budget](../chiperus/README.md#when-a-repair-fails). It enforces them on `--serves` too.

## ==Grants==

| Grant | Signed by | Allows |
|---|---|---|
| Checkout grant | The chef | What one kitchen's Chiperus, cooks and Detective Chip may touch, at a pinned check revision |
| Outcome approval | The chef | Until level 4, one spec's requirement lines at one spec revision, in today's one-spec form, by `jstack approve spec`. From level 4, one approval per requirement, for that requirement's text at one spec revision, by `jstack approve requirement`, as in [spec to cards](../chiperus/spec-to-cards.md#approve-the-outcome). Every route at a level checks the form that level uses. |
| Kitchen switch | The chef | Whether any gate run, review, landing or cook launch may be admitted |
| Launch approval | The chef | Which runner image, cook agent and cook model jstack may launch with, by `jstack init --image`. It counts only while the installation marker holds its installation ID. |
| Actor grant | The chef | One kitchen's Chiperus, from level 1, or one installation of Chipwarden, from level 5, to sign its own requests, under a grant generation |
| Reviewer identity | jstack, for one reviewing allocation, under Chiperus's signed `request_review` | That allocation to sign its decisions on one candidate, until the allocation stops |

jstack checks every signature against the chef's key in `.git/jstack/owner.pub`. It checks an actor's signature against that actor's current grant, its role, its kitchen and the request's time, which must be within a minute. Raising a grant's generation retires every key under the old one.

Only the chef's key, a granted actor key or an issued reviewer identity authorises a write. The [route manifest](api-contract.md#the-route-manifest) names the one signer of every route, and no route accepts any other. An HMAC key in `.git/jstack/`, such as `card.key` or `chef.key`, authorises nothing in a bound kitchen, because any local process can read it.

A writing cook signs nothing, and a reviewing cook signs only its decision. A cook's channels are capabilities. Only its launcher holds their other ends, and they close when its allocation ends. The allocation's record lists the exact writes that the signed request behind it allows. So a cook's write is authorised by the chef's or Chiperus's signature on that request. It stays authorised only while the allocation is live and the grant is current. Its writes are allowed only for its own card, candidate or investigation.

A reviewer identity is the one key a reviewing cook signs with. jstack makes a fresh key pair when it prepares a reviewing allocation. It records the public key in the allocation record, with the candidate and the candidate's contributor lineage. The lineage is every allocation that wrote a commit between the candidate's base and the candidate, as their seals record them. jstack refuses to issue an identity to an allocation in that lineage. The private key reaches Chipolata on descriptor 0, and Chipolata holds it where the model never sees it. jstack accepts a decision signed with it only for that candidate, and only while the allocation lives. When the allocation is proved stopped, jstack marks the identity retired, and no signature under it counts again. So a verdict's independence is checked from records jstack wrote, never from a name the cook gives. This replaces today's reviewer registration signed by the chef's key, and needs a change to jstack's verifier, as [what exists today](api-contract.md#what-exists-today) sets out. A registration of that kind is refused in a bound kitchen.

Events, fault rows, stop records and the writes a recovery finishes take their authority from the operation they belong to. jstack writes only what a signed request or an allocation began.

Cooks run only as Chipolata under jstack's grant. Nothing else is launched under an allocation.

## Where cooks ==run==

Heavy builds go to the chef's own Macs, set up as self-hosted runners. A self-hosted runner never serves a public repository, because a fork's pull request could run code on it. The cloud only does what those Macs cannot, at a cost known before the run.

Every kitchen keeps three budgets in `kitchen.config`. They are nothing paid beyond GitHub Pro, a polite rate of GitHub API calls, and no telemetry to anything the chef did not ask for. [Where cooking happens](../../jstack/where-to-cook.md) has the detail.

## Copied into each ==kitchen==

A kitchen keeps its own copy of jstack, not a link. `sync` copies the shared parts in and records each file's hash, with jstack's version, in `kitchen/jstack.lock`. `check` refuses a copy edited in place and names the file. `sync` refuses to copy over the edit.

A fix to a shared part lands in jstack first, with its tests, and passes against every kitchen's sample data. Each kitchen then takes it with `sync`. A part a second kitchen needs moves into jstack. A part only one kitchen needs stays behind an adapter.
