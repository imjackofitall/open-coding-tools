---
title: Architecture
summary: How jstack keeps its promises. Its parts, where its records live, the event log, stations and allocations, review and landing, the Plans writer and grants.
swipe: Architecture
type: contract
status: partial
availability: Stations, leases, sealed hand-in and protected landing ship. The event log, allocations for every agent, the Plans writer and actor grants are specified, not built. The build levels on the overview say what is built first.
order: 61
related:
  - README.md
  - api-contract.md
  - ../chiperus/architecture.md
  - ../chipwarden/architecture.md
  - ../detective-chip/architecture.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## The ==parts==

jstack is neither an agent nor a process orchestrator. It is the one door every agent passes through to change a kitchen, and it decides nothing an agent should decide.

| Part | What it is |
|---|---|
| CLI | `jstack.ts`, run by Bun, forwards each native verb to the installed tools in `.scratch/jstack-bin`. It never runs a second implementation. |
| Native tools | The Go executables `jstack`, `go-core`, `invariants`, `git-gate` and `tool-hooks`, installed once, with no build at launch. |
| Host | The trusted process that holds the locks and does every protected write: sealing a hand-in, recording a verdict, landing, and writing the plans. |
| Plans writer | The one route that writes cards, menus, approvals, proposals and fault rows. The CLI and the [kitchen display](../dashboard/README.md) both write through it. |
| Display | Reads the same records. It grants no separate route to land changes. |

Who calls it:

| Caller | Through |
|---|---|
| The chef | The CLI and the display, signed with the chef's key where a route needs it |
| A cook | `station lease` before each edit, and the hand-in channels from its launch |
| [Chiperus](../chiperus/README.md) | Its typed tools, each one a managed route |
| [Chipwarden](../chipwarden/README.md) | Its typed tools, each request signed with its actor key |
| [Detective Chip](../detective-chip/README.md) | Her report, over her launch's hand-in channels |
| [Dog Pen](../dog-pen/README.md) | Cook launch, and reconciling stations after a process exits |

## Where records ==live==

| Place | Holds | Who can reach it |
|---|---|---|
| The code repository | Code, specs, `kitchen.config`, the check lists and `kitchen/` | Every station, at its own commit |
| The plans | Cards, menus, approvals, proposals, the trail and the fault log, in `.plans/` or a separate private plans checkout | The Plans writer, and agents reading through routes |
| The kitchen's records | Operations, the event log, allocations, launch records, landings, investigations and the kitchen switch, in `.git/jstack/` of the main checkout. Today some sit in `.scratch/orchestration/`, which this replaces. | The host only |
| The private review store | Sealed hand-ins, receipts and verdicts | The host only |
| The owner account | Actor grants, the kitchen index, cook limits and cook slots, in `~/Library/Application Support/jstack/` | The host only |

No cook's sandbox reaches the last three.

## ==Locks==

Each shared record has one lock, and only the host takes it.

| Lock | Guards |
|---|---|
| Cook slots | The account's live cooks and reservations |
| Station | One station's lease, worktree and hand-in |
| Landing | Main's ref, one landing at a time |
| Plans | Every plans commit |
| Event log | Operation records, sequence numbers and the log itself |

A route takes the locks it needs in that order and releases them in reverse, so two routes never wait on each other. A crash leaves a lock file behind. The host removes it only after proving the process that held it has stopped.

## The event ==log==

Each kitchen has one event log in its records, one line of JSON per event, appended to only by the host under the event log lock. jstack writes a record first, then, under that lock, gives its event the next sequence number and appends it. Each event names its record, its operation and its step within that operation. The log has an epoch ID that changes whenever the log is reset, so an event is known by its epoch and sequence number, and across resets by its operation and step. Beside the log, a notice file holds only the epoch and latest sequence number, updated after each append, so a watcher can wake without reading the log.

On start, under the event log lock, jstack drops a last line that was only partly written, rebuilds the notice file from the log, and appends the event for any record that no event names, once.

An operation that stops partway has no final event until jstack has reconciled it. jstack reports `interrupted` only once it has proved the operation changed nothing, and refuses any other landing on the same refs until then.

## Station ==leases==

jstack owns the station's holder, heartbeat and Git state. A quiet or expired lease is not proof that the former worker stopped. A manual lease change does not stop a process. A cook checks its lease before every edit, so a cook that wakes after its lease was taken back stops instead of editing. See the [station command contract](../../jstack/cli/CONTRACT.md) for `new`, `lease`, `reclaim` and `done`.

## Station ==recovery==

Parking stops a cook on purpose. jstack asks the cook to reach its next safe point: it commits its work on its slice branch as `wip:` and exits. A station whose cook did that is **parked**. One whose cook didn't within `[team] park_minutes`, or whose commit was refused, has its process stopped and its files left: it is **dirty**, and stays so until the chef commits or archives those files. One whose cook had sealed a hand-in but whose lease release wasn't confirmed is **unresolved**, and stays so until the [managed hand-in](../chipolata/managed-hand-in.md) checks reconcile it. Only a parked station can be resumed.

Cleanup is manual today. In the proposed architecture, [Dog Pen](../dog-pen/README.md) asks jstack to reconcile after a worker exit or at startup. It supplies process evidence: the process ID from the launch record and how it exited. jstack checks station ownership, active leases and the worktree before acting. If ownership is unknown or the former worker may still write, report the station and leave it alone.

| Established state | Action |
|---|---|
| Active cook, writing or reviewing | Keep the worktree. |
| Uncommitted or untracked work | Keep the worktree and flag it for recovery. |
| Unintegrated commits, no unsaved files | Keep the branch. Reclaim the worktree only if no process or lease needs it. |
| Integrated, or abandoned and clean | Reclaim only after proving ownership, checking Git and confirming no process or lease needs it. |

Reconciliation is safe to repeat and does not land changes. Before reassigning a station, prove the former worker has stopped or can no longer write. Never drop unsaved work or the last reference to an unintegrated commit.

## Pin the ==candidate==

Seal the authenticated [hand-in](../chipolata/managed-hand-in.md) before releasing the lease. Bind the project, card, repo, allocation and contributor history to the exact base, full candidate SHA, code pins and accepted check revision. Normal release preserves eligibility; revoked or superseded allocations do not. Independently retain the Git objects of a live candidate. For retired candidates keep the sealed diff, IDs, findings, receipts and disposition readable after station cleanup.

## Review and ==land==

When a cook hands in, jstack runs the gates on a clean copy of the candidate: the kitchen's own check and its invariants. When they pass, the executive chef asks jstack for a reviewing cook, a [Chipolata](../chipolata/README.md) that did not write the candidate, and its verdict is bound to the candidate before anything lands.

| Host operation | Contract |
|---|---|
| `handIn` | Seal a candidate for the verified allocation and return its ID. Replays return the same candidate. Keep Chipolata's existing hand-in protocol; its own receipt is not independent evidence. |
| `getReview` | Return the pinned diff, findings, receipts, artefact references and disposition through the existing CLI or card view. A replacement SHA does not inherit evidence. |
| `recordReview` | Bind broker-issued check results and an independent verdict from a reviewing cook to the candidate and exact accepted check revision. Reject card text, caller-supplied identities, any contributor, and current or former holders of the allocation as sources of independent approval. |
| `landLocal` | Use the single protected ref update. Under repo and station locks, recheck the grant, admitted scope, sealed allocation, exact current base and candidate, accepted check revision and current independent disposition. Fast-forward to the exact approved commit or refuse. |

Today a slice lands with `jstack integrate <slice>`. It merges main in if main has moved, tests the result on a clean copy, then fast-forwards local main to that commit. It may then add a merge holding only recognised record paths, and a records commit. It refuses uncommitted changes, a conflict or a failing suite. Unless given `--no-push` it also pushes main, which the glossary keeps apart from landing as publishing, and leaves to the chef. In a managed kitchen it refuses, and `landLocal` lands instead.

The allocation records the permitted repos, paths and operations. The reviewing cook checks behaviour and all newly reachable history against those limits and the approved outcome. The broker pins trusted check definitions and executable inputs independently of the candidate, including any script or fixture that defines the acceptance bar. Run on the exact code and dependency pins in local isolation, without access to the host, external network, plans or credentials, and without host fallback. Authorised changes to checks need independent review against the original outcome and fresh receipts. On this path, post-landing `card verify` consumes evidence; it does not issue pre-landing authority.

Every managed landing route uses the same private mutation or refuses. Writable worktrees must not give workers access to protected refs, the integration checkout or trusted evidence. Serialise per repo. A changed base that requires a new commit, or composition of parallel slices for one outcome, requires review and checks of the new final commit. Preserve unrelated dirty files; refuse overlaps and unauthorised submodule ref changes.

Record an operation ID and intended old and new refs before touching refs, index or worktree. After interruption, reconcile those states and the recorded operation before another landing on those refs. Ancestry alone is not proof of landing. Repair the plans record from the reconciled receipt without another ref move. Local landing does not add a records commit, rebuild, push, tag or publish. `integrate --no-push` is not this gate. The operations describe the trusted host, not new public routes or cook commands.

## ==Allocations==

Every process that works on a kitchen runs under an allocation: a cook, a reviewing cook or an investigator. The allocation names its station, its card or investigation, and the repos, paths and operations it may use. jstack admits one only within the kitchen's cook limit: the `kitchen.config` number, or once Chipwarden shares cooks, the limit it last set and a slot reserved in the account's cook slots. A launch record ties the allocation to the process started for it, and a stop record follows once the process is confirmed stopped. Only then is the allocation's slot given back.

A launch runs in this order, under the cook slots lock: check the kitchen is on, its binding isn't revoked and the limit has room; admit the allocation and reserve its slot; take the station's lease; write the brief and the check; take the card; start the process; confirm the slot. If any step fails, jstack undoes the steps before it in reverse, so the card, lease, allocation and slot are as they were. The kitchen switch and a change of limit take the same lock, so a launch either starts within the state before the change or is refused.

A process launched for an allocation gets two inherited channels, descriptor 3 for its hand-in and descriptor 4 for jstack's answer. A cook uses them as [Chipolata's managed hand-in](../chipolata/api-contract.md) does today: a one-byte request to finalise and a one-byte answer, with the evidence checked from its durable records. An investigator sends each report as one line of JSON and gets one line of JSON back; a restart under a new allocation gets new channels, and a repeated report is answered from the investigation record by its operation ID. A process started any other way has no channel, so it can never hand in.

## The Plans ==writer==

Every write to the plans goes through the Plans writer, under the plans lock, as one commit per call: a `publish_cards` call, a filed report, an approval, a proposal's state. A crash leaves the whole call written or none of it. The commit names the operation ID, so a replay finds it and writes nothing new.

The writer keeps the chef's edits, active briefs, IDs and evidence, and reports a conflict instead of overwriting newer work. It refuses any write that the [checkout grant and outcome approvals](../chiperus/authority.md) do not allow.

## ==Grants==

| Grant | Signed by | Allows |
|---|---|---|
| Checkout grant | The chef | What one kitchen's agents may touch, at a pinned check revision |
| Outcome approval | The chef | One requirement's text at one spec revision, as in [spec to cards](../chiperus/spec-to-cards.md#approve-the-outcome) |
| Kitchen switch | The chef | Whether any gate run, review, landing or cook launch may start |
| Actor grant | The chef | One installation of Chipwarden, or one kitchen's Chiperus, to sign its own requests, under a grant generation |

jstack checks every signature against the chef's key in `.git/jstack/owner.pub`, or for an actor, against its current grant. Raising a grant's generation retires every key under the old one.

## Stage build ==artefacts==

`stageBuild(candidate, run)` accepts only trusted outputs of a registered build at the pinned SHA and dependency pins, with fresh build outputs. The trusted runner seals the assets before cleanup. The manifest binds the SHA, code pins, version, run, and every intended asset's size and SHA-256. Store the bundle outside both Git repos and run cleanup; put its ID and manifest digest on the card. A replacement candidate cannot reuse the bundle.

The sealed bytes are inspectable locally before landing. Staging does not require landing or authorise release. The separate authorised release checks the landing receipt, intended tag target and the exact retained bytes before upload.

## Where cooks ==run==

Every cook works in a sandbox the kitchen writes and no cook relaxes. It may reach its own station, the package registries and GitHub, and nothing else: not the chef's home folder, secrets or another station. Heavy builds go to the chef's own Macs, set up as self-hosted runners. A self-hosted runner never serves a public repository, because a fork's pull request could run code on it. The cloud only does what those Macs cannot, at a cost known before the run.

Every kitchen keeps three budgets in `kitchen.config`: nothing paid beyond GitHub Pro, a polite rate of GitHub API calls, and no telemetry to anything the chef did not ask for. [Where cooking happens](../../jstack/where-to-cook.md) has the detail.

## Copied into each ==kitchen==

A kitchen keeps its own copy of jstack, not a link. `sync` copies the shared parts in and records each file's hash, with jstack's version, in `kitchen/jstack.lock`. `check` refuses a copy edited in place and names the file, and `sync` refuses to copy over the edit.

A fix to a shared part lands in jstack first, with its tests, and passes against every kitchen's sample data. Each kitchen then takes it with `sync`. A part a second kitchen needs moves into jstack; a part only one kitchen needs stays behind an adapter.

## Private ==plans==

This is a proposal. A one-card pilot proves writing cards and replay, not managed allocation or landing.

Projects with the same authorised readers share one standalone private plans repository. Namespaces distinguish projects, not Git permissions. Owner registration resolves the canonical code repo and integration ref, plans Git root and project namespace. All card and evidence consumers use that identity, never the selected board or working directory.

CLI and display write through one trusted plans writer. Reconcile records and preserve write proofs and owner controls before switching both together; make the old source read-only and remove managed fallback and private-plan links. Plan writes never move code refs or change code checkouts. No plans gitlink, mount or credentials in a code-only checkout or runner. Keep executable checks and fixtures with code; keep bulky evidence outside Git under equivalent access controls.

Before writing live work or granting a managed allocation, jstack enforces [outcome admission and the checkout grant](../chiperus/authority.md), accepted checks and the [repair budget](../chiperus/README.md#when-a-repair-fails), including on `--serves`. Current work-item guides describe the shipped path, not another approval gate for this proposal.
