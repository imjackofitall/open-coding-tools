---
title: API Contract
summary: How jstack does each write once, every route that can change a kitchen, and the one route manifest, by level, that the chef, cooks, Chiperus, Chipwarden and Detective Chip build against.
swipe: Contract
type: contract
status: partial
availability: The CLI verbs in the CLI contract ship. The broker, its operation records and the managed routes below are specified, not built. The last section lists the code each one starts from.
order: 62
related:
  - README.md
  - architecture.md
  - plans.md
  - ../chiperus/api-contract.md
  - ../chipwarden/api-contract.md
  - ../detective-chip/api-contract.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

This contract says how [jstack](README.md) does each write once. It lists every route that can change a kitchen. It gives the one manifest of routes that the chef, cooks, Chiperus, Chipwarden and Detective Chip call. The contracts of [Chiperus](../chiperus/api-contract.md), [Chipwarden](../chipwarden/api-contract.md) and [Detective Chip](../detective-chip/api-contract.md) hold the exact shapes each of them sends and receives. The [architecture](architecture.md) says how the broker keeps these promises.

Everything on this page holds for a kitchen with a managed-project binding. An unbound project has no broker and no managed caller. Its shipped tools stay as the [CLI contract](../../jstack/cli/CONTRACT.md) has them, except that `integrate` pushes nothing without the chef's signature, as [every route that writes](#every-route-that-writes) sets out.

## The ==CLI==

The [CLI contract](../../jstack/cli/CONTRACT.md) is the reference for every shipped verb, its arguments and its refusals. Every verb takes `--json` and answers with one envelope, holding `verb`, `exit`, `ok`, `data`, `errors` and `sources`. Every error has a `code`, a `message` and a `fix`, which is the exact next command to run.

| Exit | Means |
|---|---|
| `0` | Done, or passed |
| `1` | Ran, and found issues |
| `2` | Could not run. Nothing changed. |
| `3` | Refused. Nothing changed. |

There is no flag that skips a refusal. A new CLI verb in the manifest below uses the same envelope and codes, and adds the operation's broker-wide ID and its events to `data`.

The model tools of Chiperus, Chipwarden and Detective Chip reach jstack as managed routes. Each answers one of four shapes, and every caller handles all four. `operation` is the caller's own operation ID. `id` is the broker-wide ID that [every write](#every-write) sets out.

| Shape | Means |
|---|---|
| `{operation, id, status: "done", result}` | It finished. |
| `{operation, id, status: "accepted", receipt}` | jstack has recorded it and carries it on. The receipt says what it admitted, and never changes. The outcome arrives later, as the operation's final event. |
| `{operation, id, status: "open"}` | The operation is recorded and is still being admitted or recovered. Nothing is decided yet. Ask again, or wait for its events. |
| `{operation, id, status: "refused", code, reason, next}` | It ended without its effect. Nothing it would have changed has changed. Only its own operation record may be written. |

A read answers `done` or `refused` and writes nothing, except a lookup that fences, as [replay](#replay) sets out. Play Pen's two broker verbs answer with one bare JSON object, as [level 5](later-levels.md#level-5-many-kitchens) sets out.

## Every ==write==

A write is one operation. Its caller chooses the operation ID. jstack keys the operation by the caller, the destination and the ID together. The caller is the chef's key, one actor, one allocation, or jstack itself. The destination is one kitchen, or the owner account for an account-wide write such as an actor grant or cook limits. So two callers can use the same ID without meeting, and an ID always means one thing to the caller that chose it.

The three parts make one broker-wide ID, written `<destination>/<caller>/<ID>`. The caller part is `chef`, an actor's role such as `chiperus`, `alloc-` followed by the allocation ID, or `jstack`. It names the role, not the key, so a new grant generation keeps every ID it had. Every reply, record and event names the operation by its broker-wide ID, so the operations of two callers can never share an event key. An operation that jstack starts by itself, such as the [check on main](#the-check-on-main) after a landing, takes a fresh ID under `jstack`, and names as its parent the operation that began it.

Before any effect, jstack writes the operation record and makes it durable. It holds:

| Field | Holds |
|---|---|
| `id`, `caller`, `destination`, `route`, `parent` | The broker-wide ID, its parts, the route, and the operation it carries on from, if any |
| `request` | The normalised request. That is every field after defaults, with each name resolved to the ID jstack checked, such as the kitchen, the card or the candidate. Bulky inputs are held by digest in the private review store. The request's digest decides whether a repeat is the same request. |
| `authority` | The signature, and by digest the grant and its generation, the binding, the approvals, the allocation and the switch record it was checked against |
| `expects` | The version of each record, ref and checkout path it will change, as it read them |
| `effects` | Each effect in order, compensations included, with what it changes, its precondition, its state before and after, and whether it has passed its point of no return |
| `events` | Each event the operation will append, by step |
| `claim` | The live process carrying it, and when that process last renewed its claim |
| `receipt` | The first reply, once given. It never changes. |
| `outcome` | The final result, written once, with the final event. For a route that answers `done` or `refused`, the outcome is the receipt. |

Each kind of effect has one point of no return. Before it, the effect has not happened. After it, the effect has happened, whatever else is left to do.

| Effect | Point of no return | How recovery tells whether it happened |
|---|---|---|
| The first record of an operation, or a fence | The exclusive create of the key's operation record | The record exists |
| A record in the kitchen's records or the owner account | The rename that replaces the file | The file's content digest |
| A plans commit | The compare-and-swap of the plans branch | The branch holds the commit with the operation's trailer |
| A landing | The compare-and-swap of the integration ref. The same update writes a reflog entry whose message is `jstack land` and the broker-wide ID. | The ref is at the new commit, and its newest reflog entry is the move from the old commit to the new one with that message. Anything else is someone else's move, even with the ref at the same commit. |
| The index and files of a checkout, after a landing or a plans commit | None. They are a view that follows the ref. | Each touched path against its before and after content, below |
| A process start | Recording the process identity, while the group's watcher waits at its latch | The launch record and the process table, as in [allocations](architecture.md#allocations) |
| A finalise decision | The rename of the allocation's finalise record, under the cook slots lock | The record's content |
| A publication | Starting the push | The remote ref, read back |

jstack passes each point of no return while it holds the kitchen's event log lock, and appends that effect's events before it lets the lock go, as [the event log](architecture.md#the-event-log) sets out. So events take their order from the order of commits.

A compensation undoes an earlier effect of the same operation, such as giving back the slot of a launch that failed. It is an effect like any other. The record lists it before it runs, with its own precondition, which is that the thing still holds the state the earlier effect left. A compensation whose precondition fails is not run. jstack records what it found instead, leaves the thing as it is, and names it in the outcome. Only the [one launch](architecture.md#allocations) has compensations.

### What ==durable== means

A write is durable once a power cut can no longer take it back. jstack lets nothing depend on a write, and reports nothing about it, until it is durable. On macOS every sync below is a full sync, `F_FULLFSYNC`.

| Write | Made durable by |
|---|---|
| A record file, such as an operation record, a launch record, a finalise decision or the pending marker | Writing a temporary file in the same folder, syncing it, renaming it into place, then syncing the folder. An exclusive create is synced the same way. A removal is durable once its folder is synced. |
| A plans commit or a landing | Git runs with `core.fsync` set to `objects,reference` and `core.fsyncMethod` set to `fsync`. So the commit's objects are synced before the ref moves. jstack then syncs the ref's reflog file and the folders that hold the ref and its reflog. |
| An event | Appending its line to the log, then syncing the log file |
| The wake notice | Nothing. It only wakes a reader, and is rebuilt from the log on start. |

The syncs of one effect come in this order, and each waits for the one before.

1. The operation record, listing the effect and its events, before any effect.
2. The pending marker, naming the operation and the effect's step, under the event log lock.
3. The effect.
4. The effect's events, appended to the log.
5. The removal of the marker.

A crash between 2 and 3 leaves a marker for an effect that did not happen. The next holder of the lock finds that the effect is absent, and clears the marker. A crash between 3 and 5 leaves a marker for an effect that did happen. The next holder appends each of its events that the log does not already hold, matched by operation and step, and then clears the marker. So an event is never lost and never appended twice.

A receipt is durable before its reply is sent. A finalise answer byte and a `go` are sent only once the decision or the confirmation they report is durable. So no reply, byte or `go` reports an effect that a crash could take back.

### ==Recovery==

An operation with no outcome and no live claim is recovered. That happens when a repeat of it arrives, and at the start of any host call that takes the locks the operation needs. Recovery works from the operation record alone.

1. Every effect already past its point of no return is finished. jstack brings the view up to date, writes the records still due, appends the missing events, and writes the receipt and the outcome. It does not ask for authority again to finish what has already happened.
2. Before any effect not yet past its point of no return, jstack checks the authority that [stops later work](#authority-at-admission) again. It also checks every version in `expects`. If one fails, jstack runs the route's compensations in reverse. The operation then ends as [where each route commits](#where-each-route-commits) says. A route with no effect yet ends `refused`, with the reason. If all hold, jstack carries on from the stored request.
3. A checkout view is finished path by path. A path that holds its after content is done. A path that holds its before content is updated. Any other content is someone else's edit. Recovery leaves it, and names it in the reply. A landing or plans commit refuses to start while a path it touches has unsaved changes, so any third content was written after the operation began.

A publication that may have started is never pushed again by recovery. If the remote ref already holds the commit, the operation is done. Otherwise it ends `interrupted`, with the remote ref it read, and the chef signs a new push.

### Authority at ==admission==

Each operation is admitted once. Admission is the step that records it as admitted, under the locks its route names. Some authority is fixed there. The rest is checked again before every later effect, up to the route's commit point.

| Authority | Checked | A change after admission |
|---|---|---|
| The signature, its time and the signer's role | At admission | Changes nothing for this operation. A repeat is a new request, and is checked afresh. |
| The kitchen switch | At admission, under the cook slots lock | Admitted work carries on. A switch-off refuses only what comes after it. |
| The cook limit and the slot | At admission, under the cook slots lock | Admitted work carries on |
| The card's lane and version, the check entry, the check revision and the outcome approval | At admission. The operation pins each one it read. | The pinned values stay for this operation. An effect that writes a record checks that record's version again, as `expects` holds it. |
| The binding, the checkout grant and its generation, and the actor grant behind the request | At admission, and again before every later effect up to the commit point | Stops the operation. It compensates what it can, and ends with code `revoked`. |
| The allocation behind a channel request | On every request | Once the allocation has ended, every request on its channels is refused, code `ended` |

After the commit point nothing is checked again. jstack finishes the bookkeeping from the record.

### ==Replay==

| A request with a known key finds | jstack answers |
|---|---|
| A receipt | That receipt, unchanged. A refusal is a receipt, and repeats the same. An accepted operation answers `accepted` with its first receipt, even once its outcome is known. |
| No receipt, with a live claim | `open` |
| No receipt, with no live claim | It recovers the operation, then answers its receipt |
| A fence | `refused`, code `fenced`, and nothing changes |
| A different request digest | `refused`, code `conflict`, and nothing changes |

A repeat is a request like any other. It needs a valid signature from the same caller. A caller whose grant has been revoked gets `refused`, code `revoked`, though recovery still finishes the operation.

`open` is bounded. The process carrying an operation renews its claim at least every 30 seconds. A claim not renewed for two minutes is dead, and jstack stops that process if it is still running. So a caller sees `open` only while the operation is really running, and for at most two minutes after its carrier dies.

`lookup {operation}` asks about one of the caller's own operations without repeating it. It needs the caller's signature. It answers `done`, with `{state, id, receipt, outcome, fenced}`, and `state` is one of these.

| State | When |
|---|---|
| `planned` | Chiperus's trail, at the plans branch's tip, holds a planned row for the operation, and jstack has no operation record for its key |
| `unknown` | Nothing has that key |
| `open` | The operation record has no receipt yet |
| `accepted` | It has its receipt and no outcome yet |
| `answered` | It has its outcome, which the lookup returns with its receipt |
| `fenced` | An earlier lookup fenced the key |

A lookup that finds `planned` or `unknown` fences the key, and answers that state with `fenced: true`. The fence is a write. jstack creates the key's operation record with route `fence`, the lookup's request and the receipt `fenced`, in one exclusive create under the event log lock. A request for the same key creates its record the same way, so exactly one of them wins. A fence has no event. A request that finds a fence is refused, code `fenced`, and changes nothing. So a request lost in flight can never take effect after its caller has decided afresh.

A trail row is a write of its own. `trail_append` carries its own request ID. It names the operation the row is about, and the row's phase, `planned` or `result`. The row is keyed by that subject operation and phase. So a planned row and its result row are two writes. Neither repeats the action. The result row of a fenced operation is still accepted, and the trail closes that decision as never sent.

A restarted caller finds its unfinished work from durable records alone. It reads its planned trail rows that have no result row, with `read_trail`, and looks each one up. `answered` gives it the result to record. `accepted` means the outcome is still to come, as an event. `open` means wait. `planned` and `unknown` come back fenced, so it records the decision as never sent and decides afresh under a new ID.

Each write appends its events to the kitchen's [event log](architecture.md#the-event-log). [Chiperus's contract](../chiperus/api-contract.md#events) sets out the event's fields. An event's `operation` is the broker-wide ID, and with its `step` it names the event across log resets and across callers. An event that also finishes another operation, such as an answer that closes a direction, names that operation in `closes`.

The shared crash test, in [acceptance by level](#acceptance-by-level), repeats R-JSTK-3 for every effect a level brings. Level 1 proves it with a record write. Hand-ins, gate results, verdicts, landings and lease changes are proved at the levels that bring them.

```requirements
story: As the chef, I want every write done once however often it is asked, so that a retry can never do a job twice or leave one half done.
items:
  - { id: R-JSTK-10, when: "the host is killed before and after each effect of a managed write and before its reply, and each time the write is repeated with the same operation ID and input", then: "within two minutes of the kill, every repeat ends in the end state that where each route commits gives for the last point it passed. Once the commit point has passed, that is the uninterrupted reply. When authority failed before it, the end is refused or failed, with every compensation recorded. A run whose process group was lost ends interrupted. A landing ends landed, with each edited path named. Each effect has happened at most once, the events stand in commit order, and no repeat answers open once two minutes have passed with no live claim", status: planned }
  - { id: R-JSTK-11, when: "a managed write is repeated with the same operation ID and different input", then: "jstack refuses it as a conflict and changes nothing", status: planned }
  - { id: R-JSTK-3, when: "the host stops after a record write passed its point of no return but before its event was appended, or partway through appending it", then: "before any later event is appended, the log holds that event exactly once, with its sequence number, broker-wide operation ID, step and commit time, and no reader ever sees a later sequence number before it", status: planned }
  - { id: R-JSTK-22, when: "the host stops after recording a plans write but before its commit, the caller's grant is revoked, and the write is repeated. In a second case, the host stops just after another write's commit, the grant is revoked, and that write is repeated", then: "the first is refused as revoked, and the plans branch never gains its commit. The second's events and reply are finished once, and the commit stands", status: planned }
  - { id: R-JSTK-23, when: "Chiperus and the chef send different requests under the same operation ID, and a lookup answers unknown for an ID whose request then arrives", then: "the first two run as two operations with two broker-wide IDs, and the late request is refused as fenced and changes nothing", status: planned }
  - { id: R-JSTK-12, when: "Chiperus writes a planned trail row and then stops before its result row, and its restart looks the operation up before and after the request reaches jstack", then: "the trail shows the operation planned with no result. A lookup before the request arrived answers planned and fences it, so the request is then refused as fenced, and the result row closing it as never sent is accepted. A lookup after answers open, accepted or answered", status: planned }
  - { id: R-JSTK-45, when: "a lookup and the request it asks about arrive together for a key with no record, many times over", then: "each time exactly one of them creates the key's operation record. Either the request runs and the lookup answers its state, or the lookup fences the key and the request is refused as fenced. No run does both", status: planned }
  - { id: R-JSTK-46, when: "an accepted operation is repeated before and after its final event, and looked up at both times", then: "both repeats answer accepted with the same receipt, byte for byte. The first lookup answers accepted with no outcome, and the second answers answered with that receipt and the outcome its final event carries", status: planned }
```

### A retry is a new ==attempt==

jstack never runs a job again by itself, with one exception, the [check on main](#the-check-on-main). Replaying an operation ID returns its first receipt and runs nothing. A retry is a new operation, with its own operation ID, run ID and [run folder](#runs). jstack records in it the last attempt of the same job on the same subject, such as the last gate run of that candidate. So every attempt stays as it ended, and no run's record is ever overwritten. This idea comes from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes).

```requirements
story: As the chef, I want every attempt kept as it ended, so that a retry never hides what happened before it.
items:
  - { id: R-JSTK-36, when: "a gate run ends interrupted, Chiperus repeats its operation ID, looks the operation up, and then asks again with a new operation ID", then: "the repeat answers accepted with the operation's first receipt, byte for byte, and runs nothing. The lookup answers answered with that receipt and the outcome interrupted, which its final event carries. The new request runs a new attempt with its own run ID and folder, and that folder names the interrupted attempt. The first attempt's folder, record, receipt and outcome are unchanged", status: planned }
```

## Where each route ==commits==

Each route that writes at levels 1 to 3 has one commit point. Before it, a failure ends the route with nothing changed, or with its compensations recorded. After it, the route finishes its bookkeeping from the record and ends as it committed. A later failure, such as a red check on main after a landing, is another operation's result. It never changes this one's end.

| Route | Commit point | A failure before it | After it | End states |
|---|---|---|---|---|
| `trail_append`, the chef's plans writes, `card_edit`, `publish_cards`, `admit_card`, a card channel write, and `jstack plans adopt` | The plans commit. For `adopt`, the record of the writer's tip. | `refused`. Nothing is written. | The view is finished path by path | `done`, `refused` |
| `lookup` that fences | Creating the fence | None | None | `done` |
| The binding, outcome approval, protected destinations, actor grant, Git hooks and kitchen switch | The rename of the record. For Git hooks, the write of the Git config. | `refused` | Its event, if it has one | `done`, `refused` |
| `jstack plans cutover` | One operation per step. The copy commits at its plans commit, and the fence and the live step at their binding record. | That step is refused, and the steps before it stand | The next step can run | Per step, `done` or `refused` |
| `jstack init --image` | The exclusive create of the installation marker in the code checkout's Git folder, holding the installation ID the request names | `refused`. Nothing is written. A marker that holds another ID refuses the request. | The rename of the launch approval into the owner account's `grants/` | `done`, `refused` |
| `jstack init --remove` | The rename of the installation marker to the removal marker | `refused`. Nothing is written. | Each file and Git config entry the adoption journal names, restored path by path, then the removal of the removal marker, then the removal of the launch approval | `done`, naming each path left as someone else's edit, or `refused` |
| `open_cook`, `resume_cook`, and the launch inside `request_review` and `request_repair` | Confirmation. For a writing cook, the plans commit that takes the card for the slice, under the cook slots and plans locks. A reviewing cook takes no card, so its commit point is the rename of its launch record to `confirmed`. Recording the process identity is the process start's point of no return, not the route's commit point. | Compensations in reverse. Before `spawned` they give back the station, the lease and the slot. After `spawned`, jstack first stops the group and waits until it is proved gone. The card is never changed before the commit point. | The launch record `confirmed`, the slot confirmed, the `card` and `launch confirmed` events, then `go`. A launcher that dies before `go` takes its group with it, so recovery records `confirmed` and then `stopped`, as [where a launch commits](architecture.md#where-a-launch-commits) sets out. | Final `launch` event, `confirmed`, or `failed` with its reason |
| `park_cook` | The allocation's `parking` record | `refused` | The park signal, the wait, the stop and the reconcile | Final `park` event, `parked`, `dirty` or `unresolved` |
| `station reconcile` | Each record it writes, the seal and then the lease release | The station is left as it is and reported `unresolved` | Its event | `sealed`, `released`, `dirty`, `unresolved` |
| `station release` | The release record for the stopped allocation | The station stays `unresolved`. A preflight refusal writes no operation record. | Its event and receipt | `done` with `released`, or `refused` |
| `station keep` | The `wip:` commit, then the keep record | The station stays `dirty`, and nothing is committed. A preflight refusal writes no operation record. | Its event and receipt | `done` with `parked`, or `refused` naming any path outside the allocation |
| A finalise request on the hand-in channel | The finalise decision | The answer is `0`, and nothing seals | The answer `1`, then the seal from evidence | `hand-in` event, `sealed` or `refused`. The refusal names the decision record with the reason. |
| `run_gates`, `verify_card` and the check on main | The receipt or result record. For the check on main, the record that moves its state to `green` or `hold`. | A run that ends `interrupted`, `stopped` or `timed-out` writes no receipt. The check on main then starts its next run itself, as [the check on main](#the-check-on-main) sets out. | The final event | Final `gates`, `check` or `main-check` event |
| `request_review` | The verdict record, if there is a verdict | The launch's compensations if it fails to start | The final `verdict` event when the reviewer stops | `launch failed` or `launch stopped`, then `verdict` only when a decision was recorded |
| `land` | The integration ref's compare-and-swap, with its reflog entry. The same compare-and-swap commits the check on main as `pending`, as [the check on main](#the-check-on-main) sets out. | `refused`. Main, the index and the files are unchanged. | The checkout path by path, the landing record, the check on main's operation record and its `pending` state record, the move to Review when it lands the card's last slice, the events and the reply | `done` with `landed`, or `refused` |
| Look pass | The rename of its record | `refused` | Its event | `done`, `refused` |

A landing's bookkeeping never undoes it. The move to Review is jstack's own lane change, made on the card as it stands at the plans tip. If the card has left Doing, or the Plans writer refuses for a foreign commit, the move is recorded as due and named in the reply. The next host call that can write the plans finishes it. The reply is `landed` in every case.

## Every route that ==writes==

This is the one list of routes that can change a bound kitchen, today or in this spec. A kitchen changes when its code refs, its plans, its records, its stations, its processes or its records in the owner account change. From jstack's level 1, every route here either goes through the broker as an operation, or refuses before any effect. The last column says which, and from which level.

So a bound kitchen runs no cooks at level 1. Today's launch routes refuse there, and managed launch arrives at level 2. The chef binds a real kitchen only once jstack has level 2, and level 1 is proved on a bound fixture. A kitchen without a binding keeps today's routes until then. A bound kitchen lands nothing before level 3, so its hand-ins seal and wait. These were the chef's choices, so that no route goes around the broker.

| Route | Kind | Signer | Operation and durability | In a bound kitchen |
|---|---|---|---|---|
| The managed routes in the [manifest](#the-route-manifest) | Broker | As the manifest names | As in [every write](#every-write) | Through the broker, from the level the manifest gives |
| Display writes, the board's `create`, `estimate`, `priority`, `addItem`, `editItem`, `removeItem`, `move`, `approve`, `decide`, `verify`, `archive`, `log`, `split` and `undo` | Kitchen display, `POST /api/write` | The chef's key | Today one card commit with no operation ID. From level 1, one typed Plans writer call, with an operation ID the page chooses. | Through the broker from level 1, as the chef's `jstack plans write`. `split` and `undo` are refused, code `level`, until level 4. The display has no `merge`, and gains none before level 4. |
| `card` writes from the CLI, including `--agent` and `--chef` verbs | CLI verb | Today a name and an HMAC any local process can make | One card commit each | Refused from level 1, before any effect. The refusal names the display for the chef and Chiperus's tools. A cook's `claim`, `suggest` and `log` go over its card channel from level 2. |
| `orders new`, `trail append`, `detective-chip.ts publish`, and playbooks that write trail or fault rows | CLI verb and scripts | None | Files under `.plans/` | Refused from level 1, before any effect, because the old source is retired. Trail rows come through `trail_append`, findings through report filing and fault rows through jstack itself. |
| `__project-publish`, the one-card publish route | Broker verb | The chef's key | Today two plans commits with a journal | One Plans writer call from level 1. Removed at level 4 by `publish_cards`. |
| The binding, outcome approval and protected destination records, through `spec-card-owner.ts`, `__project-destination` and `__legacy-landing-destination` | Script and broker verbs | The chef's key | Whole-record writes | Through the broker from level 1, as `jstack binding sign`, `jstack binding scope`, `jstack approve spec` and `jstack destinations set`, the chef's operations in [protected writes](#protected-writes). The scripts and verbs call those, and write nothing themselves. |
| `integrate SLICE`, from `jstack.ts` or the executive chef's Go binary | CLI verb and binary | Today none. It pushes unless given `--no-push`. | Merge, records commit, push | Refused at every level, before any effect. It names `land`, and before level 3 says that a bound kitchen lands nothing yet. In an unbound project, from level 1, it pushes nothing unless the chef signs the push, as below. |
| `station land` | CLI verb | None | Ref update and checkout | Refused from level 1, naming `land` and the level that brings it |
| `station new`, `station reclaim`, `station done`, `station lease`, `jstack launch`, `open-cook.ts` | CLI verbs, binary and script | A holder name | Worktree, lease file and canvas records | Refused from level 1, before any effect. At level 2 the managed launch, park, resume and reconcile replace them, and a lease check is a card-channel action. |
| `__project-allocation`, `__project-launch-cook` | Broker verbs Play Pen calls | Play Pen's installed executable fence | The allocation | Absent until level 5. Play Pen's call fails before any effect, with no process created. Level 5 brings them on the [one launch](architecture.md#allocations). |
| The plans found from the working directory, `--kitchen`, `DASH_ROOT`, the code repository, or a new nested `.plans/` repository. Also `[paths.shared]` resolved against the code root. | Fallbacks in the card library and display | None | Whatever path they find | Removed at level 1. Every route finds the plans through the binding, or refuses, as in [kitchen identity](plans.md#kitchen-identity). |
| Tool hooks and Git hooks, when they run | Hooks | None | They write only their own logs in `.scratch/hooks/` | Not a route. They refuse things, but the broker never relies on them. |
| `commit apply` | CLI verb | None | Git commits in the checkout it runs in | Refused before any commit when the checkout has the integration ref checked out, or is a protected plans checkout. On any other branch it is unchanged. |
| `hooks --runtime git` | CLI verb | Today none | `core.hooksPath` in the main checkout's Git config | The chef's signed operation through the broker from level 1, as in [protected writes](#protected-writes). Without the signature it refuses before any effect. `hooks --runtime claude-code` writes only that runtime's settings file in the working tree, and is unchanged. |
| `jstack init` with `--image` or `--remove` | CLI verb | Today whoever runs it in the checkout | `--image` creates the installation marker in the code checkout's Git folder, then publishes the launch approval in the owner account's `grants/`. `--remove` renames the marker to the removal marker, restores every file and Git config entry the adoption journal names, removes the removal marker, then removes the approval. | The chef's signed operation through the broker from level 1, with every one of those effects, as [where each route commits](#where-each-route-commits) sets out. Without the signature it refuses before any effect. `--remove` also refuses while the kitchen is on or any of its allocations is live. A launch approval counts only while the installation marker holds its installation ID, so no launch is admitted once removal has begun. Its read-only forms are unchanged. |
| `sync`, `results add`, `doc`, `mascot`, `dash init` and `dash key` | CLI verbs | The chef, by running them | Files in the main checkout's working tree, or the chef's key in the Keychain | Not broker routes. They write no ref, plans, record, station, process or record in the owner account. `dash key` makes a key only when there is none, and never replaces `.git/jstack/owner.pub`. Each refuses before any effect that would write a protected thing. |
| The chef's own Git commands, editor, and edits in the plans checkout | Outside jstack | The chef | Not an operation | Not a route. jstack sees what they did as someone else's change. A moved ref fails a compare-and-swap. An edited path is left and named. A plans commit the writer did not make stops the writer until the chef adopts it, as in [foreign commits](plans.md#foreign-commits). |

`integrate` follows one rule in an unbound project from level 1. It lands locally and makes no network call. With `--push` it also needs the chef's signature over the remote, the ref and the exact commit it lands, made with the chef's key, so macOS asks the chef. jstack checks that signature before it lands anything. A `--push` without it, or signed for another commit or remote, refuses the whole call. The push is its own operation, recorded after the landing, and it moves only the signed ref. Submodules are pushed only where the signature names them. In a bound kitchen `integrate` refuses, as the table says, and landing is `land` from level 3.

```requirements
story: As the chef, I want no old door into my kitchen left open, so that nothing changes my kitchen without my key or a grant I gave.
items:
  - { id: R-JSTK-21, when: "each route in the list above, including commit apply on the integration ref, hooks with the git runtime and jstack init with --image, is called for a bound kitchen with no signature, a signature from a principal the list does not name, a grant of an old generation, or a signature for another kitchen, and then as the signer the list names", then: "every call of the first kind leaves refs, index, files, plans, records, events and processes unchanged and makes no network call. Each signed call makes its one effect through the broker, or refuses before any effect where the list says it refuses", status: planned }
  - { id: R-JSTK-18, when: "a bound kitchen, at any level, runs today's open-cook with a check file, the installed jstack launch, station new, station reclaim, station lease, station land or integrate", then: "jstack refuses it before writing anything, and names the managed route that replaces it and the level that brings it", status: planned }
  - { id: R-JSTK-19, when: "in an unbound project, integrate lands a slice without --push, with --push but no chef signature or one signed by an actor key, with --push signed for another commit or remote, and with --push the chef signed for the commit it lands", then: "the first lands locally and makes no network call. The second and third land nothing and make no network call. The fourth lands and then pushes exactly that commit to exactly that ref, and nothing else", status: planned }
```

## Protected ==writes==

This table lists every protected write at levels 1 to 3. A protected write changes a code ref, the plans, the kitchen's records, a station, a process, the private review store, or a record in the owner account. Each one is authorised by a signature, or by a signed parent, which is the signed operation it carries on from. Its replay key is the key [every write](#every-write) uses, unless the table says otherwise. The routes of levels 4 to 6 are on [later levels](later-levels.md).

Every write the chef signs is one CLI verb, named in the table, and carries one envelope, `{operation, destination, verb, request, time}`. It is signed with the chef's key over its canonical JSON. `destination` is the kitchen's ID, or `account` for a write to the owner account. `request` holds the fields the Request column gives, by those names. `time` must be within a minute of jstack's clock. The kitchen display sends the same envelope for `jstack plans write`. Each verb answers with the CLI envelope, holding the operation's broker-wide ID and its events.

| Write | Signer, or signed parent | Request | Target | Replay key |
|---|---|---|---|---|
| The binding, written pending, by `jstack binding sign` | The chef's key | `{kitchen, namespace, code_root, code_identity, integration_ref, plans_root, plans_identity, plans_branch, scope}`, where `scope` is `planning-only` or a managed scope as below. At level 1, also `fixture`. | The binding record in the code checkout's `.git/jstack/`, today `spec-card-checkout.json` | The chef, the kitchen and the operation ID |
| The binding revoked, by `jstack binding revoke`. Its `switching` and `live` states come through `jstack plans cutover`. | The chef's key | `{binding}`, the binding's digest | The binding record | As above |
| The checkout grant, as the binding's managed scope, by `jstack binding scope` | The chef's key | `{binding, paths, actions, check_revision}`. It raises the grant's generation. | The binding record | As above |
| The outcome approval, in today's one-spec form, by `jstack approve spec` | The chef's key | `{spec, revision, requirements}`, where `requirements` is the digest of its requirement lines | The approval record in `.git/jstack/`, today `spec-card-outcome.json` | As above |
| The protected destinations, by `jstack destinations set` | The chef's key | `{destinations}`, each code and plans checkout as `{root, branch, identity}` | `managed-destinations.json` in the owner account | The chef, the owner account and the operation ID |
| An actor grant, issued by `jstack actor grant` | The chef's key | `{kitchen, role, installation, generation, public_key}` | The actor grant in the owner account | As above |
| An actor grant, revoked by `jstack actor revoke` | The chef's key | `{kitchen, role, generation}`, the generation it retires | The same record, at a new generation with no key | As above |
| The launch approval, by `jstack init --image` | The chef's key | `{image, cook_agent, cook_model, installation}`, where `image` is the runner image's digest and `installation` is a fresh ID | The installation marker in the code checkout's Git folder, then the launch approval in the owner account's `grants/` | As above |
| The launch approval, removed by `jstack init --remove` | The chef's key | `{installation}` | The installation and removal markers, each file and Git config entry the adoption journal names, and the launch approval | As above |
| The Git hooks, by `jstack hooks --runtime git` | The chef's key | `{hooks_path}` | The main checkout's Git config | The chef, the kitchen and the operation ID |
| The kitchen switch, by `jstack kitchen on` or `off`, from level 2 | The chef's key | `{state}`, `on` or `off` | The kitchen's records | As above |
| Release of an unresolved station, by `jstack station release` | The chef's key | `{slice, allocation, head}`, with `identity` only for an allocation that has no recorded station identity. `identity` gives `worktree` and `git`, each with `device` and `inode` as decimal strings. | The allocation's release record | The chef, the kitchen and the operation ID |
| A plans write, by `jstack plans write` | The chef's key | `{mutations}`, typed as in [one call](plans.md#one-call-one-commit) | The plans branch | As above |
| An adoption, by `jstack plans adopt` | The chef's key | `{commit}` | The writer's recorded tip | As above |
| A cutover step, by `jstack plans cutover` | The chef's key | `{step, source_revision}`, where `step` is `copy`, `fence` or `live` | The plans branch, or the binding record | As above |
| A look pass, by `jstack look`, from level 3 | The chef's key | `{card, check, text, commit, result}`, where `text` is the digest of the check's text and `result` is `pass` or `fail` | The kitchen's records | As above |
| A fence | The signer of the lookup | The key looked up | That key's operation record | The key it fences |
| A trail row | Chiperus's actor | `request`, the subject `operation`, `phase`, `card`, `decision`, `why`, `evidence` and `result` | The trail, on the plans branch | Chiperus, the kitchen and `request`. The row's own key is its subject operation and phase. |
| Every other managed route | As the [manifest](#the-route-manifest) names | As its schema | As its row | As in every write |
| A card channel write | Signed parent, the operation that admitted the allocation | The allocation, `request`, the verb and its fields | The allocation's own card | The allocation, the kitchen and `request` |
| A finalise decision | Signed parent, the operation that admitted the allocation | The allocation, the answer, the base, the check revision, the checked snapshot's digest and the reason for a `no` | The allocation's finalise record | The allocation and `finalise`. There is one per allocation. |
| A seal | Signed parent, the finalise decision | The candidate, as in [pin the candidate](architecture.md#pin-the-candidate) | The private review store | The finalise decision |
| A reviewer identity, issued | Signed parent, `request_review` | The reviewing allocation, the candidate, the contributor lineage and the public key | The reviewing allocation's record | The `request_review` operation |
| A reviewer identity, retired | jstack, when the reviewing allocation is proved stopped | The allocation | The same record | The allocation's stop record |
| A verdict | The reviewer identity, under the signed parent `request_review` | The decision, with its `request` | The private review store | The reviewing allocation, the kitchen and `request` |
| A gate receipt, card verification result, landing record, check on main, failure record, hold or repair charge | jstack, under the signed operation that began it | As in [records](#records) | The kitchen's records or the private review store | The parent operation and the step |

jstack writes nothing protected outside this table. The chef's own Git commands, editor and plans-checkout edits are not writes through jstack, as [every route that writes](#every-route-that-writes) sets out.

Every use of the chef's key asks the chef with Touch ID, or his login password when Touch ID can't be used. The key is kept only encrypted, to a Secure Enclave key made to work only with his presence. One small helper unlocks it for one use, and jstack, the kitchen display and Play Pen get it only from that helper. The Secure Enclave enforces the fingerprint, not a list of trusted programs, so a rebuilt, copied or re-signed helper still asks, and rebuilding asks nothing. The prompt names the program asking. Cooks are refused the helper by house rule.

```requirements
story: As the chef, I want to approve each use of my key with my fingerprint, so that signing is quick and nothing signs as me without me.
items:
  - { id: R-JSTK-51, when: "jstack, the kitchen display or Play Pen needs the chef's key", then: "macOS asks for the chef's fingerprint once for that use, naming the program asking; refused or cancelled, nothing is signed and the caller says so; no program gets the key without his fingerprint or login password, whichever program asks, and rebuilding any of them asks nothing", status: built, test: theUnlockPromptNamesTheAccountAndTheProgramAsking }
```

## The route ==manifest==

Each row is one managed route. Rows are grouped by the jstack level that first provides the route. This page lists levels 1 to 3, and [later levels](later-levels.md) lists levels 4 to 6. **Used from** names the first level of Chiperus, Chipwarden or Detective Chip that calls it, or the chef. **Schema** points at the exact section that holds the request's fields. Every managed route can also answer `open` and `refused`, as [every write](#every-write) sets out, so the reply column gives only its other shapes.

Before its level, a route answers `refused`, code `level`, naming the level that brings it, and changes nothing. A route whose actions arrive at different levels is split into rows, one per level, and an action before its level is refused the same way.

The signers are the chef's key, an actor key under a current [actor grant](architecture.md#grants), an issued reviewer identity, and an allocation. An allocation signs nothing. Its channels are capabilities that only its launch holds. Its record lists the writes that its admitting signed request allows.

### Level 1. ==Records==

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| `lookup` | Chiperus's actor. The chef's key. | [Replay](#replay) | `done`, with `{state, id, receipt, outcome, fenced}`. No event. | Chiperus 1 | Answers one of the caller's own operations, and fences a key it finds `planned` or `unknown`. |
| `trail_append` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the row's key and the plans commit. No event. | Chiperus 1 | One Plans writer call that adds one trail row, keyed by its subject operation and phase. |
| `read_trail` | Chiperus's actor. The chef's key. | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with `{tip, rows, next}`. No event. | Chiperus 1 | Reads the trail at the plans branch's tip, newest first, for one card or the whole kitchen. With `unfinished`, it returns only the planned rows that have no result row, oldest first. |
| `kitchen_status` | Chiperus's actor. The chef's key. | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the kitchen's state. No event. | Chiperus 1 | Reports the kitchen, its binding, the jstack level, the switch, the cook counts, the cook settings, and the log's epoch and last sequence number. At level 1 the switch is `off` with `recorded: false`, because nothing can be admitted, and every count is 0. |
| `read_events` | Chiperus's actor | Chiperus's [events](../chiperus/api-contract.md#events) | `done`, with `{epoch, events, next}`, or `epoch-changed` with the new epoch | Chiperus 1 | Reads the kitchen's log after an epoch and sequence number, at most `limit` events. |
| `jstack actor grant` and `jstack actor revoke` | The chef's key | [Protected writes](#protected-writes) | `done`. No event. | Chiperus 1 | Issues the actor of one kitchen's Chiperus, with its installation, grant generation and public key, or revokes it by raising the generation with no key. Either retires every key under the old generation. |
| `jstack binding sign`, `jstack binding scope` and `jstack binding revoke` | The chef's key | [Kitchen identity](plans.md#kitchen-identity) and [protected writes](#protected-writes) | `done`. One `kitchen` event, `revoked`, for a revocation. | The chef | Writes the binding. A revocation stops every operation of that kitchen that has not reached its commit point. |
| `jstack approve spec`, `jstack destinations set`, `jstack init --image`, `jstack init --remove` and `jstack hooks --runtime git` | The chef's key | [Protected writes](#protected-writes) | `done`. No event. | The chef | One record write each. `init` commits at its installation marker, as [where each route commits](#where-each-route-commits) sets out. |
| `jstack plans where` | The chef | [Where paths resolve](plans.md#where-paths-resolve) | The CLI envelope | The chef | Reports the layout, plans folder, plans Git root, namespace and every resolved shared path. It reads only. |
| `jstack plans cutover` | The chef's key | [The cutover](plans.md#cutover-from-today-s-board) | The CLI envelope | The chef | Copies the old board into the namespace, fences and drains the old writers, checks the copy and makes the binding live. At level 1 only a fixture binding goes live. |
| `jstack plans adopt COMMIT` | The chef's key | [Foreign commits](plans.md#foreign-commits) | The CLI envelope | The chef | Accepts a plans commit the writer did not make, once it validates whole. |
| The chef's plans reads, and `jstack plans write` | The chef's key, from the display and the CLI | [The Plans writer](plans.md#the-plans-writer) and [protected writes](#protected-writes) | `done`. A `card` or `menu` event for each record changed. | The chef | Reads the namespace from the plans branch. Writes each display action as one typed call. Split and undo arrive at level 4. |

### Level 2. ==Stations== and cooks

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Kitchen switch, `jstack kitchen on` and `off`, and `/kitchen` in a pane | The chef's key | [When the kitchen is off](../chiperus/architecture.md#when-the-kitchen-is-off) | `done`. One `kitchen` event. | Chiperus 2 | Records the kitchen on or off, as [locks](architecture.md#locks) order it. Whatever was admitted before the switch finishes, and whatever comes after is refused. A binding going live writes the first switch record, `off`, so a kitchen starts off until the chef switches it on. |
| `read_board` | Chiperus's actor. The chef's key. | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with `{tip, cards}`. No event. | Chiperus 2 | Reads the cards in the lanes it names at the plans branch's tip. Those are Ready and Doing at level 2, and Review too from level 3. Each card comes as the plans hold it, imported cards included, with its version, its words and each slice's words. Chiperus writes a brief from those words. It also says whether the card can be admitted, and if not, why not. |
| `get_record` | Chiperus's actor. The chef's key. | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the record. No event. | Chiperus 2 | Reads one record of the caller's own kitchen's records or private review store by its ID, including stored evidence. It never reads the plans. A card's words come from `read_board`. A record of another kitchen answers as unknown. |
| `open_cook` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) and [check list](../chiperus/api-contract.md#the-check-list) | `accepted`, with `{allocation, station, holder}`. `launch` events, the last `confirmed` or `failed`, and a `card` event when confirmation takes the card. | Chiperus 2 | Launches one writing cook through the [one launch](architecture.md#allocations). Below, in more detail. |
| `park_cook` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. One `park` event, final. | Chiperus 2 | Parks a cook as [station recovery](architecture.md#station-recovery) sets out. |
| `resume_cook` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`, as `open_cook`. One `replace` event when refused. | Chiperus 2 | Starts a fresh cook on a parked or resumable station, once the old process group is proved gone. With `merge-main`, the new cook merges main, and the old candidate is superseded once the new one is sealed. |
| `line_check` | Chiperus's actor | Chiperus's [checking the line](../chiperus/architecture.md#checking-the-line) | `done`, with `{stations}`. No event. | Chiperus 2 | Reports each station's heartbeat and its age, as the host recorded them. From the allocation's journal it reports the age of the last output, any running command, context used and spend. It also gives each station's state from the broker's last reconcile, `live`, `sealed`, `released`, `dirty` or `unresolved`, with any candidate sealed there. |
| `card_edit`, with `reword`, `priority`, `size`, `scope` or `archive` | Chiperus's actor | Chiperus's [card edits](../chiperus/api-contract.md#card-edits) | `done`, with the plans commit. One `card` event. | Chiperus 2 | One Plans writer call on one card, at the version Chiperus read. `split`, `merge` and `undo` arrive at level 4. |
| `publish_cards` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) and [writing the cards](../chiperus/spec-to-cards.md#write-the-cards) | `done`, with `{commit, cards}`. A `card` event for each card written and a `menu` event. | Chiperus 2 | One Plans writer call that checks every card against the outcome approval, the check list and the grant, then writes the cards to Ideas and their menu in one commit, or nothing. Needs the grant's `publish` action. |
| `admit_card` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) and [admit to Ready](../chiperus/spec-to-cards.md#admit-to-ready) | `done`, with the plans commit. One `card` event, `admitted`. | Chiperus 2 | Moves a card `publish_cards` wrote from Ideas to Ready while its snapshot still matches, and, for a card with a look check, its ready-to-build record holds. Needs the grant's `publish` action. |
| `station reconcile SLICE` | The host, after a launch stops. Chiperus's actor, through `park_cook` and `resume_cook`. | [Station recovery](architecture.md#station-recovery) | `done`, with `sealed`, `released`, `dirty` or `unresolved`. One `park` or `hand-in` event. | Chiperus 2 | Proves the launch's process group gone, then settles the station from its records. |
| `station release --slice SLICE --allocation ID --head SHA [--adopt-identity current]` | The chef's key | [Station recovery](architecture.md#station-recovery) | `done` with `{slice, allocation, head, state: "released"}`, and `identity` when it adopts one. One `park` event, final. | The chef | Releases a clean, stopped, unsealed allocation whose station is unresolved. `--adopt-identity current` signs the station's and `.git`'s device and inode as they are now, only for an allocation recorded before station identity, and is refused for one that has it. |
| `station keep --slice SLICE --allocation ID --head SHA` | The chef's key | [Station recovery](architecture.md#station-recovery) | `done` with `{slice, allocation, head, commit, state: "parked"}`. One `park` event, final. | The chef | Commits a stopped, unsealed, dirty station's uncommitted work on its slice branch as `wip:`, so Chiperus can resume it with `resume_cook`. Refuses, committing nothing, when a changed path is outside the allocation's paths. |
| Card channel, `ready`, `claim`, `suggest`, `log`, `lease` and `parked` | The allocation, on descriptors 5 and 6 | [Allocations](architecture.md#allocations) | One line of JSON back for each request, naming its request ID. A `card` event for each card write. A lease check has no event. | The cook | Each request carries a request ID unique within its allocation. A card write is one Plans writer call on the allocation's own card, keyed by the allocation and that ID. A `suggest` with `paths` also appends a `scope` event, `requested`, for the slice. A lease check renews the heartbeat in the host's record, answers whether the lease is still held, and carries the park signal. |
| Hand-in channel | The allocation, on descriptors 3 and 4 | [Chipolata's private launch](../chipolata/api-contract.md#private-jstack-launch-and-hand-in) and [managed hand-in](../chipolata/managed-hand-in.md) | One byte back, once the finalise decision is durable. A `hand-in` event, `sealed` or `refused`. | The cook | Finalises and seals the cook's candidate from durable evidence, as [pin the candidate](architecture.md#pin-the-candidate) sets out. |

`open_cook` in more detail. It takes the card's ID with the version Chiperus read, the slice, the brief as text, and a command check's ID from the check list at the grant's commit. It refuses a check that isn't on the card for that slice, and an entry with `look`. At admission jstack checks the card as the plans hold it at that version. Until level 4, that means all of these hold. The card is in Ready, or in Doing under an admission record that names this executive chef. Every check on it names an entry in the list. Every owned path is inside the grant. Its slice list holds the slice. The kitchen's signed checkout grant and outcome approval allow it, in today's one-spec form. A card that fails is refused, naming each reason, and nothing changes. An imported card that fails stays as it is, readable and editable. Level 4's per-requirement approvals and `admit` replace this form.

jstack builds Chipolata's self-contained TypeScript check from the entry. The check runs the entry's `run`, and with `proves` applies the JUnit rule, both in the station and in the rerun at the exact commit. jstack writes the brief's `Check inputs:` line from the entry's `inputs`, and refuses a brief that already declares different ones. `open_cook` refuses a slice whose owned paths overlap another slice's [reservation](architecture.md#path-reservations), naming that card and slice. From level 3, `request_repair` opens a correction on a slice through the same launch. For a card in Review whose verification failed, the correction's confirmation moves the card back to Doing.

Each launch writes a launch record, and a stop record once its process group is proved gone. A card's first admission writes its admission record. It holds the card's version, its slice list, its owned paths, its check IDs and the approval's digest, and names the executive chef that admitted it. The record stays with the card as it moves on.

When this level ships, jstack checks every card already in Doing or Review against the admission rules above, at its version on the plans branch, for every slice in its slice list. A card that passes gets an admission record naming the kitchen's one Chiperus actor. A card that fails gets none. It stays unadmitted in its lane, readable and editable, and `read_board` names each reason. No cook opens on it and none of its slices lands. Once the chef has fixed what the reasons name, the chef re-admits the card in place, signed, without moving its lane. jstack checks it again and writes its admission record, and only then can a cook open on it.

```requirements
story: As the chef, I want jstack to give my executive chef one safe route for each job, so that it never has to work around jstack to get work done.
items:
  - { id: R-JSTK-1, when: "the executive chef opens a second slice of a card it admitted and whose first launch moved it to Doing", then: "open_cook opens it in its own station. A request from any other actor is refused", status: planned }
  - { id: R-JSTK-2, when: "a running cook stops checking its lease, a process inside a cook's sandbox writes or touches the lease or any host record, and a cook checks its lease over its card channel", then: "the line check shows the first as quiet with the true age of its last check, the write fails and changes no heartbeat, and only the third renews the heartbeat", status: planned }
  - { id: R-JSTK-4, when: "the executive chef asks to park a cook", then: "the answer to the cook's next lease check carries the park signal and its deadline, its process group is proved gone, and its station is recorded as parked with a wip: commit, dirty, or unresolved. A dirty or unresolved station cannot be resumed. Resuming a parked slice while the card's owned paths and the check's inputs are unchanged starts a fresh cook in the same station on the same base with the same brief", status: planned }
  - { id: R-JSTK-5, when: "the card check list at the grant's commit holds an invalid entry, and a valid entry is later changed in the working tree or on main, and open_cook names each", then: "the first is refused naming the entry before any launch step, with no slot, lease, card or station changed. The second launches with a check built from the entry at the grant's commit, whose text digest is that commit's", status: planned }
  - { id: R-JSTK-6, when: "the chef switches the kitchen off", then: "jstack refuses every gate run, review, landing and cook launch admitted afterwards, and the switch record verifies against the chef's key", status: planned }
  - { id: R-JSTK-7, when: "a check with proves exits 0 but its fresh report lacks a passing test of that exact name, has it skipped, or has that name twice", then: "the check fails", status: planned }
  - { id: R-JSTK-13, when: "a cook launch would take the kitchen above its cook limit, or the host or launcher is killed after any launch step before the next is recorded, or the machine restarts during a launch, and the host starts again", then: "no process does any work before its identity is recorded. A kill before the card's plans commit leaves the card's lane unchanged, and the lease, allocation and slot as they were before the launch, with every compensation recorded. A kill after that commit ends with the launch confirmed, the card taken, the group proved gone and recorded stopped, and the station released and resumable", status: planned }
  - { id: R-JSTK-17, when: "a launch's process starts but never sends ready, or its slot cannot be confirmed", then: "jstack stops its process group, and frees the lease, allocation and slot only once no member of the group is alive", status: planned }
  - { id: R-JSTK-20, when: "station reconcile runs for a stopped cook whose station holds a valid pass, journal and log for its allocation, and for one whose station has uncommitted files", then: "the first is sealed as a hand-in once and its lease released, and the second is recorded dirty with its files left", status: planned }
  - { id: R-JSTK-24, when: "the kitchen is switched off while one cook waits for jstack's answer to its finalise request and another has had its answer. The same is repeated with the grant revoked instead. In a third case the host is killed after the finalise decision is written and before the answer is sent", then: "with the switch off, both seal and wait for the gates. With the grant revoked, the first is answered no and seals nothing, and the second seals and is recorded as never eligible to land. After the kill, recovery seals at most one candidate, the one whose pass, journal and log match the decision's allocation, base and check revision, and whose check inputs at that HEAD give the decision's snapshot digest. It records anything else unresolved, a station with no hand-in included", status: planned }
  - { id: R-JSTK-32, when: "the launcher of a running cook, or the host process running a check, is killed with no chance to clean up", then: "the watcher in its process group ends the whole group within five seconds, no member is left running, and the launch is then recorded stopped or the run interrupted", status: planned }
  - { id: R-JSTK-42, when: "the launcher is killed after starting the watcher and before recording the process identity. In a second case a writing cook and a reviewing cook each start", then: "in the first case the watcher exits at its latch and no cook process ever starts. In the second, neither cook reaches its model or its station until it has sent ready on its channel and had go back, and jstack has recorded confirmed before sending go", status: planned }
  - { id: R-JSTK-43, when: "a cook sends a card write, the launcher stops after its commit and before the reply, and the cook repeats the same request ID with the same body and then with a different body. Two allocations also use the same request ID", then: "the repeat returns the first reply and writes nothing, the different body is refused as a conflict and writes nothing, and the two allocations' requests run as two writes", status: planned }
  - { id: R-JSTK-47, when: "two launches race for slices whose owned paths overlap, one a folder holding the other's file, including two slices of one card, and again while the first slice is parked", then: "one is admitted and the other is refused before any effect, naming the card and slice that hold the path. Once the first card is archived and its station removed, the second is admitted. R-JSTK-39 proves the release on landing", status: planned }
  - { id: R-JSTK-48, when: "a writing cook is launched on a slice whose check fails at the base, again on one whose check cannot run, and again with the launcher killed after the baseline record and before go", then: "the first records a failed baseline before go, and the station shows no change by the cook before that record. The second records blocked and answers stop, and no edit is made. The third is resumed, and the fresh launch records its own baseline before go", status: planned }
  - { id: R-JSTK-49, when: "the chef tries to release a clean, stopped, unsealed unresolved station, repeats the signed request and changes it under the same operation ID, then asks to release a dirty, running or sealed allocation", then: "the first releases the station once while keeping the repository and old evidence, the repeat returns the same receipt, the changed request is refused as conflict, and the other releases are refused as dirty, not-stopped or sealed respectively without a write", status: planned }
```

### Level 3. Gates, review and ==landing==

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| `run_gates` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. One `gates` event with the gate receipt. | Chiperus 3 | Runs the commands in `jstack-checks.json` at the grant's commit, through the protected runner, on a clean copy of a sealed candidate, and issues the gate receipt. |
| `request_review` | Chiperus's actor | Chiperus's [review requests](../chiperus/api-contract.md#model-tools) | `accepted`, with `{allocation, station}`. `launch` events, then a final `verdict` event only if the reviewer recorded a decision. | Chiperus 3 | Launches a reviewing cook through the one launch, in a read-only station at the candidate. The cook works under a reviewer identity that jstack issues for that allocation, as [grants](architecture.md#grants) sets out. Its brief holds the sealed diff, the gate receipt and the approved outcome text. |
| Decision channel | The reviewing cook's allocation, on descriptors 3 and 4, each decision signed with its reviewer identity | Today's signed decision format, with a request ID | One line of JSON back. A `verdict` event, `passed`, `issues`, `inconclusive` or `withdrawn`. | The reviewing cook | Its first line is `ready`, as for every role. Records the decision with `recordReview`. The cook may withdraw its verdict only while its allocation lives, and a withdrawal takes the landing lock, so it is ordered with any landing. After that only a new reviewing cook can supersede it. A withdrawn or superseded verdict never counts again. |
| `get_review` | Chiperus's actor. The chef's key. | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the pinned diff, findings, receipts and verdict | Chiperus 3 | Reads only. A replacement candidate inherits no evidence. |
| `land` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the landed commit and the check on main's operation ID. `landing` events. | Chiperus 3 | `landLocal` for a named candidate, with the [evidence keys](architecture.md#evidence-keys) it needs. Refuses when main has moved, while the check on main is pending, while a hold is on except for its fix, and while the kitchen is off. Its compare-and-swap also commits the check on main as `pending`, as [the check on main](#the-check-on-main) sets out. After it, the landing finishes its bookkeeping and answers `landed`, as [where each route commits](#where-each-route-commits) sets out. |
| Check on main | jstack, as an operation whose parent is the landing | [The check on main](#the-check-on-main) | `main-check` events, `pending`, then `green` or `hold`, final | Chiperus 3 | Below. |
| `request_repair` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. `launch` events, then `repair` events. | Chiperus 3 | One correction against one failure record. jstack allows at most two corrections per budget key, however many failure records share it, as the [repair budget](../chiperus/README.md#when-a-repair-fails) sets out. jstack works out the slice, station, brief and check from the failure record. The correction is charged once, at its launch's confirmation. A correction for a hold's failure is the hold's fix slice. |
| `card_edit`, with `move` | Chiperus's actor | Chiperus's [card edits](../chiperus/api-contract.md#card-edits) | `done`. One `card` event. | Chiperus 3 | A move to Review needs a landing key for every slice in the card's slice list. A move to Done needs a current card verification key. The chef's move to Done on the display needs the same. |
| `verify_card` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. One `check` event per command check, the last one final. `done` at once, with no results, for a card with no command check. | Chiperus 3 | Runs every command check on the card through the protected runner, on a clean copy of the commit that holds all its slices, and records each result. A failure writes a failure record against the card, the commit and the check. Chiperus asks for it on the `card` event that moves the card to Review, as [when a card is done](../chiperus/architecture.md#when-a-card-is-done) sets out. |
| Look pass, `jstack look` | The chef's key, from the Verify page | [Protected writes](#protected-writes) and [when a card is done](../chiperus/architecture.md#when-a-card-is-done) | `done`. One `check` event. | The chef | Records the chef's pass or fail for one look check. The signature covers the kitchen, the card, the check's ID, the digest of its text and the commit. jstack refuses a commit that doesn't hold every slice of the card, and check text changed since. |

At level 3, `line_check {recover_reviews: true}` also reports `review_relaunches` as `{allocation, candidate, card}` entries. Each names the last reviewing allocation, proved stopped or undone without a verdict, for a still-sealed slice that holds its paths and still has the passed gate receipt that review names. No entry is returned while any reviewer for the candidate is active or any verdict exists for it.

For `request_review` with `replaces`, jstack checks this evidence again under the cook slots lock. It refuses `stale-candidate` when the seal is no longer current or the slice has given back its paths, `review-has-verdict` when a decision already exists, `review-active` while a reviewer still holds a slot, and `stale-review` if the named allocation is not the last attempt on the current gate receipt. It records the new operation before admission, links the new allocation to the last one, and launches with a fresh reviewer identity under Chiperus's current grant. Replaying the operation returns its original receipt; a different request under that ID is a `conflict`.

A failure record is jstack's own. jstack writes one, under the operation that found the failure, when a gate run fails or times out, a verdict is `issues` or a second `inconclusive`, a card verification check fails, or the check on main fails. It names the failure's kind, its subject, the check's ID and run, the card and slice, and its budget key. At levels 1 to 3 the budget key is the card and slice for a candidate, the card and check ID for a verification, and the hold for the check on main. Each failure writes one failure record. jstack allows at most two corrections per budget key, however many failure records share it. Chiperus can name a failure record in `request_repair`, and cannot write one. Diagnosis and a trial of a new approach come after the freeze, as [the overview](README.md#after-the-freeze) sets out.

```requirements
story: As the chef, I want only reviewed work that passed its checks to land, so that main moves only on evidence and a card is done only on evidence.
items:
  - { id: R-JSTK-15, when: "from level 3, the chef moves a card to Done on the display without a current card verification key", then: "jstack refuses the move naming the missing evidence, and changes nothing", status: planned }
  - { id: R-JSTK-25, when: "land is asked for a candidate with a current gate receipt and review. Then, before land is called again, the broker's stored and current evidence is varied in turn. The candidate is superseded, main is moved off its base, the grant's check revision is raised, the gate receipt is replaced by one for another candidate, and the verdict is withdrawn", then: "the first moves main to exactly that candidate and writes one landing record holding its keys. Each varied case is refused naming the key that no longer holds, and main, the index and the files are unchanged", status: planned }
  - { id: R-JSTK-26, when: "the host stops after a landing's ref update but before its index and files are updated, while another process has edited one touched path since the landing began, and the landing is repeated. In a second case, the chef's own Git moves main to the candidate before the landing's compare-and-swap, and the host stops", then: "in the first case main stays at the candidate, every other touched path is updated, the edited path is left as it is and named, the landing record and its events are written once, and no other landing on those refs runs until then. In the second case recovery finds no reflog entry naming the operation, writes no landing record, and refuses the landing as main-moved", status: planned }
  - { id: R-JSTK-27, when: "a card's command check fails in verification and a correction slice lands, a slice is added to the card after a verification, and a check's text changes after it passed", then: "Done is refused each time naming the missing key, and is allowed only once every command check has passed and every look has the chef's pass at one commit holding every slice in the card's current slice list, for each check's current text", status: planned }
  - { id: R-JSTK-31, when: "a candidate's gates run twice and its card is verified once, each with several steps writing output", then: "each run has its own folder at runs/<job>/<UTC time>_<run ID>/ holding each step's stdout, stderr and result, no run writes another's folder, and each receipt names its run and the digest of each file it relies on", status: planned }
  - { id: R-JSTK-33, when: "a run's process group is killed while its record says running, and then a lookup, the line check and a host call each read it", then: "none of them reports it running. The first read finds the group gone and records the run interrupted, with its event, once", status: planned }
  - { id: R-JSTK-34, when: "runs of a command check pass, fail, pass their deadline, are stopped by a revocation, and lose their process", then: "their events end passed, failed, timed-out, stopped and interrupted, one each, and only passed counts as a pass", status: planned }
  - { id: R-JSTK-44, when: "a reviewing cook signs a verdict with its issued identity. Then a verdict is signed with an identity issued for another allocation or candidate, with the identity of an allocation that has stopped, by an allocation in the candidate's contributor lineage, and with a reviewer registration the chef's key signed in today's form", then: "only the first is recorded. Each other is refused and records nothing, and the stopped allocation's identity is retired in its record", status: planned }
  - { id: R-JSTK-50, when: "Chiperus asks under its current grant to replace the last reviewer of a sealed, still-current candidate whose gates passed and for which no verdict was recorded", then: "jstack records a new review operation before launch, keeps the old attempt, and admits a fresh reviewer on the same candidate and gate receipt. A replay opens no new reviewer. It refuses to replace a reviewer on a candidate with a verdict or a candidate that is no longer current", status: planned }
```

### The check on ==main==

jstack owns the check on main. One rule says when it is pending. The landing's operation record, durable before the compare-and-swap, names the check's operation ID, under `jstack`, with the landing as its parent. The compare-and-swap commits the landing, and with it the check's `pending` state. No later write can lose it. From that compare-and-swap until a `green` or `hold` record exists for that landing, the check is pending. After a kill, the integration ref, its reflog entry and the landing's operation record are the authority for that. Nothing written later overrides them.

The landing's bookkeeping then creates the check's operation record and its `pending` state record, and appends the `main-check` event `pending`. A kill can leave either missing. Every host call that takes the landing lock first recovers any landing it finds there, and writes whichever of the two is missing, with its event. While the check is pending, jstack admits no other landing, and refuses `land` with code `main-check-pending`. So the check of a landing interrupted by a crash exists, and is pending, before the next landing is weighed.

The check is jstack's own operation, with the landing as its parent. It runs the gate policy's commands, from `jstack-checks.json` at the grant's check revision. It runs them through the protected runner on a clean copy of the landed commit. Its trusted inputs are pinned. The commands and the `bundle` folder that defines the bar come from the check revision, never from the landed commit. The runner image's digest is pinned too. So a landed commit cannot lower its own bar. `[tests] command` plays no part.

The state moves once for each landing. `passed` moves it from `pending` to `green`. `failed` or `timed-out` moves it to `hold`. Each move is one record write, with one `main-check` event, final.

The check on main is the one job jstack runs again by itself, and the one exception to [a retry is a new attempt](#a-retry-is-a-new-attempt). A pending check blocks every landing, and no caller may run it, so it cannot wait for a request. A run that ends `interrupted` or `stopped` leaves the state `pending`. The same operation then starts a new run at the next host call, with its own run ID and folder naming the run before. After three runs that did not finish, the state moves to `hold`, naming the runs. jstack starts no other job again by itself.

A hold names the failing check, the landed commit, the last green commit, the landing's slice and the failure record. Nothing else landed while the check was pending, so the landed commit is the first bad commit unless the chef's own commits sit between the two. While a hold is on, `land` admits only the hold's fix slice. The fix lands like any slice, and its own check on main settles the hold. `green` lifts it. `hold` keeps it, with the new failure. Chiperus reacts to these results, and never runs the check on main itself.

```requirements
story: As the chef, I want a red main to stop every landing but its fix, so that one bad landing is never buried under the next.
items:
  - { id: R-JSTK-41, when: "a landing's check on main fails. Another landing is asked for while that check is pending, and again while the hold is on. The host is killed while the check runs. Then the hold's fix lands and its check passes", then: "the first landing answers landed whatever its check later finds. The second is refused as main-check-pending and the third as hold. The killed run is retried as a new attempt with the state still pending. The state moves once to hold and then once to green, each with one final main-check event, and only the fix landed while the hold was on", status: planned }
```

### Not jstack ==routes==

Some writes in the contracts of Chiperus, Chipwarden and Detective Chip never reach jstack. They change no kitchen, so no kitchen route carries them.

| Write | Owner | Why it is not a route |
|---|---|---|
| `ask_chef` and `tell_chef`, and the phone push each one makes | The pane host, Nodeterm today and Play Pen later, as [Chiperus's records](../chiperus/api-contract.md#what-it-records) set out | A notification is a record in the caller's own session journal. The pane host holds the outbox and does every retry. |
| Chipwarden's trail, journal, settings and `/order` | Chipwarden's own process, in its folder in the owner account | They are Chipwarden's own state, outside every kitchen. `/order` is the chef's command in Chipwarden's pane, and the model has no tool for it. |
| Chiperus's session journal | Its own Chipolata process | It is Chiperus's own state. |
| Saving a draft menu, in [Chiperus's authority](../chiperus/authority.md#what-chiperus-can-request) | None yet | No Chiperus level uses it. The level that does adds its route to this manifest. |

The pane host is the last place that can drop a repeated push. It sends each notification record with its delivery ID to the phone service, and writes the ID to its own ledger once the service accepts it. It never sends an ID that is already in its ledger. So every record is pushed at least once. A push repeats only when the pane host stopped between the service accepting it and the ledger write, and it can repeat once for each such stop. Every repeat carries the same delivery ID, so the receiving end can drop it. jstack keeps no notification records and sends nothing.

Phone delivery comes after the freeze of levels 1 to 3. Until it ships, `ask_chef` and `tell_chef` show only in Chiperus's pane, and no level's acceptance depends on a push.

```requirements
story: As the chef, I want one owner for my phone's pushes, so that a push is never lost between two systems that each think the other sent it.
items:
  - { id: R-JSTK-14, when: "Chiperus writes a notification record, and the pane host stops after the phone service accepted the push but before writing its ledger, then starts again, twice over", then: "the record is pushed at least once, every push of it carries the same delivery ID, and jstack's records and event log are unchanged by the pushes", status: planned }
```

## Acceptance by ==level==

Each of levels 1 to 3 is accepted by one scenario on real processes and by the shared crash test. Only that level's routes and those of the levels before it are switched on. The requirements each level lists are checked too, but R-JSTK-37 to R-JSTK-40, the three level scenarios and the crash test, are its gate.

The level 2 run establishes that the recovery needs no model turn by checking both executive-chef session journals for `prompt` records.

The crash test is shared by every level. For each write route a level brings, it kills the host before and after each effect and before the reply. It kills the launcher, the watcher at its latch and each child process the broker starts the same way, and closes each channel at each step. It restarts the host and repeats the request, once with the same input and once with changed input. Where a route has a commit point, it races a second writer, a switch-off and a revocation against it, once just before the route takes its lock and once just after. It checks the end state against [where each route commits](#where-each-route-commits). It checks the refs, index, files, plans, records, processes, channels, network calls and events. It checks the receipt that a repeat answers and the final outcome apart, the outcome through `lookup` and the final event.

```requirements
story: As the chef, I want each level proved end to end on real processes before the next is built on it, so that a frozen level holds under crashes, races and revocations.
items:
  - { id: R-JSTK-37, when: "Chiperus starts against a bound level 1 fixture kitchen, first with an invalid actor grant and then as a second instance, and then with a valid grant writes a planned trail row while the chef makes a versioned board edit. A trail write's reply is lost, a delayed request arrives after a lookup fenced its key, and every legacy route in every route that writes is run against the fixture. Then Chiperus is killed after jstack answered one of its operations and before its result row. It is killed again after handling an event and before saving its place, the log's epoch is reset while it is down, and it starts again", then: "the invalid grant and the second instance are refused before any model connection. The trail row and the board edit are each one plans commit. The lost reply is recovered by repeating its request ID. The delayed request is refused as fenced, and its result row is accepted. After each restart Chiperus finds the unfinished operation through read_trail and lookup, records its result once and does not send it again. It reads from its saved place, or from the start of the new epoch after the reset, and closes every open planned row by lookup. An event it handles twice sends the same operation IDs, which jstack answers as repeats. kitchen_status reports the kitchen off with no cooks. No cook starts, no protected thing changes without a signature, and nothing is published", status: planned }
  - { id: R-JSTK-38, when: "Chiperus works a real card copied from today's board, already in Ready when Chiperus starts, in a bound fixture kitchen. It opens one native Chipolata cook, which confirms and seals one real hand-in. The crash test kills at each launch step, including between the card's plans commit and the confirmed record. A card-channel write is repeated, and the cook is parked and resumed. The kitchen is switched off and a launch is asked for. The grant is revoked before one cook's finalise yes is durable, and after another cook's yes is durable and before its hand-in completes. A second card whose owned paths overlap the first's asks for a launch. The cook suggests one path inside the grant and one outside, and Chiperus is killed while settling the first. One cook exits with no word", then: "read_board shows the card as it was imported, with its words. Each kill before the card's plans commit ends in a stopped group, with the card's lane, the lease and the slot as before the launch. The kill after it ends confirmed, with the card taken, the group proved gone and recorded stopped, and the station released and resumable. The repeated write is answered once. The park ends parked and the resume starts a fresh cook. With the kitchen off, the launch is refused as kitchen-off and no process starts. The cook revoked before its yes is answered no, and nothing seals. The cook revoked after its yes completes its hand-in, which seals once and is recorded as never eligible to land. The real hand-in seals once, and its baseline check run is recorded before the cook's first commit. The overlapping launch is refused naming the first card. After the restart, the inside path is added in one card edit and the fresh allocation's gate permits a commit to it. The outside path becomes one question for the chef, and another eligible card still starts. The silent exit, with the model unavailable, is reconciled and resumed by Chiperus's host alone, without waiting for the line check. From inside the real sandbox, the plans, the broker's records, other stations and any Git object outside the station's set cannot be read", status: planned }
  - { id: R-JSTK-39, when: "nothing but jstack's events prompts Chiperus, and it takes a two-slice card whose checks are all command checks through real gates, a review under an issued reviewer identity, local landing and card verification. Main moves between review and land. Before the valid verdict, one is signed with an identity issued for another candidate, and one by an allocation in the candidate's contributor lineage. The host is killed after a landing's compare-and-swap, with one touched path edited before recovery. While that landing's check on main is pending, and again while its hold is on, another candidate eligible on every other key asks to land. The check on main fails, a correction lands as the hold's fix, and its check passes. Done is asked for with stale and with incomplete evidence. After the card's plan is recorded, the model answers only when asked for the correction's words", then: "every other step to Done is taken by Chiperus's host from events alone. Both slices' reservations are released by their landings, and a waiting card whose paths they held is then admitted from a base holding them. The moved main forces a fresh candidate with fresh gates and review. The wrong and contributor verdicts are refused and record nothing, and only the valid one counts. Recovery finishes the killed landing once. It leaves and names the edited path, and writes the landing's record and events once. The other candidate is refused as main-check-pending and then as hold. Only the fix lands while the hold is on, and its check on main ends green and lifts the hold. Done is refused until one verification covers both slices. Chiperus then verifies the card on its move to Review, the verification covers both slices, and Chiperus moves the card to Done. No publishing call is made", status: planned }
  - { id: R-JSTK-40, when: "the crash test runs every write route of a level as set out above. Among the rest it kills between a launch's card commit and its confirmed record, after a landing's compare-and-swap and before the check on main's operation record exists, and between an event's append and the clearing of the pending marker", then: "every run ends in the end state its route's table gives for the last commit point passed. Each repeat answers the operation's first receipt, byte for byte, and its final outcome, read through lookup and its final event, is the one that table gives. Each effect happened at most once, each event is in the log exactly once, every compensation is recorded, and the refs, index, files, plans, records, processes, channels, network calls and events all match that end state", status: planned }
```

## ==Records==

| Record | Holds | Where |
|---|---|---|
| Operation | As in [every write](#every-write). A fence is an operation record with route `fence`. | The kitchen's records, or the owner account for an account-wide write |
| Event | As in [Chiperus's contract](../chiperus/api-contract.md#events) | The kitchen's event log, with its pending marker beside it. The wake notice is in the owner account, as [the event log](architecture.md#the-event-log) sets out. |
| Lease | `slice`, `holder`, `since`, `history`, `card`, `allocationId`, and the heartbeat, which is when the host last answered the cook's lease check | The kitchen's records. An unbound project keeps `jstack-lease.json` in the station's Git folder, as today. |
| Allocation | The cook, reviewing cook or investigator it admits, its station, card or investigation, repositories, paths, operations, the writes its admitting request allows, and its spend limit. For a reviewing cook, also its reviewer identity's public key, the candidate and contributor lineage it was checked against, and when the identity was retired. | The kitchen's records |
| Finalise decision | The allocation, the answer, the base, the check revision, the checked snapshot's digest and the reason for a `no` | The kitchen's records |
| Admission | The card's version, slice list, owned paths and check IDs, the approval's digest, and the executive chef that admitted it | The kitchen's records |
| Launch and stop | The launch's state, its launcher, its process identity, and when its group was proved gone, as in [allocations](architecture.md#allocations) | The kitchen's records |
| Hand-in | The sealed candidate, as in [pin the candidate](architecture.md#pin-the-candidate) | The private review store |
| Gate receipt and verdict | The gate results and the reviewing cook's signed verdict, under their [evidence keys](architecture.md#evidence-keys) | The private review store |
| Landing | The operation ID, the refs before and after, the candidate, its card and slice, and its evidence keys | The kitchen's records |
| Card verification | The card, the commit, the slice landings it covers, and each check's result or look pass, under its evidence key | The kitchen's records, and a summary in the plans |
| Failure, repair and the check on main | Each failure record and its budget key, and each correction charged against it. The check on main's state, `pending`, `green` or `hold`, with the landing, the landed commit and the runs, and for a hold its failing check, last green commit and fix slice. | The kitchen's records |
| Run | One run of a long job, in its own folder, as in [runs](#runs) | The kitchen's records, at `runs/<job>/<UTC time>_<run ID>/` |
| Card, menu and approval | As in [spec to cards](../chiperus/spec-to-cards.md) | The plans |
| Kitchen switch | On or off, signed by the chef | The kitchen's records |
| Binding and outcome approval | As in [kitchen identity](plans.md#kitchen-identity) and [protected writes](#protected-writes) | The code checkout's `.git/jstack/` |
| Actor grant, launch approval, protected destinations, wake notice | As in [protected writes](#protected-writes) | `~/Library/Application Support/jstack/` |

### ==Runs==

A long job is a gate run, a card verification check, or the kitchen's check on main after a landing. [Later levels](later-levels.md) add Detective Chip's check runs and release checks. Every run of one gets its own folder in the kitchen's records, `runs/<job>/<UTC time>_<run ID>/`, holding each step's stdout, stderr and result. The display's run view reads these folders, as the [review detail decision](../dashboard/decisions/0001-review-detail-view.md) sets out. A receipt names the run it came from, and the digest of each file in that folder it relies on.

A run ends one of five ways. Each is its own event outcome, as [Chiperus's events](../chiperus/api-contract.md#events) list them, because each needs a different next step.

| Outcome | Means | What follows |
|---|---|---|
| `passed` | The job ran and passed | It counts as a pass |
| `failed` | The job ran and failed | A repair, or a fault row from its source |
| `timed-out` | The job passed its deadline, and jstack ended it | A look at the job or its budget, not the code |
| `stopped` | It was stopped on purpose, such as by a revocation | Nothing, or a new attempt once allowed |
| `interrupted` | Its process group was lost | A new attempt. The run issued no receipt, so it changed nothing protected. |

jstack never reports a run as running from its record alone, as [the event log](architecture.md#the-event-log) sets out. A retry is a [new attempt](#a-retry-is-a-new-attempt).

Until [level 6](later-levels.md#level-6-releases), jstack keeps every run's folder. Retention arrives there, with the release records it must respect.

The run folders, the five outcomes and the retention setting come from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes).

## Kitchen ==settings==

Each kitchen's `kitchen.config` holds the settings that jstack, Chiperus, Chipwarden and Detective Chip read. When a required setting is missing, the route that needs it refuses and names the setting. Settings marked new are added to a kitchen when the level that reads them ships. The settings first read at levels 4 to 6 are in [later settings](later-levels.md#later-settings).

| Section and setting | Holds | Read by |
|---|---|---|
| `[paths.shared] trail` | The decision trail's folder, in the plans, by the [path rule](plans.md#where-paths-resolve) | Chiperus, Chipwarden and Detective Chip |
| `[paths.shared] faults` | The fault log, in the plans, by the [path rule](plans.md#where-paths-resolve) | Fault rows, Detective Chip, the kitchen display |
| `[paths.shared] todos` | Cooks' to-do lists. Never in a bound kitchen's plans. | The line check |
| `[paths] private` | Paths that never leave the machine | Git's gates |
| `[tests] command` | The command the kitchen's own `check` verb runs for people. It is not a gate in a managed kitchen, and plays no part in the check on main. | The kitchen's `check` |
| `[team] cook`, `cook_env`, `cook_agent` | The command that runs a cook on another runtime, the variables it gets, and the canvas agent that starts it | Today's `open-cook`, in an unbound project |
| `[team] cook_limit` | New. The most cooks at once. Required by Chiperus. | Managed cook launch |
| `[team] park_minutes` | New. How long a parked cook has to reach a safe point. Required by Chiperus. | `park_cook` |
| `[team] cook_model` | New. The model a native cook runs on | Managed cook launch |
| `[commit]` | How the repository writes commits | `commit` |
| `[budgets]` | What may be paid for, the GitHub API rate and telemetry | Every route that reaches the network |
| `[display] rebuild` | The command that rebuilds the kitchen display after a landing that changes it | `integrate` |

## Kitchen ==files==

| File | Holds |
|---|---|
| `jstack-checks.json` | The gate policy, in today's format. Its `checks` are the gates and the [check on main](#the-check-on-main), and its `bundle` folder holds their trusted inputs. jstack reads both at the grant's check revision, never at the commit under test. |
| `jstack-card-checks.json` | The [card check list](../chiperus/api-contract.md#the-check-list). Each entry has an `id` and exactly one of `run`, a non-empty list of arguments, or `look`. `proves` needs `report`, a path the check writes under its own temporary folder, `$TMPDIR`. `inputs`, optional, lists the paths the check reads. `open_cook` takes only an entry with `run`. |
| `kitchen/jstack.lock` | jstack's version and the hash of each file `sync` copied in |

## What ==exists== today

| Part | Starting point in the code |
|---|---|
| Operation records | The repair ledger separates admission from confirmed dispatch, and the landing records an operation with its old and new refs, in [`init_landing_refs.go`](../../jstack/cli/go/init_landing_refs.go). That landing updates the checkout before it commits the ref. Level 3 reverses the order, so the ref's compare-and-swap comes first and the checkout follows path by path. |
| Sealed hand-in | [`init_chipolata_finish.go`](../../jstack/cli/go/init_chipolata_finish.go) accepts a hand-in only from matching durable evidence. |
| Plans writes | [`project_publish.go`](../../jstack/cli/go/project_publish.go) locks the plans checkout, rechecks the binding, and commits with a compare-and-swap and a journal. |
| Reviewer verifier | [`init_managed_review.go`](../../jstack/cli/go/init_managed_review.go) accepts a decision only from a reviewer registration in `grants/reviewers/` that the installed checkout owner signed. Level 3 changes this code. The verifier takes the reviewer's public key from the reviewing allocation's record, which jstack wrote when it issued the identity, and checks the candidate and the contributor lineage recorded there. It refuses an owner-signed registration in a bound kitchen. The launcher changes too, to make the key pair and pass the private key on descriptor 0. |
| Launch approval | [`init_trust.go`](../../jstack/cli/go/init_trust.go) has `init --image` create the installation marker, `jstack-installation`, in the Git folder, then link the signed approval into `grants/`. `init --remove` renames the marker to `jstack-removal-pending`, restores the adoption journal, removes that marker, then removes the approval. Level 1 runs both as the chef's operations, each committing at its marker. |
| Card verification | `card verify` uses a matching receipt or runs the command in a clean worktree, without the check list, events or repair failures. The Verify page signs look passes. |
| Station recovery | Play Pen's `reconcile` observes its own runs. Cleanup of jstack's stations is manual. |
| Finalise handshake | Native Chipolata's [managed finalisation](../../chipolata/native/src/managed.rs) asks on descriptor 3 and commits after jstack's byte on descriptor 4. Level 2 adds the durable finalise decision before that byte. |
| Cook launch | Today's [launcher](../../jstack/cli/go/init_launch.go) takes the cook's command from `[team] cook`, which in this kitchen runs omp. The managed launch runs only Chipolata, and takes no command from `kitchen.config`. |

## Settled while ==building==

Questions the cooks raised while building level 1, answered by the spec lead, and binding on later work.

| Question | Answer |
|---|---|
| Where the signed binding lives | Its own record, `.git/jstack/binding.json`. Today's `spec-card-checkout.json` and its publish route stay registered until level 4, but from level 1 the route writes through the one Plans writer, as the route table says. Every bound-kitchen and old-writer check reads only the new record. |
| How a chef-signed push reaches `integrate` | `jstack sign push --remote R --ref REF --commit SHA --owner ACCOUNT` writes one chef envelope, verb `integrate push`. `integrate SLICE --push FILE` checks it against the chef's public key and the exact commit it lands. A landing that would change the commit refuses the push. |
| The `plans write` mutation schema | One object per mutation, `{kind, card, version, ...fields}`, set out in the [CLI contract](../../jstack/cli/CONTRACT.md), with each display action mapped to one call |
| What a chef or actor signature covers | The RFC 8785 canonical JSON of `{operation, destination, verb, request, time}`, prefixed by a domain tag ending in a zero byte: `jstack-chef-request-v1` for the chef, with the actor's own tag for actor requests. Ed25519. |
| A kitchen's ID, the envelope's destination | `<namespace>.<first 16 hex digits of the sha256 of the Git common folder, its device and its inode>` |
| `read_trail` with no card | Reads the whole kitchen: every card's trail and the kitchen's own, `<trail>/kitchen.tsv`. Each row names its card. |
| `destinations set` | Each destination also carries `kind`, `code` or `plans`. jstack writes today's version 1 `managed-destinations.json` from it. |
| `binding sign`'s scope | `binding sign` takes only `planning-only`, or `fixture` at level 1. The managed scope, with its paths, actions and check revision, is set by `binding scope`. |
| Destinations before a binding | `binding sign` refuses until `destinations set` lists the kitchen's code and plans checkouts. |
| The switch record at level 1 | Going live writes no switch record at level 1, so `kitchen_status` answers off with `recorded: false`. The first switch record is written at level 2. |
| Which binding record Chiperus's routes read | `.git/jstack/binding.json` only, after the two level 1 slices merge. `spec-card-checkout.json` serves only today's publish route until level 4. |
| Two adopt paths | One: the signed `jstack plans adopt`. The earlier `chefAdopt` route is deleted at the merge, and its test moves to the signed verb. |
| The path rule in TypeScript | The dashboard follows the same rule as Go: a `trail` or `faults` path outside `.plans/` is refused. Its fixtures and e2e kitchen move those paths under `.plans/`. |
| Who may sign `destinations set` | The signer's key must be the `owner.pub` of the checkout it runs in, and of every checkout the current list or the new list names, so a key can only add, keep or drop checkouts it owns |
| What a signed push binds | The destination is `unbound.<first 16 hex of the checkout's identity>`, and the request adds `url`, the remote's one push URL, which `sign push` resolves and shows. `integrate` refuses a remote with more or other push URLs, pushes to that URL with no tags and no submodule recursion, and records the push before it starts, so a repeat never pushes twice. |
| `card list` in a bound kitchen | Takes `--owner ACCOUNT`, reads the chef's key as the proof, and reads the namespace from the plans branch. Without the proof it returns nothing. |
