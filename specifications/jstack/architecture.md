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
| [Dog Pen](../dog-pen/README.md) | Cook launch and station reconcile, from level 5 |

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
| Cook slots | The kitchen's live cooks and reservations, and from level 5 the account's. Also the kitchen switch and every admission the switch governs. |
| Station | One station's lease, repository and hand-in |
| Landing | Main's ref, one landing at a time |
| Plans | Every commit to one plans repository |
| Event log | One kitchen's log, its pending marker and every point of no return in that kitchen |

A route takes the locks it needs in the order above and releases them in reverse. So two routes never wait on each other. A write to several kitchens' logs, such as cook limits, takes their event log locks in order of kitchen ID. A crash leaves a lock file behind. The broker removes it only after proving the process that held it has stopped.

The switch decides by admission. A gate run, review, landing or launch is admitted under the cook slots lock, where it reads the switch and records itself admitted. The chef's switch is written under the cook slots lock and then the plans lock. So an operation is admitted either before the switch, and finishes, or after it, and is refused. A plans write that the switch governs, such as filing a report, reads the switch under the plans lock and is ordered the same way.

## The event ==log==

Each kitchen has one event log in its records, with one line of JSON per event. Only the broker appends to it, under the event log lock. Each event names its record, its operation and its step within that operation. An operation's record lists every event it will append, by step, before any effect, as [every write](api-contract.md#every-write) sets out.

Order comes from commits. An operation passes each point of no return while it holds the event log lock. Just before, it writes its operation ID and the time to the log's pending marker. Just after, it appends that effect's events, each with the next sequence number and that time, and clears the marker. Every append happens under the same lock, and each holder first drains the marker. If the marker names an operation whose effect happened, the holder appends its missing events, then clears it. So at most one commit can be waiting for its events, and it is appended before any later one. A reader never sees a sequence number before an event that was committed earlier.

The log has an epoch ID that changes whenever the log is reset. An event is known by its epoch and sequence number, and across resets by its operation and step. Beside the log, a notice file holds only the epoch and the latest sequence number. jstack updates it after each append. A watcher can wake from it without reading the log. On start, the broker drops a last line that was only partly written, then rebuilds the notice file from the log.

An operation that stops partway has no final event until jstack has recovered it. jstack reports `interrupted` only once it has proved the operation changed nothing. Until then, it refuses any other landing on the same refs.

jstack never trusts a recorded `running`. A launch or a run whose record says it is running is reported so only after jstack has checked that its process group is alive. Every read that would say running does that check first, including a lookup, the line check and a run's status. At the start of every host call, jstack also checks every run its records show running. A run whose group is gone is recorded `interrupted` at that moment, with its event, once. This idea comes from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes), whose runner kept showing a killed run as running.

## The trust ==boundary==

A managed process reaches only what this table gives it. jstack checks each launch against it before the process starts, and refuses the launch if any protected thing is still reachable.

| Process | Git objects and metadata | Files | Inherited descriptors | Credentials | Network |
|---|---|---|---|---|---|
| Writing cook | Its own station repository, below | Its station, and temporary scratch space | 0 to 6, below | Only the model connection its launch gives it, held by Chipolata and never shown to the model | The model provider and the package registries |
| The cook's own check | As its cook | As its cook | 0 to 2. Chipolata never passes on 3 to 6. | None | None |
| Reviewing cook | A read-only station repository at the candidate, by the same rule | Its station, read-only, and scratch | 0 to 4 | Its model connection and its own actor key, both held by Chipolata | The model provider |
| Investigator | A read-only station repository at the pinned commit, by the same rule | Her station, read-only. Her shell writes only scratch. | 0 to 4 | Her model connection | The model provider. Her shell has none. |
| Checks in the protected runner, for gates, card verification, her findings and releases | A scratch clone of the pinned commit, by the same rule | That clone, inside a disposable virtual machine | 0 to 2 | None | None |
| Chiperus | Its file tools read the main checkout, but not `.git/jstack/`, `.stations/` or the plans root. Its shell has the same reach, under Seatbelt. | Its shell writes only scratch | Its pane's | Its actor key, held by Chipolata | The model provider. Its shell has none. |
| Chipwarden | None. Its file reads are routes, at main. | None of a kitchen's | Its pane's | Its actor key, held by Chipolata | The model provider |

A station repository is a standalone Git repository that the broker makes. It is not a linked worktree, so it shares no Git folder, object store, index, hooks or configuration with the main checkout. It has no alternates, no remote, no credential helper and no included configuration. It is shallow. Its history starts at the first integration ref commit whose tree holds no `.plans/`, which the binding records when it goes live, as in [the cutover](plans.md#cutover-from-today-s-board). It holds only that history up to its base, the commits fetched to merge main, and its own commits. Its only ref is its slice branch. Its hooks are the installed Git gates, which the cook cannot change.

Before a process starts, the broker checks that:

- the station repository is standalone and holds no object outside the set above
- no tree in it holds a `.plans/` path
- the sandbox profile denies the plans root, the main checkout's `.git/`, the kitchen's records, the private review store, the owner account folder, every other station and the chef's home folder
- the environment holds only the variables on the launch's fixed list, with no token, agent socket or password helper
- no descriptor above 6 will be inherited

If any of these fails, the launch is refused, and the steps before it are undone.

Lease checks and heartbeats are broker actions. A cook's lease lives in the kitchen's records, which it cannot reach. The cook checks its lease by sending `lease` on its card channel. Its launcher answers from the record, and records the time as the heartbeat. A file the cook writes can never stand in for a heartbeat.

## Station ==leases==

jstack owns the station's holder, heartbeat and repository. A quiet or expired lease does not prove that the former cook stopped. A manual lease change does not stop a process. A cook checks its lease before every edit. So a cook that wakes after its lease was taken back stops instead of editing. A cook whose channels have closed cannot check, so it stops too.

In an unbound project, the [station command contract](../../jstack/cli/CONTRACT.md) covers `new`, `lease`, `reclaim` and `done`, as today. In a bound kitchen, those verbs refuse, and the managed routes in the [manifest](api-contract.md#level-2-stations-and-cooks) take their place.

## Station ==recovery==

Parking stops a cook on purpose. jstack asks the cook to reach its next safe point. There the cook commits its work on its slice branch as `wip:` and exits. A station whose cook did that is **parked**. If the cook doesn't do it within `[team] park_minutes`, or its commit is refused, jstack stops its process group and leaves its files. That station is **dirty** until the chef commits or archives those files. A station whose cook sealed a hand-in, but whose lease release wasn't confirmed, is **unresolved**. It stays unresolved until the [managed hand-in](../chipolata/managed-hand-in.md) checks reconcile it. A station can be resumed once its old process group is proved gone and one of these holds:

- it is parked
- it holds a sealed candidate whose landing was refused
- its cook exited with nothing uncommitted

A dirty or unresolved station is never resumed.

`station reconcile` settles a station after its launch stops. The broker runs it when a launch reaches `stopped`. `park_cook` and `resume_cook` run it too. From level 5, Dog Pen calls it with its evidence of how the process exited. jstack proves the stop itself, from the launch record's process identity, as [allocations](#allocations) sets out. Before acting, it checks station ownership, the lease and the repository. If ownership is unknown, or the former cook may still write, jstack reports the station and leaves it alone.

| Established state | Action |
|---|---|
| A pass, a completed journal and the retained log for its HEAD | Seal the hand-in, as the managed hand-in does, and release the lease. `sealed`. |
| Clean, or a `wip:` commit | Release the lease. `released`. |
| Uncommitted or untracked work | Keep the repository and flag it. `dirty`. |
| Anything jstack can't prove | Leave it untouched and report it. `unresolved`. |

Reconciliation is safe to repeat, and it lands nothing. It never drops unsaved work or the last reference to an unintegrated commit.

Recovery checks a station's recorded cook the same way. A cook recorded as live counts as live only while its process group is alive, as [the event log](#the-event-log) sets out.

## ==Allocations==

Every process that works on a kitchen runs under an allocation, whether it is a cook, a reviewing cook or an investigator. The allocation names its station and its card or investigation. It names the repositories, paths and operations it may use. It also names the writes that the signed request behind it allows. jstack admits an allocation only within the kitchen's cook limit. Until level 5, that limit is the `kitchen.config` number. From level 5 it is the limit Chipwarden last set, and the allocation also needs a slot in the account's cook slots.

There is one launch, whoever starts it. Its launch record moves through these states, and each move is written before the next step begins.

```mermaid
stateDiagram-v2
  accTitle: The one launch
  accDescr: A launch is admitted, prepared, spawned, started and confirmed, then stopped. Before it is spawned, a failure undoes every step. After it is spawned, the slot stays charged until the process group is proved gone.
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

1. **Admitted.** Under the cook slots lock, jstack checks the signer, the grant, the binding, the switch, the limit and the card's admission. If any fails, the reply is `refused` and nothing else is written. If all hold, it writes the launch record with the allocation's ID, reserves the slot, and appends `launch started`.
2. **Prepared.** It makes or reuses the station repository and takes the lease. For a cook, it writes the brief and the check, and takes the card with one plans call. For an investigator, it writes the investigation record. Then it makes the trust boundary checks.
3. **Spawned.** The pane host starts the launcher with the allocation's ID. That is jstack's launcher in a Nodeterm pane from level 2, or `__project-launch-cook` in Dog Pen from level 5. The launcher checks that the record is `prepared`. It starts the cook's process group, whose first member is the watcher below, and records the process identity. This is the point of no return. From here, the slot stays charged until the group is proved gone.
4. **Started.** The launcher starts the cook in that group, with only descriptors 0 to 6, and records the cook's process ID.
5. **Confirmed.** The cook's first message on its card channel names its allocation. The launcher records `confirmed`, confirms the slot as a live cook, and appends `launch confirmed`. Only then does it answer the cook, and the cook does nothing before that answer. So a cook never works on a start that isn't recorded.
6. **Stopped.** When the cook exits or is stopped, the launcher records `stopping`. Once the group is proved gone, it records `stopped`, appends `launch stopped`, reconciles the station and gives back the slot.

A failure before `spawned` undoes the steps in reverse and records `undone`, with `launch failed`. It leaves alone a card that has changed since the launch took it, and reports it. A failure after `spawned` stops the group and keeps the slot, lease and allocation until the group is proved gone. A launcher that sees no confirmation within two minutes of `spawned` stops the group. A record left `prepared` for two minutes, because no pane started its launcher, is undone. If the launcher itself is gone, the next host call that takes the cook slots lock does both.

The process identity is the boot session ID, the launcher's process ID and start time, and the group's ID and its watcher's start time. The group is proved gone in any of three cases:

- The boot session has changed, since a restart ends every process.
- No live process is in the group.
- Every process in it started after the recorded watcher ended, which means the ID was reused.

Only the watcher, Chipolata and its approved check run in the group, and none of them leaves it.

A process that jstack starts never outlives its parent. Every launch and every [run](api-contract.md#runs) of a long job gets its own process group, and its first member is a watcher. The watcher ends the whole group when the jstack process that started it exits, whether that is a launcher or the host running a check. So a dead launcher or host never leaves a cook or a check running on its own, and recovery then finds the group gone. This idea comes from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes).

The launcher holds the other ends of the cook's channels, and nothing else does.

| Descriptor | Channel |
|---|---|
| 0 | The launch request, as one JSON object, then end of file |
| 1 and 2 | The cook's terminal |
| 3 and 4 | The hand-in pair. A writing cook sends one byte to finalise and gets one byte back, as [Chipolata's private launch](../chipolata/api-contract.md#private-jstack-launch-and-hand-in) does today. A reviewing cook sends its signed decision as one line of JSON and gets one line back. An investigator sends each report the same way. |
| 5 and 6 | A writing cook's card channel, one line of JSON each way, for `claim`, `suggest`, `log` and `lease`. A reviewing cook and an investigator have none. |

Dog Pen's descriptor 3 is not the cook's. Dog Pen passes `__project-launch-cook` its executable fence on descriptor 3. Before the launcher makes any channel, it moves the fence above descriptor 6 and marks it close-on-exec. It holds the fence until the cook's group is proved gone. So the fence never reaches the cook, and the cook's descriptor 3 is always its hand-in channel.

A restart under a new allocation gets new channels. jstack answers a repeated report from the investigation record, by its operation ID. A process started any other way has no channel, so it can never hand in.

Switch-off, revocation and a hand-in already finalising follow one rule each.

- **Switch-off** stops new admissions. A launch already admitted carries on to `confirmed` or fails, and Chiperus then parks it like any running cook. Finalising is not governed by the switch. A writing cook's hand-in still seals while the kitchen is off, and waits for the gates.
- **Revocation** of the binding or the checkout grant, or of the actor grant behind the allocation's request, ends the allocation. jstack refuses every request on its channels and stops its group. A finalise request not yet answered gets `0`, and nothing seals. One already answered `1` may already have committed, so jstack seals it from its evidence and records it as revoked. A revoked candidate never lands.
- **An investigator** is stopped by switch-off like a parked cook, and the stop is not counted. The switch decides at the plans commit whether her report is filed or refused, as [where findings go](../detective-chip/architecture.md#where-findings-go) sets out.

When the broker starts a host call that takes the cook slots lock, it settles every launch record by its state first.

| Found | What jstack does |
|---|---|
| `admitted` or `prepared`, older than two minutes | Undoes every step in reverse, then records `undone` |
| `spawned` or `started`, not confirmed within two minutes | Stops the group, then waits for it to be proved gone |
| `confirmed`, with the group alive | Nothing. The cook is live. |
| `spawned`, `started`, `confirmed` or `stopping`, with the group proved gone | Records `stopped`, appends `launch stopped`, reconciles the station and gives back the slot |

Dog Pen's launch is not available before level 5. At levels 2 to 4, cooks open in Nodeterm panes through jstack's own launcher, as Chiperus's [architecture](../chiperus/architecture.md#one-program-three-modes) has them. Dog Pen's two broker verbs need the account's cook slots and the installed broker's identity, which arrive at level 5. One launcher until then means one set of states to recover. Until level 5, Dog Pen's `cook` fails before any effect, because jstack has neither verb.

An investigator's allocation needs no card, brief, check or outcome approval, because it can change nothing but its report. It needs the kitchen's checkout grant, and a request signed by the kitchen's Chiperus, or by the chef for `jstack detective`.

## Pin the ==candidate==

jstack seals the authenticated [hand-in](../chipolata/managed-hand-in.md) before it releases the lease. The seal binds the project, card, repository, allocation and contributor history to the exact base, the full candidate SHA, the code pins and the accepted check revision. A normal lease release keeps the candidate eligible. A revoked or superseded allocation does not. jstack keeps its own copy of the Git objects of a live candidate. For a retired candidate, it keeps the sealed diff, IDs, findings, receipts and verdict readable after station cleanup.

## Review and ==land==

When a cook hands in, jstack runs the gates on a clean copy of the candidate. The gates are the kitchen's own check and its invariants. When they pass, the executive chef asks jstack for a reviewing cook, a [Chipolata](../chipolata/README.md) that did not write the candidate. jstack binds its verdict to the candidate before anything lands.

| Host operation | Contract |
|---|---|
| `handIn` | Seal a candidate for the verified allocation and return its ID. Replays return the same candidate. Keep Chipolata's existing hand-in protocol. Chipolata's own receipt is not independent evidence. |
| `getReview` | Return the pinned diff, findings, receipts, artefact references and verdict. A replacement SHA does not inherit evidence. |
| `recordReview` | Bind two things to the candidate and its exact accepted check revision. These are the gate receipt the broker issued, and an independent verdict from a reviewing cook. Never take independent approval from card text, a caller-supplied identity, any contributor, or a current or former holder of the allocation. |
| `landLocal` | Use the single protected ref update. Under the station and landing locks, recheck the grant, admitted scope, sealed allocation, exact current base and candidate, accepted check revision and current verdict, by their [evidence keys](#evidence-keys). Fast-forward to the exact approved commit or refuse. |

Every landing route in a bound kitchen uses this one mutation, or refuses. Until level 3 that is the chef's signed `integrate`, with the chef's signature in place of the gate receipt and verdict. From level 3 it is `land`, and `integrate` refuses. Publishing stays apart from landing, as [every route that writes](api-contract.md#every-route-that-writes) sets out.

The allocation records the permitted repositories, paths and operations. The reviewing cook checks behaviour and all newly reachable history against those limits and the approved outcome. The broker pins the trusted check definitions and executable inputs separately from the candidate. These include any script or fixture that defines the acceptance bar. Checks run on the exact code and dependency pins in the protected runner, as [the trust boundary](#the-trust-boundary) sets out, and never fall back to the host. An authorised change to a check needs an independent review against the original outcome, and fresh receipts.

Landings are serialised per repository. When a changed base needs a new commit, that new final commit needs its own gates and review. So does a commit that combines parallel slices for one outcome. Landing keeps unrelated dirty files. It refuses when the landing changes or overlaps a path with unsaved changes. It also refuses unauthorised submodule ref changes.

Before it touches refs, the index or the files, jstack records the operation with the old and new refs and the before and after content of every path the landing touches. The ref's compare-and-swap is the point of no return. After it, recovery finishes the index and files path by path, and leaves any path that holds neither its before nor its after content, as [recovery](api-contract.md#recovery) sets out. Ancestry alone does not prove a landing. A local landing does not add a records commit, rebuild, push, tag or publish. The host operations above run only in the broker. They are not cook commands.

## Evidence ==keys==

Each piece of evidence counts only for the exact things its key names. A changed part of the key means the evidence no longer counts, and is never carried over.

| Evidence | Its key |
|---|---|
| Gate receipt | The kitchen, the candidate SHA, its base SHA, the check revision the grant names, the digest of `jstack-checks.json` at that revision, and the runner image's digest |
| Current review | The candidate SHA, its base SHA, the check revision, the gate receipt's ID, and the reviewing allocation and its actor. It is current while it is neither withdrawn nor superseded. |
| Landing | The kitchen, the integration ref, main before and after, which must be the candidate SHA, the card and slice, the gate receipt's ID, the review's ID and the operation ID |
| Card verification | The card, the commit, the landing ID of every slice in the card's slice list at that commit, the check list revision, and for each check its ID, the digest of its text and its result. For a look check, the result is the chef's signed pass at that commit for that text. |

What makes evidence stop counting:

- **A superseded candidate.** A resume with `merge-main`, or any new commit on the slice, makes a new candidate. Its old gate receipt and review keep their old SHA, so they never count for it. A superseded candidate never lands.
- **A changed slice list.** Card verification counts only the slices in the card's current slice list. A slice added after a verification, or a split or merge that changes the list, means the card is verified again. A landing of a slice no longer in the list counts for nothing.
- **A changed check.** A new grant names a new check revision. A candidate not yet landed then needs fresh gates and review. For card verification, a check whose text or list entry changed has no result until it is run again, and a look needs the chef's pass for the new text.
- **A changed checklist.** For a release, the checklist's digest is in every look signature and in the `ready` record, so a changed checklist needs every look signed again.

A card moves to Review only with a landing key for every slice in its slice list. It moves to Done only with a card verification key at one commit that holds them all, whoever asks, the chef included.

## The Plans ==writer==

Every write to a bound kitchen's plans goes through the Plans writer, under the plans lock, as one commit per call. The plans branch is the authority for every read. A call is a list of typed mutations. Each names the version of the record it read. The writer checks every resulting card whole before it commits. [Private plans](plans.md#the-plans-writer) covers the writer, the two layouts, how jstack finds a kitchen's plans from its binding, who may read them, where evidence lives, and the cutover from today's board.

Before it writes live work or admits a managed allocation, jstack enforces the [outcome approval and the checkout grant](../chiperus/authority.md), the accepted checks and the [repair budget](../chiperus/README.md#when-a-repair-fails). It enforces them on `--serves` too.

## ==Grants==

| Grant | Signed by | Allows |
|---|---|---|
| Checkout grant | The chef | What one kitchen's Chiperus, cooks and Detective Chip may touch, at a pinned check revision |
| Outcome approval | The chef | One requirement's text at one spec revision, as in [spec to cards](../chiperus/spec-to-cards.md#approve-the-outcome) |
| Kitchen switch | The chef | Whether any gate run, review, landing or cook launch may be admitted |
| Actor grant | The chef | One kitchen's Chiperus, from level 1, or one installation of Chipwarden, from level 5, to sign its own requests, under a grant generation |

jstack checks every signature against the chef's key in `.git/jstack/owner.pub`. It checks an actor's signature against that actor's current grant, its role, its kitchen and the request's time, which must be within a minute. Raising a grant's generation retires every key under the old one.

Only the chef's key or a granted actor key authorises a write. The [route manifest](api-contract.md#the-route-manifest) names the one signer of every route, and no route accepts any other. An HMAC key in `.git/jstack/`, such as `card.key` or `chef.key`, authorises nothing in a bound kitchen, because any local process can read it.

A cook signs nothing. Its channels are capabilities. Only its launcher holds their other ends, and they close when its allocation ends. The allocation's record lists the exact writes that the signed request behind it allows. So a cook's write is authorised by the chef's or Chiperus's signature on that request. It stays authorised only while the allocation is live and the grant is current. Its writes are allowed only for its own card, candidate or investigation. A reviewing cook also signs its decision with its own actor key, so that its independence from the candidate can be checked.

Events, fault rows, stop records and the writes a recovery finishes take their authority from the operation they belong to. jstack writes only what a signed request or an allocation began.

Cooks run only as Chipolata under jstack's grant. Nothing else is launched under an allocation.

## Where cooks ==run==

Heavy builds go to the chef's own Macs, set up as self-hosted runners. A self-hosted runner never serves a public repository, because a fork's pull request could run code on it. The cloud only does what those Macs cannot, at a cost known before the run.

Every kitchen keeps three budgets in `kitchen.config`. They are nothing paid beyond GitHub Pro, a polite rate of GitHub API calls, and no telemetry to anything the chef did not ask for. [Where cooking happens](../../jstack/where-to-cook.md) has the detail.

## Copied into each ==kitchen==

A kitchen keeps its own copy of jstack, not a link. `sync` copies the shared parts in and records each file's hash, with jstack's version, in `kitchen/jstack.lock`. `check` refuses a copy edited in place and names the file. `sync` refuses to copy over the edit.

A fix to a shared part lands in jstack first, with its tests, and passes against every kitchen's sample data. Each kitchen then takes it with `sync`. A part a second kitchen needs moves into jstack. A part only one kitchen needs stays behind an adapter.
