---
title: API Contract
summary: How jstack does every write once, every route that can change a kitchen, and the one route manifest that the chef, cooks, Chiperus, Chipwarden and Detective Chip build against, by level.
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

There is no flag that skips a refusal. A new CLI verb in the manifest below uses the same envelope and codes, and adds the operation ID and its events to `data`.

The model tools of Chiperus, Chipwarden and Detective Chip reach jstack as managed routes. Each answers one of four shapes, and every caller handles all four:

| Shape | Means |
|---|---|
| `{operation, status: "done", result}` | It finished. |
| `{operation, status: "accepted"}` | jstack has recorded it and carries it on. Its outcome arrives as events under the same operation. |
| `{operation, status: "open"}` | The operation is recorded and still being carried out or recovered. Nothing is decided yet. Ask again, or wait for its events. |
| `{operation, status: "refused", code, reason, next}` | It ended without its effect. Nothing it would have changed has changed. |

Dog Pen's two broker verbs answer with one bare JSON object, as [level 5](#level-5-many-kitchens) sets out.

## Every ==write==

A write is one operation. Its caller chooses the operation ID. jstack keys the operation by the caller, the destination and the ID together. The caller is the chef's key, one actor, or one allocation. The destination is one kitchen, or the owner account for an account-wide write such as cook limits. So two callers can use the same ID without meeting, and an ID always means one thing to the caller that chose it.

Before any effect, jstack writes the operation record and makes it durable. It holds:

| Field | Holds |
|---|---|
| `operation`, `caller`, `destination`, `route` | The key and the route |
| `request` | The normalised request. That is every field after defaults, with each name resolved to the ID jstack checked, such as the kitchen, the card or the candidate. Bulky inputs are held by digest in the private review store. The request's digest decides whether a repeat is the same request. |
| `authority` | The signature, and by digest the grant and its generation, the binding, the approvals, the allocation and the switch record it was checked against |
| `expects` | The version of each record, ref and checkout path it will change, as it read them |
| `effects` | Each effect in order, with what it changes, its state before and after, and whether it has passed its point of no return |
| `events` | Each event the operation will append, by step |
| `claim` | The live process carrying it, and when that process last renewed its claim |
| `reply` | Empty until the operation ends |

Each kind of effect has one point of no return. Before it, the effect has not happened. After it, the effect has happened, whatever else is left to do.

| Effect | Point of no return | How recovery tells whether it happened |
|---|---|---|
| A record in the kitchen's records or the owner account | The rename that replaces the file | The file's content digest |
| A plans commit | The compare-and-swap of the plans branch | The branch holds the commit with the operation's trailer |
| A landing | The compare-and-swap of the integration ref | The ref is at the old commit or the new one |
| The index and files of a checkout, after a landing or a plans commit | None. They are a view that follows the ref. | Each touched path against its before and after content, below |
| A process start | Recording the process identity, before the cook starts | The launch record and the process table, as in [allocations](architecture.md#allocations) |
| A publication | Starting the push | The remote ref, read back |

jstack passes each point of no return while it holds the kitchen's event log lock, and appends that effect's events before it lets the lock go, as [the event log](architecture.md#the-event-log) sets out. So events take their order from the order of commits.

### ==Recovery==

An operation with no reply and no live claim is recovered. That happens when a repeat of it arrives, and at the start of any host call that takes the locks the operation needs. Recovery works from the operation record alone.

1. Every effect already past its point of no return is finished. jstack brings the view up to date, writes the records still due, appends the missing events and writes the reply. It does not ask for authority again to finish what has already happened.
2. Before any effect not yet past its point of no return, jstack checks authority again against the current records. That means the caller's grant and generation, the binding, the approvals, the allocation, the switch, and every version in `expects`. If one fails, it undoes the steps its route allows undoing, which only a launch has, and replies `refused` with the reason. If all hold, it carries on from the stored request.
3. A checkout view is finished path by path. A path that holds its after content is done. A path that holds its before content is updated. Any other content is someone else's edit. Recovery leaves it, and names it in the reply. A landing or plans commit refuses to start while a path it touches has unsaved changes, so any third content was written after the operation began.

A publication that may have started is never pushed again by recovery. If the remote ref already holds the commit, the operation is done. Otherwise it ends `interrupted`, with the remote ref it read, and the chef signs a new push.

### ==Replay==

| A request with a known key finds | jstack answers |
|---|---|
| A reply | That reply. A refusal is a reply, and repeats the same. |
| No reply, with a live claim | `open` |
| No reply, with no live claim | It recovers the operation, then answers its reply |
| A different request digest | `refused`, code `conflict`, and nothing changes |

A repeat is a request like any other. It needs a valid signature from the same caller. A caller whose grant has been revoked gets `refused`, code `revoked`, though recovery still finishes the operation.

`open` is bounded. The process carrying an operation renews its claim at least every 30 seconds. A claim not renewed for two minutes is dead, and jstack stops that process if it is still running. So a caller sees `open` only while the operation is really running, and for at most two minutes after its carrier dies.

A lookup asks about an operation without repeating it. It needs the caller's signature, and sees only the caller's own operations. It answers one state:

| State | When |
|---|---|
| `planned` | Chiperus's trail holds a planned row with that ID, and jstack has no operation record for it |
| `open` | The operation record has no reply |
| `answered` | The operation has a reply, which the lookup returns |
| `unknown` | Nothing has that key |

A lookup that answers `planned` or `unknown` fences the key. A request that arrives with it later is refused, code `fenced`, and changes nothing. So a request lost in flight can never take effect after its caller has decided afresh.

Chiperus's trail keys each row by the operation ID together with `planned` or `result`. So a planned row and its result row are two writes, and neither repeats the action.

Each write appends its events to the kitchen's [event log](architecture.md#the-event-log). [Chiperus's contract](../chiperus/api-contract.md#events) sets out the event's fields. An event's `operation`, and its `step` within that operation, name it across log resets. An event that also finishes another operation, such as an answer that closes a direction, names that operation in `closes`.

```requirements
story: As the chef, I want every write done once however often it is asked, so that a retry can never do a job twice or leave one half done.
items:
  - { id: R-JSTK-10, when: "the host is killed before and after each effect of a managed write and before its reply, and each time the write is repeated with the same operation ID and input", then: "every repeat ends with the reply an uninterrupted run gives, within two minutes of the kill, each effect has happened exactly once, the events stand in commit order, and no repeat answers open once two minutes have passed with no live claim", status: planned }
  - { id: R-JSTK-11, when: "a managed write is repeated with the same operation ID and different input", then: "jstack refuses it as a conflict and changes nothing", status: planned }
  - { id: R-JSTK-3, when: "the host stops after a hand-in, gate result, verdict, landing or lease change passed its point of no return but before its event was appended, or partway through appending it", then: "before any later event is appended, the log holds that event exactly once, with its sequence number, operation ID, step and commit time, and no reader ever sees a later sequence number before it", status: planned }
  - { id: R-JSTK-22, when: "the host stops after recording a plans write but before its commit, the caller's grant is revoked, and the write is repeated. In a second case, the host stops just after another write's commit, the grant is revoked, and that write is repeated", then: "the first is refused as revoked, and the plans branch never gains its commit. The second's events and reply are finished once, and the commit stands", status: planned }
  - { id: R-JSTK-23, when: "Chiperus and the chef send different requests under the same operation ID, and a lookup answers unknown for an ID whose request then arrives", then: "the first two run as two operations, and the late request is refused as fenced and changes nothing", status: planned }
  - { id: R-JSTK-12, when: "Chiperus writes a planned trail row and then stops before its result row, and its restart looks the operation up before and after the request reaches jstack", then: "the trail shows the operation planned with no result. A lookup before the request arrived answers planned and fences it, so the request is then refused as fenced. A lookup after answers open or answered", status: planned }
```

### A retry is a new ==attempt==

jstack never runs a job again by itself. Replaying an operation ID returns its first reply and runs nothing. A retry is a new operation, with its own operation ID, run ID and [run folder](#runs). jstack records in it the last attempt of the same job on the same subject, such as the last gate run of that candidate. So every attempt stays as it ended, and no run's record is ever overwritten. This idea comes from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes).

```requirements
story: As the chef, I want every attempt kept as it ended, so that a retry never hides what happened before it.
items:
  - { id: R-JSTK-36, when: "a gate run ends interrupted, Chiperus repeats its operation ID, and then asks again with a new operation ID", then: "the repeat returns the interrupted reply and runs nothing. The new request runs a new attempt with its own run ID and folder, and that folder names the interrupted attempt. The first attempt's folder and record are unchanged", status: planned }
```

## Every route that ==writes==

This is the one list of routes that can change a bound kitchen, today or in this spec. A kitchen changes when its code refs, its plans, its records, its stations or its processes change. From jstack's level 1, every route here either goes through the broker as an operation, or refuses before any effect. The last column says which, and from which level.

| Route | Kind | Signer | Operation and durability | In a bound kitchen |
|---|---|---|---|---|
| The managed routes in the [manifest](#the-route-manifest) | Broker | As the manifest names | As in [every write](#every-write) | Through the broker, from the level the manifest gives |
| Display writes, the board's `create`, `edit`, `split`, `undo`, `move`, `approve`, `decide`, `verify`, `archive` and the rest | Kitchen display, `POST /api/write` | The chef's key | Today one card commit with no operation ID. From level 1, one typed Plans writer call, with an operation ID the page chooses. | Through the broker from level 1, as the chef |
| `card` writes from the CLI, including `--agent` and `--chef` verbs | CLI verb | Today a name and an HMAC any local process can make | One card commit each | Refused from level 1, before any effect. The refusal names the display for the chef and Chiperus's tools. A cook's `claim`, `suggest` and `log` go over its card channel from level 2. |
| `orders new`, `trail append`, `detective-chip.ts publish`, and playbooks that write trail or fault rows | CLI verb and scripts | None | Files under `.plans/` | Refused from level 1, before any effect, because the old source is retired. Trail rows come through `trail_append`, findings through report filing and fault rows through jstack itself. |
| `__project-publish`, the one-card publish route | Broker verb | The chef's key | Today two plans commits with a journal | One Plans writer call from level 1. Removed at level 4 by `publish_cards`. |
| The binding, outcome approval and protected destination records, through `spec-card-owner.ts`, `__project-destination` and `__legacy-landing-destination` | Script and broker verbs | The chef's key | Whole-record writes | Through the broker from level 1, as the chef's operations |
| `integrate SLICE`, from `jstack.ts` or the executive chef's Go binary | CLI verb and binary | Today none. It pushes unless given `--no-push`. | Merge, records commit, push | From level 1, in every kitchen, it pushes nothing unless the chef signs the push, as below. In a bound kitchen it is the chef's signed landing through the broker until level 3, and refused from level 3, naming `land`. |
| `station land` | CLI verb | None | Ref update and checkout | Refused from level 1, naming `integrate`, and from level 3 naming `land` |
| `station new`, `station reclaim`, `station done`, `station lease`, `jstack launch`, `open-cook.ts` | CLI verbs, binary and script | A holder name | Worktree, lease file and canvas records | Refused from level 1, before any effect. At level 2 the managed launch, park, resume and reconcile replace them, and a lease check is a card-channel action. |
| `__project-allocation`, `__project-launch-cook` | Broker verbs Dog Pen calls | Dog Pen's installed executable fence | The allocation | Absent until level 5. Dog Pen's call fails before any effect, with no process created. Level 5 brings them on the [one launch](architecture.md#allocations). |
| The plans found from the working directory, `--kitchen`, `DASH_ROOT`, the code repository, or a new nested `.plans/` repository. Also `[paths.shared]` resolved against the code root. | Fallbacks in the card library and display | None | Whatever path they find | Removed at level 1. Every route finds the plans through the binding, or refuses, as in [kitchen identity](plans.md#kitchen-identity). |
| Tool hooks and Git hooks | Hooks | None | They write only their own logs in `.scratch/hooks/` | Not a route. They refuse things, but the broker never relies on them. |
| `sync`, `hooks`, `commit apply`, `results add`, `doc`, `mascot`, `dash init`, `dash key` and `jstack init` | CLI verbs | The chef, by running them | Files in the main checkout, its Git config, or the owner account | Not broker routes. They are the chef's own edits to the chef's own checkout and machine, like the chef's own Git commands. No managed caller can run them, as [the trust boundary](architecture.md#the-trust-boundary) sets out. |
| The chef's own Git commands, editor, and edits in the plans checkout | Outside jstack | The chef | Not an operation | Not a route. jstack sees what they did as someone else's change. A moved ref fails a compare-and-swap. An edited path is left and named. A plans commit the writer did not make stops the writer until the chef adopts it, as in [foreign commits](plans.md#foreign-commits). |

`integrate` follows one rule in every kitchen from level 1. It lands locally and makes no network call. With `--push` it also needs the chef's signature over the remote, the ref and the exact commit it lands, made with the chef's key, so macOS asks the chef. jstack checks that signature before it lands anything. A `--push` without it, or signed for another commit or remote, refuses the whole call. The push is its own operation, recorded after the landing, and it moves only the signed ref. Submodules are pushed only where the signature names them.

```requirements
story: As the chef, I want no old door into my kitchen left open, so that nothing changes my kitchen without my key or a grant I gave.
items:
  - { id: R-JSTK-21, when: "each route in the list above is called for a bound kitchen with no signature, a signature from a principal the list does not name, a grant of an old generation, or a signature for another kitchen, and then as the signer the list names", then: "every call of the first kind leaves refs, index, files, plans, records, events and processes unchanged and makes no network call. Each signed call makes its one effect through the broker, or refuses before any effect where the list says it refuses", status: planned }
  - { id: R-JSTK-18, when: "a bound kitchen runs today's open-cook with a check file, the installed jstack launch, station new, station reclaim, station lease or station land", then: "jstack refuses it before writing anything, and names the managed route that replaces it and the level that brings it", status: planned }
  - { id: R-JSTK-19, when: "integrate lands a slice without --push, with --push but no chef signature or one signed by an actor key, with --push signed for another commit or remote, and with --push the chef signed for the commit it lands", then: "the first lands locally and makes no network call. The second and third land nothing and make no network call. The fourth lands and then pushes exactly that commit to exactly that ref, and nothing else", status: planned }
```

## The route ==manifest==

Each row is one managed route. Rows are grouped by the jstack level that first provides the route. **Used from** names the first level of Chiperus, Chipwarden or Detective Chip that calls it, or the chef. **Schema** points at the exact section that holds the request's fields. Every managed route can also answer `open` and `refused`, as [every write](#every-write) sets out, so the reply column gives only its other shapes.

Before its level, a route answers `refused`, code `level`, naming the level that brings it, and changes nothing. A route whose actions arrive at different levels is split into rows, one per level, and an action before its level is refused the same way.

The signers are the chef's key, an actor key under a current [actor grant](architecture.md#grants), and an allocation. An allocation signs nothing. Its channels are capabilities that only its launch holds. Its record lists the writes that its admitting signed request allows.

### Level 1. ==Records==

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Lookup | Chiperus's actor. The chef's key. | [Replay](#replay) | `done`, with the state and any reply. No event. | Chiperus 1 | Answers one of the caller's own operations, and fences a key it answers `planned` or `unknown`. |
| `trail_append` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`. No event. | Chiperus 1 | One Plans writer call that adds one trail row, keyed by the operation ID and its phase. |
| `get_record` | Chiperus's actor. The chef's key. | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the record. No event. | Chiperus 2 | Reads one record of the caller's own kitchen by its ID, including stored evidence. A record of another kitchen answers as unknown. |
| `read_events` | Chiperus's actor | Chiperus's [events](../chiperus/api-contract.md#events) | `done`, with the events after the cursor, or `epoch-changed` with the new epoch | Chiperus 2 | Reads the kitchen's log after an epoch and sequence number. The caller reads from the start after an epoch change, skipping events it handled by operation and step. |
| Chiperus's actor grant | The chef's key | [Grants](architecture.md#grants) | `done`. No event. | Chiperus 1 | Records the actor of one kitchen's Chiperus, its installation, grant generation and public key. Raising the generation retires the old key. |
| `jstack plans where` | The chef | [Where paths resolve](plans.md#where-paths-resolve) | The CLI envelope | The chef | Reports the layout, plans folder, plans Git root, namespace and every resolved shared path. It reads only. |
| `jstack plans cutover` | The chef's key | [The cutover](plans.md#cutover-from-today-s-board) | The CLI envelope | The chef | Copies the old board into the namespace, fences old writers, checks the copy and makes the binding live. |
| `jstack plans adopt COMMIT` | The chef's key | [Foreign commits](plans.md#foreign-commits) | The CLI envelope | The chef | Accepts a plans commit the writer did not make, once it validates whole. |
| Chef's plans reads and writes | The chef's key, from the display and the CLI | [The Plans writer](plans.md#the-plans-writer) | `done`. A `card` or `menu` event for each record changed. | The chef | Reads the namespace from the plans branch. Writes each display action as one typed call. |
| Chef's landing, `integrate SLICE` | The chef's key, and a second signature for `--push` | The [CLI contract](../../jstack/cli/CONTRACT.md) and [every route that writes](#every-route-that-writes) | The CLI envelope. `landing` events. | The chef | Tests on a clean copy and lands through the protected ref update, as one operation with no records commit. Until level 3 only. |

### Level 2. ==Stations== and cooks

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Kitchen switch, `jstack kitchen on` and `off`, and `/kitchen` in a pane | The chef's key | [When the kitchen is off](../chiperus/architecture.md#when-the-kitchen-is-off) | `done`. One `kitchen` event. | Chiperus 2 | Records the kitchen on or off, as [locks](architecture.md#locks) order it. Whatever was admitted before the switch finishes, and whatever comes after is refused. |
| `open_cook` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) and [check list](../chiperus/api-contract.md#the-check-list) | `done`, with the station and holder. `launch` and `lease` events, and a `card` event when the card moves to Doing. | Chiperus 2 | Launches one writing cook, as [allocations](architecture.md#allocations) sets out. Below, in more detail. |
| `park_cook` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. One `park` event, final. | Chiperus 2 | Parks a cook as [station recovery](architecture.md#station-recovery) sets out. |
| `resume_cook` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the new holder. `launch` and `lease` events, or one `replace` event when refused. | Chiperus 2 | Starts a fresh cook on a parked or resumable station, once the old process group is proved gone. With `merge-main`, the new cook merges main, and the old candidate is superseded once the new one is sealed. |
| `line_check` | Chiperus's actor | Chiperus's [checking the line](../chiperus/architecture.md#checking-the-line) | `done`, one row per station. No event. | Chiperus 2 | Reports each station's heartbeat and its age, as the host recorded them, and from the allocation's journal the age of the last output, any running command, context used and spend. |
| `card_edit`, with `reword`, `split`, `merge`, `priority`, `size`, `archive` or `undo` | Chiperus's actor | Chiperus's [card edits](../chiperus/api-contract.md#card-edits) | `done`, with the plans commit. One `card` event per card changed. | Chiperus 2 | One Plans writer call, however many cards it changes. `undo` is a new checked call, as in [one call](plans.md#one-call-one-commit). |
| `station reconcile SLICE` | The host, after a launch stops. Chiperus's actor, through `park_cook` and `resume_cook`. | [Station recovery](architecture.md#station-recovery) | `done`, with `sealed`, `released`, `dirty` or `unresolved`. One `park` or `hand-in` event. | Chiperus 2 | Proves the launch's process group gone, then settles the station from its records. |
| Card channel, `claim`, `suggest`, `log` and `lease` | The allocation, on descriptors 5 and 6 | [Allocations](architecture.md#allocations) | One line of JSON back. A `card` event for each card write. A lease check has no event. | The cook | A card verb is one Plans writer call on the allocation's own card. A lease check renews the heartbeat in the host's record and answers whether the lease is still held. |
| Hand-in channel | The allocation, on descriptors 3 and 4 | [Chipolata's private launch](../chipolata/api-contract.md#private-jstack-launch-and-hand-in) and [managed hand-in](../chipolata/managed-hand-in.md) | One byte back. A `hand-in` event, `sealed` or `refused`. | The cook | Finalises and seals the cook's candidate from durable evidence, as [pin the candidate](architecture.md#pin-the-candidate) sets out. |

`open_cook` in more detail. It takes the brief as text and a command check's ID from the check list at the grant's commit. It refuses a check that isn't on the card for that slice, and an entry with `look`. Until level 4, the card must be in Ready with every check in the list. The kitchen's signed checkout grant and outcome approval must also allow it, in today's one-spec form. Level 4's per-requirement approvals and admission replace that form. jstack builds Chipolata's self-contained TypeScript check from the entry. The check runs the entry's `run`, and with `proves` applies the JUnit rule, both in the station and in the rerun at the exact commit. jstack writes the brief's `Check inputs:` line from the entry's `inputs`, and refuses a brief that already declares different ones. `open_cook` opens a slice even when another station has changed the same files, since each slice merges main before it lands. It opens a further slice of a card already in Doing for the executive chef whose admission record names that card. From level 3 it also opens a correction slice on a card in Review whose verification failed, within the repair budget, and moves the card back to Doing.

Each launch writes a launch record, and a stop record once its process group is proved gone. Each admission writes the card's admission record, naming the executive chef that admitted it, and keeps it as the card moves on. Until level 4, a move to Ready on the board writes it, naming the kitchen's one Chiperus actor. When this level ships, every card already in Doing or Review gets one.

```requirements
story: As the chef, I want jstack to give my executive chef one safe route for each job, so that it never has to work around jstack to get work done.
items:
  - { id: R-JSTK-1, when: "the executive chef opens a second slice of a card it admitted and moved to Doing", then: "open_cook opens it in its own station. A request from any other actor is refused", status: planned }
  - { id: R-JSTK-2, when: "a running cook stops checking its lease, a process inside a cook's sandbox writes or touches the lease or any host record, and a cook checks its lease over its card channel", then: "the line check shows the first as quiet with the true age of its last check, the write fails and changes no heartbeat, and only the third renews the heartbeat", status: planned }
  - { id: R-JSTK-4, when: "the executive chef asks to park a cook", then: "its process group is proved gone, and its station is recorded as parked with a wip: commit, dirty, or unresolved. A dirty or unresolved station cannot be resumed", status: planned }
  - { id: R-JSTK-5, when: "the card check list at the grant's commit holds an invalid entry, and a valid entry is later changed in the working tree or on main, and open_cook names each", then: "the first is refused naming the entry before any launch step, with no slot, lease, card or station changed. The second launches with a check built from the entry at the grant's commit, whose text digest is that commit's", status: planned }
  - { id: R-JSTK-6, when: "the chef switches the kitchen off", then: "jstack refuses every gate run, review, landing and cook launch admitted afterwards, and the switch record verifies against the chef's key", status: planned }
  - { id: R-JSTK-7, when: "a check with proves exits 0 but its fresh report lacks a passing test of that exact name, has it skipped, or has that name twice", then: "the check fails", status: planned }
  - { id: R-JSTK-13, when: "a cook launch would take the kitchen above its cook limit, or the host is killed after any launch step before the next is recorded, or the machine restarts during a launch, and the host starts again", then: "no process runs unrecorded, and the card, lease, allocation and slot are as they were before the launch, or the launch is confirmed whole", status: planned }
  - { id: R-JSTK-17, when: "a launch's process starts but never acknowledges, or its slot cannot be confirmed", then: "jstack stops its process group, and frees the lease, allocation and slot only once no member of the group is alive", status: planned }
  - { id: R-JSTK-20, when: "station reconcile runs for a stopped cook whose station holds a valid pass, journal and log for its allocation, and for one whose station has uncommitted files", then: "the first is sealed as a hand-in once and its lease released, and the second is recorded dirty with its files left", status: planned }
  - { id: R-JSTK-24, when: "the kitchen is switched off while one cook waits for jstack's answer to its finalise request and another has had its answer, and the same is repeated with the grant revoked instead", then: "with the switch off, both seal and wait for the gates. With the grant revoked, the first is answered no and seals nothing, and the second seals and is recorded as never eligible to land", status: planned }
  - { id: R-JSTK-32, when: "the launcher of a running cook, or the host process running a check, is killed with no chance to clean up", then: "the watcher in its process group ends the whole group within five seconds, no member is left running, and the launch is then recorded stopped or the run interrupted", status: planned }
```

### Level 3. Gates, review and ==landing==

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| `run_gates` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. One `gates` event with the gate receipt. | Chiperus 3 | Runs the commands in `jstack-checks.json` at the grant's commit, through the protected runner, on a clean copy of a sealed candidate, and issues the gate receipt. |
| `request_review` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. One `verdict` event. | Chiperus 3 | Launches a reviewing cook whose actor is not in the candidate's contributor history, in a read-only station at the candidate. Its brief holds the sealed diff and gate receipt. |
| Decision channel | The reviewing cook's allocation, on descriptors 3 and 4, signed with its own actor key | Today's signed decision format | One line of JSON back. A `verdict` event, `passed`, `issues`, `inconclusive` or `withdrawn`. | The reviewing cook | Records the decision with `recordReview`. The cook may withdraw its verdict only while its allocation lives. After that only a new reviewing cook can supersede it. A withdrawn or superseded verdict never counts again. |
| `get_review` | Chiperus's actor. The chef's key. | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the pinned diff, findings, receipts and verdict | Chiperus 3 | Reads only. A replacement candidate inherits no evidence. |
| `land` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with the landed commit. `landing` events. | Chiperus 3 | `landLocal` for a named candidate, with the [evidence keys](architecture.md#evidence-keys) it needs. Refuses when main has moved, while a hold is on except for its fix, and while the kitchen is off. Moves the card to Review when its last slice lands. Then runs the kitchen's check on the new main, and a failure starts a hold. |
| `request_repair` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. `repair` events. | Chiperus 3 | A correction, diagnosis or trial for a recorded failure, within the [repair budget](../chiperus/README.md#when-a-repair-fails), counted per approved outcome and unmet requirement. An attempt is charged only once its launch is confirmed. A repair for main's failing check is the hold's one fix slice. |
| Red-main hold | jstack, from a failing check on main | [When things go wrong](../chiperus/architecture.md#when-things-go-wrong) | A `landing` event, `refused` with `hold`, for each landing it stops | Chiperus 3 | Names the failing check, the first bad commit and the fix slice. Lifts when that check passes on main, and records both. |
| `card_edit`, with `move` | Chiperus's actor | Chiperus's [card edits](../chiperus/api-contract.md#card-edits) | `done`. One `card` event. | Chiperus 3 | A move to Review needs a landing key for every slice in the card's slice list. A move to Done needs a current card verification key. The chef's move to Done on the display needs the same. |
| `verify_card` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `accepted`. One `check` event per command check, the last one final. `done` at once for a card with no command check. | Chiperus 3 | Runs every command check on the card through the protected runner, on a clean copy of the commit that holds all its slices, and records each result. A failure becomes a repair failure against the card, the commit and the check. |
| Look pass | The chef's key, from the Verify page | [When a card is done](../chiperus/architecture.md#when-a-card-is-done) | `done`. One `check` event. | The chef | Records the chef's pass or fail for one look check. The signature covers the kitchen, the card, the check's ID, the digest of its text and the commit. jstack refuses a commit that doesn't hold every slice of the card, and check text changed since. |
| `send_detective` and `jstack detective feature MENU` | Chiperus's actor. The chef's key. | Detective Chip's [events](../detective-chip/api-contract.md#events) | `accepted`, with one `investigation` event, `waiting`. The final event is the `investigation` event that closes this operation. | Detective Chip 1 by the chef, Chiperus 3 | Below. |
| Investigator's `report` | The investigation's allocation, on descriptors 3 and 4 | Detective Chip's [report](../detective-chip/api-contract.md#the-report) | One line of JSON back, accepted or refused whole | Detective Chip 1 | Checks the report against the pinned commit, as [how her report is checked](../detective-chip/architecture.md#how-her-report-is-checked) sets out. Writes the report record beside the investigation record. From level 4, the report is filed in the plans instead. |
| `kitchen_records` for the investigator | The investigation's allocation | Detective Chip's [model tools](../detective-chip/api-contract.md#model-tools) | `done`, with records from the snapshot | Detective Chip 1 | Reads only the records the investigation's snapshot holds. It never reads the live plans. |

An investigation request is accepted once, whenever it is valid, however busy the kitchen is. jstack writes it as `waiting` and appends its `waiting` event, and never refuses it for being busy. It refuses only for a reason that asking again can't fix, with the codes in Detective Chip's [events](../detective-chip/api-contract.md#events). A request repeated under its operation ID returns the first answer. A waiting request survives every restart. jstack starts it when the kitchen has room within its cook limit and no other investigation runs, in the order the requests arrived. A feature investigation is pinned to its menu's finishing landing, which jstack works out when it accepts the request. A fault review is pinned to main's latest landing when it starts, and a fault review in a kitchen with no landing yet waits for the first. Starting writes the investigation record with its snapshot, as [one investigation at a time](../detective-chip/architecture.md#one-investigation-at-a-time) sets out, and launches the investigator through the [one launch](architecture.md#allocations). jstack starts a stopped investigator again at most twice. It stops her while the kitchen is off, without counting that stop, and starts her again when it is back on. The one terminal event is the `investigation` event with `reported`, `clear` or `refused`, which closes the request's operation.

A finished menu's landing is the newest landing record among its cards' slices. Landings before level 3 have no landing record, so a menu finished before then cannot be investigated.

```requirements
story: As the chef, I want Detective Chip asked for once and started once, so that no investigation is lost and none runs twice.
items:
  - { id: R-JSTK-9, when: "an investigation is asked for while another runs and every cook slot is taken, the same request is repeated, and the host restarts", then: "jstack answers accepted once with one waiting event, and the repeat returns that answer and writes nothing. After the restart the request still waits. It starts once when room frees and the other has ended, pinned at its menu's finishing landing. Only a menu with no landing record is refused", status: planned }
  - { id: R-JSTK-15, when: "from level 3, a bound kitchen's chef runs integrate, or moves a card to Done on the display without a current card verification key", then: "jstack refuses integrate naming land, and refuses the move naming the missing evidence, and changes nothing", status: planned }
  - { id: R-JSTK-25, when: "land is asked for a candidate with a current gate receipt and review, and then with each of the candidate, its base, the grant's check revision, the gate receipt or the verdict substituted in turn", then: "the first moves main to exactly that candidate and writes one landing record holding its keys. Each substitution is refused, and main, the index and the files are unchanged", status: planned }
  - { id: R-JSTK-26, when: "the host stops after a landing's ref update but before its index and files are updated, while another process has edited one touched path since the landing began, and the landing is repeated", then: "main stays at the candidate, every other touched path is updated, the edited path is left as it is and named, the landing record and its events are written once, and no other landing on those refs runs until then", status: planned }
  - { id: R-JSTK-27, when: "a card's command check fails in verification and a correction slice lands, a slice is added to the card after a verification, and a check's text changes after it passed", then: "Done is refused each time naming the missing key, and is allowed only once every command check has passed and every look has the chef's pass at one commit holding every slice in the card's current slice list, for each check's current text", status: planned }
  - { id: R-JSTK-31, when: "a candidate's gates run twice and its card is verified once, each with several steps writing output", then: "each run has its own folder at runs/<job>/<UTC time>_<run ID>/ holding each step's stdout, stderr and result, no run writes another's folder, and each receipt names its run and the digest of each file it relies on", status: planned }
  - { id: R-JSTK-33, when: "a run's process group is killed while its record says running, and then a lookup, the line check and a host call each read it", then: "none of them reports it running. The first read finds the group gone and records the run interrupted, with its event, once", status: planned }
  - { id: R-JSTK-34, when: "runs of a command check pass, fail, pass their deadline, are stopped by a revocation, and lose their process", then: "their events end passed, failed, timed-out, stopped and interrupted, one each, and only passed counts as a pass", status: planned }
  - { id: R-JSTK-35, when: "[runs] keep_days is 2 and four run folders are 3 days old, one named by a live receipt, one by an open investigation, one by a release record and one by nothing. In a second case, keep_days is unset and folders are 29 and 31 days old", then: "only the folder named by nothing is removed in the first case, and only the 31-day-old folder in the second", status: planned }
```

### Level 4. The ==Plans== writer

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Outcome approval | The chef's key | [Approve the outcome](../chiperus/spec-to-cards.md#approve-the-outcome) | `done`. No event. | The chef | Stores one approval per requirement at `approvals/<requirement>.json`, in the `requirements` block format, replacing the one-spec form. |
| `compare_spec` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`, with each requirement's finding. One `compare` event. | Chiperus 4 | Records, for each requirement, its finding, its text digest and the code revision. For Met it also holds the protected runner's receipt for the named test passing at that revision. jstack runs that test itself. Chiperus never supplies a pass. |
| `publish_cards` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) and [write the cards](../chiperus/spec-to-cards.md#write-the-cards) | `done`, with each key's card ID and snapshot. One `menu` event and one `card` event per card. | Chiperus 4 | Writes every card and the menu in one plans commit, or none, with each card's snapshot. |
| `admit` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`. One `admission` event. | Chiperus 4 | Moves a card to Ready only if its snapshot still holds, and writes its admission record. |
| Report filing | The investigation's allocation, through its `report` | [Where findings go](../detective-chip/architecture.md#where-findings-go) | As the level 3 `report`, with where each finding went | Detective Chip 2 | Files the report record, Ideas, proposals and fault row changes in one plans commit, then appends its events once. |
| `/adopt P-ID R-ID`, `/dismiss P-ID` | The chef's key, from Chiperus's pane | [Proposed requirements](../detective-chip/architecture.md#proposed-requirements) | `done`. One `proposal` event. | Detective Chip 2 | Changes a proposal's state as Detective Chip's table sets out. |
| `/fault TEXT` | The chef's key, from Chiperus's pane | [Reviewing faults](../detective-chip/architecture.md#reviewing-faults) | `done`. One `fault` event, `recorded`. | Detective Chip 3 | Records the chef's fault source, from which jstack writes the row. |
| Fault rows | jstack only, from each fault source | [Reviewing faults](../detective-chip/architecture.md#reviewing-faults) | `fault` events | Detective Chip 3 | Below. |
| `send_detective` with `faults`, and `jstack detective faults` | Chiperus's actor. The chef's key. | Detective Chip's [events](../detective-chip/api-contract.md#events) | As the level 3 row | Detective Chip 3 by the chef, Chiperus 4 | Accepts a fault review request. Before this level it is refused, code `faults-later`. |

Fault rows follow Detective Chip exactly. The sources are her [one table of fault sources](../detective-chip/architecture.md#reviewing-faults), and the moves between states are her [one definition of a fixed fault](../detective-chip/architecture.md#when-a-change-is-done) and its abandonment rule. jstack does not restate them. What jstack adds is how it writes them. Each source record lists its fault row as an effect. jstack writes the row from that record in a plans commit, then appends the row's `fault recorded` event. Recovery writes a row for any source record that has none, so a row is never written twice or lost. A source recorded before this level gets no row. The old log moves to history on the first write, as Detective Chip sets out.

### Level 5. Many ==kitchens==

Every Chipwarden route arrives at this level. Chipwarden's levels 1 to 4 each need jstack's level 5, as [Chipwarden's build levels](../chipwarden/README.md#build-levels) say.

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Chipwarden's actor grant | The chef's key | [Who it is](../chipwarden/architecture.md#who-it-is) | `done`. No event. | Chipwarden 1 | Records the actor for Chipwarden, as level 1 does for Chiperus. |
| `operation` | Chipwarden's actor | [Replay](#replay) | `done`, with the state and any reply | Chipwarden 1 | The lookup, for Chipwarden's operations. Its trail is its own, so it never sees `planned`. |
| `kitchens` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, one row per kitchen | Chipwarden 1 | Lists the kitchen index, as below. |
| `kitchen_records`, `read_file`, `search_files` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, naming any part it couldn't read and why | Chipwarden 1 | Reads one kitchen's menus, cards, stations, leases, line check, trail, and waiting reviews and repairs, from its plans branch and records. File reads are at main in that kitchen's checkout. |
| Revocation | The chef's key | [Which kitchens it looks after](../chipwarden/architecture.md#which-kitchens-it-looks-after) | `done`. A `direction` event, `withdrawn`, for each open direction. | Chipwarden 1 | Writes the binding's revocation to the kitchen index, then refuses every request for that kitchen. Recovery appends any `withdrawn` event still due. |
| `kitchen_events` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, with events, or `epoch-changed` | Chipwarden 2 | As `read_events`, for any kitchen in the index. |
| `drift_check` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`, with each sign, its evidence, and the event sequence number it was worked out at | Chipwarden 2 | Works out Chipwarden's [one definition of drift](../chipwarden/README.md#drifting-off-plan) from one kitchen's records, as of the request's signed time. It is a pure reading, and writes nothing. |
| `direct`, `withdraw` | Chipwarden's actor | Chipwarden's [directions and answers](../chipwarden/api-contract.md#directions-and-answers) | `accepted` with the direction ID, or `done`. `direction` events. | Chipwarden 3 | Gives or withdraws one direction. Refuses a `direct` for a kitchen that is off, and any write after a final one. |
| `answer_direction` | Chiperus's actor | Chiperus's [model tools](../chiperus/api-contract.md#model-tools) | `done`. One `direction` event. | Chiperus with Chipwarden | Answers `working`, `done` or `refused`. The first `done`, `refused` or `withdrawn` is final and closes the `direct` operation. |
| `set_cook_limits` | Chipwarden's actor | Chipwarden's [model tools](../chipwarden/api-contract.md#model-tools) | `done`. One `cook-limit` event per kitchen. | Chipwarden 4 | Records every kitchen's limit as one record in the account folder, within the machine limit. |
| `__project-allocation` | Dog Pen, holding the installed broker's executable fence | Three arguments, the installation ID, the project and the allocation ID | One JSON object of at most 8 KB, with `allocation`, `state` and `station`. `state` is `held` and `station` is an absolute path. | Dog Pen | Reads a held allocation. |
| `__project-launch-cook` | Dog Pen, holding the fence | The same three arguments | The cook's own terminal | Dog Pen | The launcher, on the [one launch](architecture.md#allocations), with the fence handed over as it sets out. |
| `station reconcile`, from Dog Pen | Dog Pen, with its evidence of the exit | [Station recovery](architecture.md#station-recovery) | As at level 2 | Dog Pen | As at level 2. jstack proves the stop itself. |

The kitchen index has an entry for every live managed-project binding, written when the chef signs it. jstack refuses a name already in use. When this level ships, it adds an entry for each live binding signed before. Planning-only and pending bindings get none. `kitchens` lists each with its ID, name, checkout, whether it is on, its cook limit, and how many cooks are working, quiet, parked and stopped. Chipwarden's own journal records when it last read each kitchen in full. jstack keeps a copy of each kitchen's notice file in that kitchen's index folder, for Chipwarden to watch.

Cook slots move to the account at this level. jstack keeps the account's live cooks and open reservations in one file, changed only under the cook slots lock. A launch reserves a slot within the kitchen's and the machine's limits. It confirms the slot only when the cook acknowledges its start and the slot is still within the current limits. It keeps the slot charged until the process group is proved gone, as [allocations](architecture.md#allocations) sets out. A switch-off sets the kitchen's limit to zero, and a switch-on sets it to its `kitchen.config` number, until Chipwarden shares again.

```requirements
story: As the chef, I want only Chipwarden to steer kitchens and only each kitchen's executive chef to answer, so that nothing else can pose as either.
items:
  - { id: R-JSTK-8, when: "a read, direction, answer or cook limit is signed by an actor without a current grant, for the wrong role or kitchen, under an old grant generation, or with a time more than a minute out", then: "jstack refuses it and reads or writes nothing", status: planned }
  - { id: R-JSTK-16, when: "the kitchen is switched off or its limit lowered while a launch holds a reservation, or a reservation reaches two minutes while its process runs", then: "whichever takes the cook slots lock first wins. Either the launch starts within the old state, or it is refused and no process starts. A slot whose process runs is never freed by expiry", status: planned }
  - { id: R-JSTK-28, when: "Dog Pen launches a cook through __project-launch-cook, and the same cook is launched through open_cook", then: "both write the same launch record states and charge the same slot, the cook's descriptors 3 to 6 are jstack's channels in both, and Dog Pen's fence never reaches the cook", status: planned }
```

### Level 6. ==Releases==

| Route | Caller and signer | Schema | Reply and events | Used from | What it does |
|---|---|---|---|---|---|
| Release baseline | The chef's key | Below | `done`. No event. | The chef | Records, once, the last commit published before the kitchen had landing records, or `none` for a kitchen that has never published. Release preparation refuses until one exists. |
| `prepare_release` | Chiperus's actor | Chiperus's [preparing a release](../chiperus/api-contract.md#preparing-a-release) | `accepted`. `check` events, then one `release` event, `ready` or `red`. | Chiperus 5 | Below. |
| Release look | The chef's key, from the Verify page | Below | `done`. One `check` event. | The chef | Records the chef's pass or fail for one look line of the checklist. The signature covers the kitchen, the version, the release commit, the checklist's digest and the line's digest. |
| Release record | The chef's key | Below | `done`. One `release` event, `published`. | The chef | Records a release as published, once the chef reports that the publish command succeeded. |

Release preparation pins one commit and reads everything at it. It refuses a commit that doesn't descend from the last published commit, which is the latest release record, or else the baseline. It finds every card with a landing record between the two, and reports red naming any that isn't Done. It runs, through the protected runner on a clean copy of that commit, the kitchen's check, the release checks in `[release] checks`, and each command item of the checklist at `[release] checklist`. It records each result. The checklist is a Markdown list in the repository. Each item is a check list ID, which jstack runs, or a line the chef signs as a look. It drafts the notes into the plans at `releases/<version>.md`. It fills the version and commit into the command in `[release] publish`, as read at that commit. Preparation never contacts a publication destination.

The release is `ready` only when every result passed at that commit and every look line has the chef's pass for that commit and that checklist. The `ready` record holds the commit, the version, the checklist's digest, each result's ID, each look's signature, and the publish command with its digest. A new commit needs a new preparation, and no result or look carries over. The release record must name that commit, version and command digest, signed with the chef's key. jstack refuses any other.

```requirements
story: As the chef, I want a release handed to me ready to run and recorded only on my word, so that publishing is one decision and the record says exactly what went out.
items:
  - { id: R-JSTK-29, when: "release preparation pins a commit while main moves on, a checklist command fails at that commit, and a look line is unsigned. Then preparation runs at a later commit where the command passes and the chef signs the look for that commit", then: "the first is reported red naming the command and the look, with no publish command offered. The second is ready, holding that commit, the checklist digest, every result, the look's signature and the publish command. Neither makes a network call to a publication destination", status: planned }
  - { id: R-JSTK-30, when: "a release record is signed by an actor key, names a commit or version other than its ready record's, or names another publish command, and then one is signed by the chef for the ready record's commit, version and command", then: "jstack refuses the first three and records nothing, and records the fourth as published", status: planned }
```

### Not jstack ==routes==

Some writes in the contracts of Chiperus, Chipwarden and Detective Chip never reach jstack. They change no kitchen, so no kitchen route carries them.

| Write | Owner | Why it is not a route |
|---|---|---|
| `ask_chef` and `tell_chef`, and the phone push each one makes | The pane host, Nodeterm today and Dog Pen later, as [Chiperus's records](../chiperus/api-contract.md#what-it-records) set out | A notification is a record in the caller's own session journal. The pane host holds the outbox and does every retry. |
| Chipwarden's trail, journal, settings and `/order` | Chipwarden's own process, in its folder in the owner account | They are Chipwarden's own state, outside every kitchen. `/order` is the chef's command in Chipwarden's pane, and the model has no tool for it. |
| Chiperus's session journal | Its own Chipolata process | It is Chiperus's own state. |
| Saving a draft menu, in [Chiperus's authority](../chiperus/authority.md#what-chiperus-can-request) | None yet | No Chiperus level uses it. The level that does adds its route to this manifest. |

The pane host is the last place that can drop a repeated push. It sends each notification record with its delivery ID to the phone service, and writes the ID to its own ledger once the service accepts it. It never sends an ID that is already in its ledger. So every record is pushed at least once, and twice only when the pane host stopped between the service accepting it and the ledger write. The repeat carries the same delivery ID. jstack keeps no notification records and sends nothing.

```requirements
story: As the chef, I want one owner for my phone's pushes, so that a push is never lost between two systems that each think the other sent it.
items:
  - { id: R-JSTK-14, when: "Chiperus writes a notification record, and the pane host stops after the phone service accepted the push but before writing its ledger, then starts again", then: "the push is sent once more with the same delivery ID and never a third time, and jstack's records and event log are unchanged by the push", status: planned }
```

## ==Records==

| Record | Holds | Where |
|---|---|---|
| Operation | As in [every write](#every-write) | The kitchen's records, or the owner account for an account-wide write |
| Event | As in [Chiperus's contract](../chiperus/api-contract.md#events) | The kitchen's event log, with its pending marker and notice file beside it |
| Lease | `slice`, `holder`, `since`, `history`, `card`, `allocationId`, and the heartbeat, which is when the host last answered the cook's lease check | The kitchen's records. An unbound project keeps `jstack-lease.json` in the station's Git folder, as today. |
| Allocation | The cook, reviewing cook or investigator it admits, its station, card or investigation, repositories, paths, operations, the writes its admitting request allows, and its spend limit | The kitchen's records |
| Launch and stop | The launch's state, its launcher, its process identity, and when its group was proved gone, as in [allocations](architecture.md#allocations) | The kitchen's records |
| Hand-in | The sealed candidate, as in [pin the candidate](architecture.md#pin-the-candidate) | The private review store |
| Gate receipt and verdict | The gate results and the reviewing cook's signed verdict, under their [evidence keys](architecture.md#evidence-keys) | The private review store |
| Landing | The operation ID, the refs before and after, the candidate, its card and slice, and its evidence keys | The kitchen's records |
| Card verification | The card, the commit, the slice landings it covers, and each check's result or look pass, under its evidence key | The kitchen's records, and a summary in the plans |
| Repair and hold | Each repair attempt against its failure. A hold's failing check, first bad commit and fix slice. | The kitchen's records |
| Run | One run of a long job, in its own folder, as in [runs](#runs) | The kitchen's records, at `runs/<job>/<UTC time>_<run ID>/` |
| Card, menu, approval, proposal | As in [spec to cards](../chiperus/spec-to-cards.md) and [Detective Chip](../detective-chip/architecture.md#proposed-requirements) | The plans |
| Fault row | As in [Detective Chip](../detective-chip/architecture.md#reviewing-faults) | The plans, at `[paths.shared] faults` |
| Investigation and report | As in [Detective Chip](../detective-chip/architecture.md#one-investigation-at-a-time), with each waiting request | The kitchen's records, and from level 4 the plans |
| Kitchen switch | On or off, signed by the chef | The kitchen's records |
| Release | Its commit, version, checklist digest, results, look signatures, publish command, and whether it was published | The kitchen's records |
| Actor grant, kitchen index entry, cook limits, cook slots | As in [Chipwarden](../chipwarden/architecture.md) | `~/Library/Application Support/jstack/` |

### ==Runs==

A long job is a gate run, a card verification check, the kitchen's check on main after a landing, one of Detective Chip's check runs, or a release check. Every run of one gets its own folder in the kitchen's records, `runs/<job>/<UTC time>_<run ID>/`, holding each step's stdout, stderr and result. The display's run view reads these folders, as the [review detail decision](../dashboard/decisions/0001-review-detail-view.md) sets out. A receipt names the run it came from, and the digest of each file in that folder it relies on.

A run ends one of five ways. Each is its own event outcome, as [Chiperus's events](../chiperus/api-contract.md#events) list them, because each needs a different next step.

| Outcome | Means | What follows |
|---|---|---|
| `passed` | The job ran and passed | It counts as a pass |
| `failed` | The job ran and failed | A repair, or a fault row from its source |
| `timed-out` | The job passed its deadline, and jstack ended it | A look at the job or its budget, not the code |
| `stopped` | It was stopped on purpose, such as by a revocation | Nothing, or a new attempt once allowed |
| `interrupted` | Its process group was lost | A new attempt. The run issued no receipt, so it changed nothing protected. |

jstack never reports a run as running from its record alone, as [the event log](architecture.md#the-event-log) sets out. A retry is a [new attempt](#a-retry-is-a-new-attempt).

jstack removes a run's folder once `[runs] keep_days` days have passed since the run ended, or 30 days when that is unset. It does this at the start of a host call. It never removes a folder that a live receipt, a release record or an open investigation names. A receipt is live while a candidate, landing or card verification still relies on it.

The run folders, the five outcomes and the retention setting come from the [Dagu decision](decisions/0001-dagu.md#ideas-jstack-takes).

## Kitchen ==settings==

Each kitchen's `kitchen.config` holds the settings that jstack, Chiperus, Chipwarden and Detective Chip read. When a required setting is missing, the route that needs it refuses and names the setting. Settings marked new are added to a kitchen when the level that reads them ships.

| Section and setting | Holds | Read by |
|---|---|---|
| `[paths.shared] trail` | The decision trail's folder, in the plans, by the [path rule](plans.md#where-paths-resolve) | Chiperus, Chipwarden and Detective Chip |
| `[paths.shared] faults` | The fault log, in the plans, by the [path rule](plans.md#where-paths-resolve) | Fault rows, Detective Chip, the kitchen display |
| `[paths.shared] todos` | Cooks' to-do lists. Never in a bound kitchen's plans. | The line check |
| `[paths] private` | Paths that never leave the machine | Git's gates |
| `[tests] command` | The command the kitchen's own `check` verb runs for people. It is not a gate in a managed kitchen. | The kitchen's `check` |
| `[tests] one` | New. The command that runs one named test and writes its JUnit report to `$JSTACK_JUNIT`, with `{test}` in it | [Report check](../detective-chip/architecture.md#how-her-report-is-checked) |
| `[tests] paths` | New. Git pathspec globs of test code, fixtures and test configuration, read at the pinned commit. Without it, every covered finding is refused. | [Report check](../detective-chip/architecture.md#how-her-report-is-checked) |
| `[team] cook`, `cook_env`, `cook_agent` | The command that runs a cook on another runtime, the variables it gets, and the canvas agent that starts it | Today's `open-cook`, in an unbound project |
| `[team] cook_limit` | New. The most cooks at once. Required by Chiperus. | Managed cook launch |
| `[team] park_minutes` | New. How long a parked cook has to reach a safe point. Required by Chiperus. | `park_cook` |
| `[team] cook_model` | New. The model a native cook runs on | Managed cook launch |
| `[commit]` | How the repository writes commits | `commit` |
| `[budgets]` | What may be paid for, the GitHub API rate and telemetry | Every route that reaches the network |
| `[display] rebuild` | The command that rebuilds the kitchen display after a landing that changes it | `integrate` |
| `[release] checks`, `checklist`, `publish` | New. Release-only checks as check list IDs, the checklist's path, and the publish command the chef runs, with `{version}` and `{commit}` in it | Release preparation |
| `[chipwarden] menu_limit`, `landing_gap` | New. Two drift sign thresholds | `drift_check` |
| `[detective] review_after`, `review_every`, `check_seconds` | New. When a fault review is due, and how long one check run may take | Chiperus, [report check](../detective-chip/architecture.md#how-her-report-is-checked) |
| `[runs] keep_days` | New. How many days a run's folder is kept after the run ended, 30 when unset | [Runs](#runs) |

## Kitchen ==files==

| File | Holds |
|---|---|
| `jstack-checks.json` | The gate policy, unchanged |
| `jstack-card-checks.json` | The [card check list](../chiperus/api-contract.md#the-check-list). Each entry has an `id` and exactly one of `run`, a non-empty list of arguments, or `look`. `proves` needs `report`, a path inside the worktree. `inputs`, optional, lists the paths the check reads. `open_cook` takes only an entry with `run`. |
| `kitchen/jstack.lock` | jstack's version and the hash of each file `sync` copied in |

## What ==exists== today

| Part | Starting point in the code |
|---|---|
| Operation records | The repair ledger separates admission from confirmed dispatch, and the landing records an operation with its old and new refs, in [`init_landing_refs.go`](../../jstack/cli/go/init_landing_refs.go). |
| Sealed hand-in | [`init_chipolata_finish.go`](../../jstack/cli/go/init_chipolata_finish.go) accepts a hand-in only from matching durable evidence. |
| Plans writes | [`project_publish.go`](../../jstack/cli/go/project_publish.go) locks the plans checkout, rechecks the binding, and commits with a compare-and-swap and a journal. |
| Actor signatures | The managed reviewing cook signs its decisions with its own key. |
| Card verification | `card verify` uses a matching receipt or runs the command in a clean worktree, without the check list, events or repair failures. The Verify page signs look passes. |
| Investigations | `detective-chip.ts draft` checks a report's fields, origins and lines. The faults module reads rows a playbook writes. |
| Dog Pen launch | Dog Pen's [`cook`](../../dog-pen/cook.go) calls `__project-allocation` and `__project-launch-cook`, which jstack does not have yet. |
| Station recovery | Dog Pen's `reconcile` observes its own runs. Cleanup of jstack's stations is manual. |
