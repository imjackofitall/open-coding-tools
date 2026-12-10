---
title: Private plans
summary: Where a kitchen's plans live, how jstack finds them from the managed-project binding, the one writer that changes them, who may read them, and how today's board moves across.
swipe: plans
type: contract
status: partial
availability: The managed-project binding, protected plans checkouts and a one-card publish route ship. The two layouts, the full Plans writer, the reader rules and the cutover are specified, not built.
order: 63
related:
  - README.md
  - architecture.md
  - api-contract.md
  - ../chiperus/spec-to-cards.md
  - ../chiperus/authority.md
  - ../chiperus/api-contract.md
  - ../detective-chip/architecture.md
  - ../chipwarden/architecture.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

The plans are a kitchen's private records. They hold its cards, menus, approvals, proposals, decision trail, fault log and investigation reports, kept apart from the project's code. This page says where the plans live and how every route finds them. It says how they are written and read, and how a kitchen moves from today's board to them. The [architecture](architecture.md) says how the rest of jstack keeps its promises. The [API contract](api-contract.md) lists its routes.

## Where the ==plans== live

A kitchen keeps its plans in one of two layouts. The kitchen does not choose a layout in `kitchen.config`. Its managed-project binding decides. A kitchen with a binding uses the standalone layout, and a kitchen without one uses the in-repo layout.

| Layout | Plans folder | Plans Git root | Who uses it |
|---|---|---|---|
| In-repo | `.plans/` in the code checkout | The code repository, when `.plans/` is tracked. Or `.plans/` itself, when it is its own Git repository that the code repository ignores. | A kitchen with no binding. Today's board, card verbs and display work here unchanged. |
| Standalone | `.plans/<namespace>/` in a private plans checkout | The private plans checkout | A kitchen with a binding, for planning only or managed |

A standalone plans checkout is its own Git repository, outside every code checkout. Projects with the same authorised readers may share one. Each project has its own namespace inside it, `.plans/<namespace>/`, named in its binding. A namespace separates projects. It is not a permission. Anyone who can read the plans checkout can read every namespace in it. So the chef shares a plans checkout only between projects that have the same readers.

A namespace holds exactly what an in-repo `.plans/` folder holds, and these too:

| Path in the namespace | Holds |
|---|---|
| `<area>/README.md`, `<area>/cards/<ID>.md` | An area and its cards |
| `menus/` | Menus |
| `menus/ready/<card>.json` | A card's ready-to-build record, as [admit to Ready](../chiperus/spec-to-cards.md#admit-to-ready) sets out |
| `approvals/<requirement>.json` | One outcome approval per requirement, signed with the chef's key |
| `proposals/<proposal>.md` | Detective Chip's proposed requirements and their state |
| `reports/<investigation>.json` | Accepted investigation reports |
| `cutover.json` | The record of the cutover that filled the namespace, if one did |
| The `trail` and `faults` paths in `[paths.shared]` | The decision trail and the fault log |

An area may not be named `menus`, `approvals`, `proposals` or `reports`.

Only a kitchen with a binding gets managed cooks. In the in-repo layout a tracked `.plans/` is in every station, so a cook could read it. That is one reason the binding needs the standalone layout.

## Where paths ==resolve==

Every plans path is written the same way in both layouts. It starts `.plans/`, as in `[paths.shared] trail = ".plans/trail"`. jstack resolves it with one rule:

| Layout | `.plans/P` resolves to |
|---|---|
| In-repo | `P` in the code checkout's `.plans/` folder |
| Standalone | `P` in `.plans/<namespace>/` of the plans checkout |

So `.plans/faults.tsv` without a binding is `.plans/faults.tsv` in the main code checkout. With a binding it is `.plans/<namespace>/faults.tsv` in the plans checkout. `kitchen.config` stays the same when a kitchen is bound, and every relative link inside the plans keeps working.

The keys of `[paths.shared]`:

| Key | Kind | Rule |
|---|---|---|
| `trail` | Plans | Must start `.plans/` |
| `faults` | Plans | Must start `.plans/` |
| `todos` | A cook's working file, not a record | In the standalone layout, must not start `.plans/`, because cooks never reach the plans. Resolves against the main code checkout. |

jstack refuses a plans path that is absolute, holds `..`, leaves `.plans/`, passes through a symbolic link, or names a reserved path from the table above. The refusal names the key and says how to fix it. A key not in this table resolves against the main code checkout, as today.

`jstack plans where` reports the kitchen's layout, its plans folder, its plans Git root, its namespace and every resolved shared path. It reads nothing else and changes nothing.

```requirements
story: As the chef, I want every plans path to land in one place I can predict, so that no record is written where I am not looking.
items:
  - { id: R-PLANS-1, when: "kitchen.config sets trail to .plans/trail and the kitchen has no binding, and then the same kitchen is bound to a plans checkout under a namespace", then: "jstack plans where reports the in-repo layout and the trail in the code checkout's .plans/trail, then the standalone layout and the trail at .plans/<namespace>/trail in the plans checkout, and every other .plans/ key moves the same way", status: planned }
  - { id: R-PLANS-2, when: "a plans key in [paths.shared] is absolute, holds .., leaves .plans/, passes through a symbolic link or names a reserved path, or a bound kitchen's todos starts .plans/", then: "every route that reads it refuses, naming the key and the fix, and reads or writes nothing", status: planned }
```

## Kitchen ==identity==

The managed-project binding is the chef's signed record that makes a project a kitchen. It is kept in the code checkout's `.git/jstack/` and signed with the chef's key. It names:

| Field | Holds |
|---|---|
| Project namespace | Lower-case words joined by hyphens, unique in its plans checkout |
| Code root and code identity | The canonical main checkout of the code repository, and the identity of its Git folder |
| Integration ref | The full `refs/heads/` branch work lands on. jstack reads specs on it. |
| Plans root and plans identity | The canonical root of the standalone plans checkout, and the identity of its Git folder |
| Plans branch | The full `refs/heads/` branch the Plans writer commits to |
| Managed scope | For a managed kitchen, its paths, actions and accepted check revision, as in [authority](../chiperus/authority.md) |

A kitchen's ID is its code identity and namespace, as [Chipwarden](../chipwarden/architecture.md#which-kitchens-it-looks-after) uses it.

Every route resolves a kitchen the same way, before it reads or writes anything:

1. Find the installation record. A caller names a kitchen by its ID, or by a path inside its main checkout. jstack maps that path to an installation record by Git identity. From then on the path plays no part.
2. Check the installation record's signature, and that it names a canonical main checkout, not a linked worktree.
3. Read the binding. Check the chef's signature, and that it names that code root, code identity and namespace.
4. Check the plans root. It must be outside the code checkout and have its own `.git` folder. It must still have the signed plans identity and have the plans branch checked out. Its `.git/jstack/owner.pub` must hold the same chef key as the code checkout's.
5. Check that the protected destinations list in the owner account names the code root with its integration ref, and the plans root with its plans branch.
6. Check that no other binding in the owner account names the same plans repository and namespace.

Any failure refuses the route with the reason, and nothing is read or written. A route that writes repeats steps 3 to 6 under the plans lock, just before it commits.

A binding is pending, switching, live or revoked, as [the cutover](#cutover-from-today-s-board) sets out. Only a live binding makes the kitchen bound. A switching binding also stops every route from writing the old source, because every route makes this one check. A revoked binding refuses every route but the chef's reads. A planning-only binding reads and writes the plans, and admits no managed work.

No route finds the plans any other way. To decide which plans to read or write, a route never uses the working directory, `--kitchen`, `DASH_ROOT`, the display's selected board, an environment variable, a station's files or a symbolic link. A cook's own card verbs find the kitchen through its allocation, below.

Two bindings may name the same plans repository under different namespaces, as long as the same chef key signed both. jstack refuses a binding to a plans repository already bound under another key.

```requirements
story: As the chef, I want every reader and writer to reach the plans I bound and nothing else, so that a stray folder or a moved checkout can never become my kitchen's records.
items:
  - { id: R-PLANS-3, when: "a binding's plans root is inside the code checkout, is not a standalone Git checkout, has a different Git identity from the signed one, does not have the signed plans branch checked out, or has a different chef key from the code checkout", then: "every route for that kitchen refuses with the reason before reading or writing the plans", status: planned }
  - { id: R-PLANS-4, when: "a second binding names a plans repository already bound, with the same namespace, or with another namespace under a different chef key", then: "the second binding is refused. With another namespace under the same key, each kitchen reads and writes only its own namespace", status: planned }
  - { id: R-PLANS-5, when: "a chef or Chiperus route for a bound kitchen runs from a subfolder or linked worktree of the code checkout, or with --kitchen or DASH_ROOT naming a folder that has its own .plans/", then: "it reads and writes only the bound namespace, or refuses a --kitchen that names a different kitchen, and never touches that folder's .plans/", status: planned }
```

## The Plans ==writer==

The Plans writer is the one route that changes a bound kitchen's plans. The kitchen display, Chiperus's tools, a cook's card channel and jstack's own filings all go through it. It runs in the broker. It never moves a code ref or changes a code checkout. It never pushes, fetches or changes a remote.

### The ==branch== is the authority

Every route reads the plans from the tip of the plans branch, through Git's objects. It never reads the checked-out files. The checked-out files are a view for the chef to browse. After each commit, the writer brings the view up to date for the paths it wrote, one path at a time. It updates a path that holds its before content. A path that holds neither its before nor its after content is the chef's edit. The writer leaves that path and names it. So a half-updated view, or the chef's unsaved edit, never changes what any route reads.

### One call, one ==commit==

A call is a list of typed mutations. Each mutation does one of these: creates a record, changes named fields of one record, adds a trail or fault row, moves a card's lane, or archives or restores a card. A mutation that changes an existing record names the version of it the caller read. That version is the record's blob at the tip the caller read.

Under the plans lock, the writer reads the tip. It checks that every named version is still the current one, and applies the mutations. Then it checks every record the call changes, whole, against its record rules. For a card, these are:

- its ID, its claims and its evidence are unchanged
- any lane move is one its lane's rules allow
- the second rule below

Only then does the writer build the commit from the tip, without touching the plans checkout's index. It moves the branch to that commit in one compare-and-swap.

A card's admission rules are checked when managed work is admitted, not on every write. There are four. Every check names an entry in the check list. Every owned path is inside the grant. The card's slice list holds the slice. The outcome approval allows it. [`open_cook`](api-contract.md#level-2-stations-and-cooks) checks them and records what it checked in the card's admission record. So a card the cutover imported is read and edited as it is. It is refused only when work would start on it.

Each call is one commit on the plans branch. The commit holds every record that call writes and nothing else. These are each one commit: a `publish_cards` call with its menu, a filed report with its Ideas, proposals and fault rows, a cutover copy, and a single trail row. The commit message carries the call's subject, its `Plans-Operation` and `Plans-Namespace` trailers, and the actor.

A version that is no longer current refuses the whole call, naming the record, the version the caller read and the current one. Nothing is merged field by field. The caller reads again and sends a new call. So two edits that each look fine can never combine into a card that breaks a rule. The chef's edits survive Chiperus writing a card again, because Chiperus must first read the card as the chef left it.

Two rules hold for every card. Its ID, its claims and its evidence are never changed or removed by anyone. Its words, slices, checks and owned paths do not change while one of its slices has a live allocation.

From level 4, undo is a new call. It names a commit. For each record that commit changed, the undo restores the version from before. It names the version that commit left as the version it read. If any of those records has changed since, the undo is refused as a conflict. The undo writes a new commit, and history is never rewritten.

Trail rows and fault rows are only ever added, each under its own key. A row whose key already exists is a replay or a conflict like any other. After a fault row is added, only its `cause`, `change` and `state` change. Only jstack's fault rows route changes them.

### The plans ==lock==

There is one plans lock per plans repository, so kitchens that share a repository share its lock. Only the broker takes it, in the order the [architecture](architecture.md#locks) sets. That order puts it after the cook slots, station and landing locks, and before the event log lock. A call holds the plans lock from reading the tip until the branch has moved and its events are appended. The call moves the branch while it also holds the event log lock, as [the event log](architecture.md#the-event-log) sets out.

### ==Replay== and recovery

Each call is an operation, as in [every write](api-contract.md#every-write). Its stored request is the list of typed mutations. Just before moving the branch, the writer adds the base tip and the prepared commit to the operation record.

| Found on a repeat, or by recovery | What the writer does |
|---|---|
| A reply | Returns that reply and writes nothing |
| The prepared commit on the plans branch | The call committed. It finishes the view, appends any missing events and writes the reply. |
| The prepared commit not on the branch | The call changed nothing. It checks authority and every named version again at the current tip, then prepares the call again from the stored mutations, or refuses it as a conflict or as revoked. |
| A different request digest | Refuses it as a conflict |

### Foreign ==commits==

The writer records the tip after each commit it makes. A tip it did not record means someone else moved the branch. That may be a direct commit, a reset or a push into the plans repository. Then the writer refuses every call with `foreign-commit`, naming each commit it did not make, and writes nothing. The chef either moves the branch back or runs `jstack plans adopt COMMIT`, signed with the chef's key. Adopting checks every record at that tip whole, as any call does. It then records that tip as the writer's tip.

jstack's commit hook also refuses a direct `git commit` in a protected plans checkout, and names the writer. The hook catches a mistake early, but a hook can be skipped. The writer's own check is the guarantee.

### Who writes ==what==

| Record | Written by |
|---|---|
| Card and menu | Chiperus, with `card_edit`, `publish_cards` and `admit_card` from level 2, and split, merge and undo from level 4. The chef, signed, from the display. jstack, for the card a launch takes at its confirmation, the move to Review after a landing, verification results and Detective Chip's Ideas. A cook, for `claim`, `suggest` and `log` on its own allocation's card only. |
| Outcome approval | The chef, signed |
| Proposal | jstack, from an accepted report. Its state changes only by the chef's signed `/adopt` or `/dismiss`. |
| Report record | jstack, when it accepts a report |
| Trail row | Chiperus, in its own kitchen's trail |
| Fault row | jstack only |
| Cutover record | `jstack plans cutover` |

Chipwarden and Detective Chip write nothing to the plans. A cook's card verbs reach the broker over its allocation's card channel, as [allocations](architecture.md#allocations) sets out. The broker checks that the allocation is live and that the card is that allocation's card. A cook never has a path to the plans.

### What it ==refuses==

The writer refuses, and writes nothing, when:

- the kitchen does not resolve, as in [kitchen identity](#kitchen-identity), or its binding is revoked
- the binding is still pending or switching in its cutover, except for that cutover's own copy call, below
- a path is outside the caller's namespace, under `.git`, ignored by the plans repository, a symbolic link, a submodule or not a regular file
- the actor may not write that record, as in the table above, or a cook names a card other than its allocation's
- the [checkout grant and outcome approvals](../chiperus/authority.md) do not allow the write
- a version the caller named is no longer current, or a record the call leaves breaks its rules
- the call would write a path with unsaved changes in the plans checkout
- the branch tip is a commit the writer did not make
- the call names a code path or code ref
- an operation ID is repeated with different input
- the call carries inline evidence larger than the limit in [evidence](#evidence)

```requirements
story: As the chef, I want each change to my plans written once and whole, without losing anyone's edits, so that a crash, a retry or two writers at once can never leave a half-written, doubled or broken record.
items:
  - { id: R-PLANS-6, when: "a Plans writer call writes several records", then: "the plans branch gains exactly one commit holding exactly those records and naming the call's operation ID, and the code refs, index and checkout are unchanged", status: planned }
  - { id: R-PLANS-7, when: "the writer stops at any point in a call, and the call is then repeated with the same operation ID and input", then: "the plans branch holds that call's records in exactly one commit, the checked-out files of the paths it wrote match the branch except a path someone else edited, which is left and named, and the reply is the same as the first", status: planned }
  - { id: R-PLANS-8, when: "two calls for kitchens that share a plans repository arrive at the same time", then: "each is written as its own commit, one after the other, and neither loses a record of the other", status: planned }
  - { id: R-PLANS-9, when: "two callers each change a different field of the same card from the same version, and a call's mutations are each allowed but together leave a card that breaks one of its rules", then: "the second caller's whole call is refused naming the card and both versions, and the other call is refused naming the rule. Neither writes anything", status: planned }
  - { id: R-PLANS-10, when: "the plans checkout has unsaved changes at a path a call would write", then: "the call is refused naming the path. Unsaved changes at any other path are left byte for byte", status: planned }
  - { id: R-PLANS-11, when: "a commit reaches the plans branch other than through the writer, with the commit hook or without it, and then a writer call arrives, and then the chef adopts that commit with a signed plans adopt", then: "the call is refused naming the foreign commit and writes nothing. After the adoption, which checks every record whole, the next call writes on top of it", status: planned }
  - { id: R-PLANS-12, when: "an actor writes a record the writer table does not list for it, a cook names a card other than its allocation's, or a call changes the words, slices, checks or owned paths of a card with a live allocation", then: "the writer refuses it and writes nothing", status: planned }
  - { id: R-PLANS-24, when: "Chiperus undoes one of its own card edits, and then undoes an edit whose card the chef has changed since", then: "the first writes a new commit restoring each record that edit changed. The second is refused as a conflict naming the card, and nothing is written", status: planned }
  - { id: R-PLANS-25, when: "the plans checkout's files differ from the plans branch, through the chef's unsaved edit or a view left half updated by a crash, and each reader shipped at that level reads the plans. At level 1 these are the display, the CLI, and Chiperus's read_trail and kitchen_status. From level 2 they include read_board", then: "every one of them reads the records as the branch holds them", status: planned }
```

## Who can ==read== what

| Reader | What | How |
|---|---|---|
| The chef | Every namespace the chef's key bound | The plans checkout directly, and the CLI and display with the chef's key |
| A cook, including a reviewing cook | Nothing in the plans. No tree its station repository holds names a `.plans/` path. | jstack copies in what the cook needs at launch. That is the brief, the check, and for a reviewing cook the approved outcome text. [The trust boundary](architecture.md#the-trust-boundary) sets out what its station repository and sandbox hold. |
| [Chiperus](../chiperus/README.md) | Its own kitchen's namespace | Its tools, each one a route. From Chiperus's level 1, its file tools and confined shell refuse any path in the plans root. |
| [Chipwarden](../chipwarden/README.md) | Menus, cards and trail of every kitchen in the kitchen index | Signed `kitchen_records` reads, resolved by each kitchen's binding |
| [Detective Chip](../detective-chip/README.md) | Her investigation's snapshot only | `kitchen_records`, from the snapshot jstack took at one plans commit when the investigation started |
| The [kitchen display](../dashboard/README.md) | As the chef, one namespace | Each request carries the chef's proof. It writes only through the writer, as the chef. |
| [Play Pen](../play-pen/README.md) | Nothing in the plans | |

A read without the chef's proof, or a signed actor request the actor's grant does not cover, returns nothing.

```requirements
story: As the chef, I want only the readers I chose to see my plans, so that a cook can never read the plan it is working to and nothing leaks through a side door.
items:
  - { id: R-PLANS-13, when: "a managed cook and a command its check runs try to read the plans root, a Git object from before the cutover that is outside the station's minimal set, the main checkout's .git folder, the kitchen's records, the private review store, the owner account folder or another station", then: "every read fails, the station repository holds no object outside its minimal set, and its environment, descriptors, brief and Git config name no plans path, gitlink or credential", status: planned }
  - { id: R-PLANS-14, when: "Chiperus's file tools or confined shell name a path in the plans root, the main checkout's .git/jstack folder or a station", then: "the call is refused and nothing is read", status: planned }
  - { id: R-PLANS-15, when: "the kitchen display or the CLI reads a bound kitchen's plans without the chef's key, or with it", then: "without the key the read is refused and returns nothing. With the key the read returns that kitchen's namespace and nothing from any other", status: planned }
  - { id: R-PLANS-16, when: "the plans change after an investigation starts", then: "Detective Chip's kitchen_records returns the records as they stood in her snapshot", status: planned }
```

## ==Evidence==

The plans keep these in Git: cards, menus, approvals, proposals, report records, trail rows, fault rows and the cutover record. Any evidence up to 64 KiB of text is written inline. Executable checks, fixtures and the check lists stay with the code, so the code's commit pins them.

These stay out of Git: sealed hand-ins and their diffs, gate receipts, verdicts, test reports, logs, screenshots, and any other evidence that is larger than 64 KiB or not text. They live in the private review store in the owner account, outside both checkouts. The plans record names each item by its ID, size and SHA-256.

The store has the same readers as the plans. Only the broker reads its folders. The chef reads it through the CLI and display. Chiperus reads it through `get_record` and `get_review`, Detective Chip through her snapshot, and Chipwarden through its signed reads. A reviewing cook gets only the pinned diff of the candidate it reviews, which jstack copies in. A read whose bytes do not match the recorded SHA-256 reports the mismatch and returns nothing. The store keeps an item while any plans record names it.

```requirements
story: As the chef, I want bulky evidence kept out of my plans but as private as they are, so that the plans stay small and the evidence stays trustworthy.
items:
  - { id: R-PLANS-17, when: "a writer call carries inline evidence larger than 64 KiB or not text, or a stored item is read by a cook, without the chef's proof, or with bytes that do not match its recorded SHA-256", then: "the call or read is refused naming the reason, and nothing is written or returned", status: planned }
```

## ==Cutover== from today's board

A kitchen with an in-repo board moves to the standalone layout once, when it is first bound. The chef runs `jstack plans cutover`, signed with the chef's key. It names the plans checkout, its plans branch and the namespace.

```mermaid
flowchart LR
  accTitle: Cutover from an in-repo board
  accDescr: jstack checks the old board, the chef signs the binding as pending, jstack copies the board at one pinned source revision into the namespace in one plans commit, then fences every old writer and waits for those already writing to finish, checks the old board still matches the copy, and makes the binding live. A stop after the fence resumes the same switch.
  Check["Check the old board"] --> Bind["Bind, pending"] --> Copy["Copy one pinned revision"] --> Fence["Fence and drain old writers"] --> Verify["Check the copy still matches"] --> Live["Make the binding live"]
```

1. **Check.** jstack refuses when the old source has unsaved changes, a station holds a lease, the namespace already holds anything but its own earlier cutover, or `[paths.shared] todos` points under `.plans/`. Cooks' to-do lists are not records. So the chef first moves that setting into the code checkout, such as `.scratch/todos`. The old source stays writable.
2. **Bind, pending.** The chef signs the binding with `jstack binding sign`. It is pending. No route treats the kitchen as bound, and the old source stays the board everyone reads and writes.
3. **Copy.** jstack copies the old source at one exact source revision into the namespace, in one Plans writer call. That is the only call a pending binding allows. The request names the revision. The old source is the nested `.plans/` repository when there is one, and the revision must be its tip. Otherwise it is the files the code repository tracks under `.plans/`. The revision must then be a commit on the integration ref whose tree tracks `.plans/`. The copy reads `.plans/` in that commit's tree, never the working tree or a later tip. The same call writes `cutover.json`. It holds the old source's Git identity and the source revision. For each file it holds the old path, blob and new path. Each file keeps its bytes, except files that move in the one-card pilot's shape. jstack rewrites their relative links to the new paths, and `cutover.json` marks each rewritten file. The copy checks only that each card can be read and has its ID. It checks none of the admission rules. Ignored and untracked files are not copied. A rerun finds the call by its operation ID and writes nothing new.
4. **Fence and drain.** The chef signs the switch. jstack takes the old source lock alone. Every jstack route that writes the old source holds that lock shared, from the moment it checks the binding until its commit is done. So taking it waits for every old writer already past its check to finish, and no new one can start. Under the lock, jstack records the binding as switching, then lets the lock go. From that record on, every old writer that checks the binding refuses and names the cutover. That holds because every route finds the board through the one [kitchen identity](#kitchen-identity) check, which reads the binding's state. The old source stays readable. The chef's own Git is not a jstack route, so the next step catches anything it wrote.
5. **Check the copy.** For a nested repository, its tip must still be the source revision. For a tracked board, the chef stops tracking `.plans/` with an ordinary commit to the code repository. That commit leaves the files on disk. Every other commit on the integration ref after the source revision must leave the `.plans/` tree as it was at the source revision. The untracking commit must remove it whole. The integration ref's tip must not track `.plans/`. If either check fails, the binding stays switching and the old writers stay fenced. The chef copies again, which a switching binding also allows, naming a new source revision. For a nested repository that is its tip. For a tracked board it is the newest integration ref commit that still tracks `.plans/`. Once the untracking commit exists, that is its parent. A copy that names any other revision is refused. Then the chef runs the switch again.
6. **Live.** In one record write, jstack makes the binding live, records the old source as retired with its Git identity and source revision, and writes the kitchen's first switch record, `off`. The CLI and display both decide by the live binding, so they switch at the same moment. At jstack level 1 only a binding marked `fixture` goes live. Any other is refused with code `level`, naming level 2. So a real kitchen is bound only once cooks can run through the broker.

A stop before the fence leaves the binding pending, and the old source live and writable. The cutover can then run again. A stop at or after the fence leaves the binding switching, with the old writers fenced. The next run of the switch, or the next host call for that kitchen, resumes at the check of the copy. So no write to the old source can land between the check of the copy and the binding going live. The cutover never moves a code ref. The retired source stays readable, with every card proof as it was.

What is carried over:

- every card, as it is, with its ID, words, slices, checks, claims and log
- every menu
- the trail
- the fault log

A namespace may be in the one-card pilot's shape, with `cards/` and `README.md` directly inside it. The cutover moves those two into an area named after the namespace. Signing keys are not copied. The plans checkout gets the chef's public key.

Imported cards stay readable as they are. A card whose checks name no entry in the check list, or whose owned paths are outside the grant, is still read, shown and edited. It is refused only when managed work would start on it, and the refusal names each reason, as [one call](#one-call-one-commit) sets out. A card already in Doing or Review when jstack's level 2 ships is checked once, and one that fails stays unadmitted with its reasons, as [level 2](api-contract.md#level-2-stations-and-cooks) sets out.

What is not carried over:

- approvals in the old `Requirement: REQ-…` format. From level 4, they are approved again per requirement, as in [spec to cards](../chiperus/spec-to-cards.md#approve-the-outcome).
- cooks' to-do lists, which are not records

Until level 4, the kitchen's signed outcome approval in today's one-spec form carries on as it is.

What is removed for a bound kitchen:

| Removed | Replaced by | jstack level |
|---|---|---|
| Finding the plans from the working directory or `--kitchen`, falling back to the code repository, and creating a nested `.plans/` repository | The binding, as in [kitchen identity](#kitchen-identity) | 1 |
| Resolving `[paths.shared]` against the code root | The [path rule](#where-paths-resolve) | 1 |
| Writing an in-repo board, and the display reading one | The Plans writer and the display's signed reads | 1, when the kitchen is cut over |
| The CLI's card writes, `station` verbs, `jstack launch`, `open-cook` and `station land` | The routes [every route that writes](api-contract.md#every-route-that-writes) names | 1 |
| `integrate` | Refused from level 1. `land` lands from level 3. | 1 |
| The chef-operated one-card publish route, `spec-card-checkout.json`'s single spec, check and planning ref, `spec-card-outcome.json`, and menus at the plans root | `publish_cards`, the binding's integration ref, and approvals in `approvals/` | 4 |
| Links from the plans to code by a path between checkouts | The repository-relative path at a named commit | 4 |

A link from a tracked code file into `.plans/` stops working once the kitchen is bound. So the card or menu ID goes in plain text instead. `jstack check` reports each such link with its file and line.

```requirements
story: As the chef, I want my old board moved across whole and then left alone, so that nothing is lost and no one keeps writing to the copy I no longer read.
items:
  - { id: R-PLANS-18, when: "jstack plans cutover finishes, including after an interruption and a rerun", then: "every file of the old source at the recorded source revision is in the namespace at its mapped path with the same bytes, or with only its relative links rewritten where cutover.json marks it, cutover.json lists each one, and the plans branch has exactly one commit for that copy operation, for both a nested and a tracked board", status: planned }
  - { id: R-PLANS-19, when: "a card verb, a display write, integrate or the Plans writer tries to write the old source while the binding is switching, or after it is retired", then: "it is refused naming the cutover or the bound plans, and the old source can still be read", status: planned }
  - { id: R-PLANS-20, when: "one old writer has passed its binding check and not yet committed when the fence is asked for, another writes the old source just before the fence, the host stops after the fence and again before the binding goes live, and for a tracked board .plans/ has been untracked at the tip before the copy runs again", then: "the fence waits for the first writer's commit and lets no old writer start after it. The switch finds the old source moved past the copy, and leaves the binding switching with old writers fenced. A new copy naming the tip is refused, and one naming the newest commit that still tracks .plans/ is accepted. The next run resumes the same switch, the binding goes live, and the namespace holds both racing writes", status: planned }
  - { id: R-PLANS-21, when: "a kitchen has been cut over and bound", then: "jstack card list from the code checkout and the kitchen display show the same cards, all from the namespace, and neither shows a card that is only in the retired source", status: planned }
  - { id: R-PLANS-22, when: "a kitchen's code repository tracked .plans/ before its cutover, a cook is launched after it, main later gains a commit that puts .plans/ back, the cook's slice merges main, and a file outside .plans/ holds the same bytes as a file that was once under it", then: "the test lists every tree in the cook's station repository and finds no .plans/ path in any of them. The repository holds only its base commit with its tree and blobs, the commits added to merge main and its own commits. The shared blob is present at its allowed path only, which exposes no plans record. A launch whose base tree holds .plans/, and a merge whose range holds a tree with it, are refused before the cook can see any object", status: planned }
  - { id: R-PLANS-26, when: "a card imported by the cutover names a check that is not in the check list and an owned path outside the grant, and the chef reads it, edits its words, and then open_cook names it", then: "the read and the edit work and leave the rest of the card as it was imported. open_cook is refused naming both reasons, with no slot, lease, card or station changed", status: planned }
  - { id: R-PLANS-23, when: "jstack plans cutover runs while the old source has unsaved changes, a station holds a lease, or the namespace holds anything but its own earlier cutover", then: "it is refused, nothing is copied, and the old source is still writable", status: planned }
```

## Build ==levels==

Trail rows arrive with jstack's level 1 and card edits with level 2. Both are plans writes in a bound kitchen. So the writer's core comes first, and level 4 adds the calls that write many kinds of record at once.

| jstack level | What of this page works | Requirements |
|---|---|---|
| 1. Records | Both layouts and the path rule, `jstack plans where`, kitchen identity on every route, the branch as the authority, typed calls with version checks and record checks, one commit per call, replay, foreign commits, trail rows, the chef's signed reads and writes, Chiperus's file tools refusing the plans, and the fenced, drained cutover pinned to one source revision. Only a fixture binding goes live. | R-PLANS-1 to R-PLANS-11, R-PLANS-14, R-PLANS-15, R-PLANS-18 to R-PLANS-21, R-PLANS-23 and R-PLANS-25 |
| 2. Stations and cooks | Card edits through the writer, a cook's card verbs over its card channel, admission rules checked when managed work starts, launch in a station that holds only its minimal object set and whose trees hold no `.plans/` path, and `publish_cards` and `admit_card` under today's one-spec approval | R-PLANS-12, R-PLANS-13, R-PLANS-22, R-PLANS-26, and Chiperus's [R-STC-2 and R-STC-4 to R-STC-8](../chiperus/spec-to-cards.md#write-the-cards) |
| 3. Gates, review and landing | Card moves and verification through the writer, and stored evidence for sealed hand-ins | R-PLANS-17 |
| 4. The Plans writer | Per-requirement approvals, split, merge and undo, Detective Chip's snapshot, report filing, proposals and fault rows, all through the core above | R-PLANS-16, R-PLANS-24, Chiperus's [R-STC-3](../chiperus/spec-to-cards.md#approve-the-outcome) and Detective Chip's [R-DC-3 to R-DC-5](../detective-chip/architecture.md#where-findings-go) |
| 5. Many kitchens | Chipwarden's signed reads, resolved through the kitchen index and each binding | [R-JSTK-8](later-levels.md#r-jstk-8) |

## What exists ==today==

| Part | Today | What this page changes |
|---|---|---|
| Binding | `.git/jstack/spec-card-checkout.json`, checked by [`spec-card-admission.ts`](../../jstack/executive-chef/spec-card-admission.ts). It names the namespace, code and plans roots and identities, a planning ref, one spec and one check, and for a managed kitchen its integration ref, paths, actions and check revision. It already refuses plans inside the code checkout. | Adds the plans branch and the same-key check. Drops the planning ref, spec and check at level 4. |
| Protected checkouts | `managed-destinations.json` in the owner account lists code and plans checkouts with their branch and Git identity. [The commit hook](../../jstack/git-hooks/go/managed.go) refuses direct commits in a protected plans checkout. | Adds retired sources, and the writer's own check for foreign commits. |
| Writing | [`project_publish.go`](../../jstack/cli/go/project_publish.go) takes a lock on the plans checkout and rechecks the binding. It commits a card and then its menu as two commits. Each commit has a compare-and-swap update and a journal in the owner account. Replay finds the card by a marker in its words. | Each call becomes one commit of typed mutations, checked by version. Replay works by the caller's operation ID. Every plans write goes through the writer. |
| Reading | [`project-read.ts`](../../jstack/cli/project-read.ts) reads `.plans/<namespace>/cards/` with the chef's key, and refuses two checkouts that bind one plans repository and namespace. | Reads everything in the namespace, for each reader in the table above. |
| Layout | The pilot writes `.plans/<namespace>/cards/` and `.plans/<namespace>/menus/`. Without a binding, [`cardRepo`](../../jstack/dashboard/core/cards/proof.ts) uses `.plans/` as its own repository if it is one, or the code repository, and [`config.ts`](../../jstack/dashboard/core/config.ts) resolves `[paths.shared]` against the code root. | Areas sit under the namespace, so cards are at `.plans/<namespace>/<area>/cards/`, and the commit hook's card paths follow. |
| Evidence | Sealed candidates sit in the owner account's private `grants/candidates/`, refused inside either checkout. | Plans records name stored evidence by ID, size and SHA-256. |
