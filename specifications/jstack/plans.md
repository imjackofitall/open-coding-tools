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

The plans are a kitchen's private records: cards, menus, approvals, proposals, the trail, the fault log and investigation reports. They are kept apart from the project's code. This page says where they live, how every route finds them, how they are written and read, and how a kitchen moves from today's board to them. The [architecture](architecture.md) says how the rest of jstack keeps its promises, and the [API contract](api-contract.md) lists its routes.

## Where the ==plans== live

A kitchen keeps its plans in one of two layouts. The kitchen does not choose in `kitchen.config`. Its managed-project binding decides: a kitchen with a binding uses the standalone layout, and a kitchen without one uses the in-repo layout.

| Layout | Plans folder | Plans Git root | Who uses it |
|---|---|---|---|
| In-repo | `.plans/` in the code checkout | The code repository, when `.plans/` is tracked; or `.plans/` itself, when it is its own Git repository that the code repository ignores | A kitchen with no binding. Today's board, card verbs and display work here unchanged. |
| Standalone | `.plans/<namespace>/` in a private plans checkout | The private plans checkout | A kitchen with a binding, for planning only or managed |

A standalone plans checkout is its own Git repository, outside every code checkout. Projects with the same authorised readers may share one. Each project has its own namespace inside it, `.plans/<namespace>/`, named in its binding. A namespace separates projects; it is not a permission. Anyone who can read the plans checkout can read every namespace in it, so the chef shares one only between projects whose readers are the same.

A namespace holds exactly what an in-repo `.plans/` folder holds, and these too:

| Path in the namespace | Holds |
|---|---|
| `<area>/README.md`, `<area>/cards/<ID>.md` | An area and its cards |
| `menus/` | Menus |
| `approvals/<requirement>.json` | One outcome approval per requirement, signed with the chef's key |
| `proposals/<proposal>.md` | Detective Chip's proposed requirements and their state |
| `reports/<investigation>.json` | Accepted investigation reports |
| `cutover.json` | The record of the cutover that filled the namespace, if one did |
| The `trail` and `faults` paths in `[paths.shared]` | The decision trail and the fault log |

An area may not be named `menus`, `approvals`, `proposals` or `reports`.

Only a kitchen with a binding gets managed cooks. In the in-repo layout a tracked `.plans/` is in every station, so a cook could read it. That is one reason the binding needs the standalone layout.

## Where paths ==resolve==

Every plans path is written the same way in both layouts, starting `.plans/`, as in `[paths.shared] trail = ".plans/trail"`. jstack resolves it with one rule:

| Layout | `.plans/P` resolves to |
|---|---|
| In-repo | `P` in the code checkout's `.plans/` folder |
| Standalone | `P` in `.plans/<namespace>/` of the plans checkout |

So `.plans/faults.tsv` is `.plans/faults.tsv` in the main code checkout without a binding, and `.plans/<namespace>/faults.tsv` in the plans checkout with one. `kitchen.config` stays the same when a kitchen is bound, and every relative link inside the plans keeps working.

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
| Integration ref | The full `refs/heads/` branch work lands on. Specs are read on it. |
| Plans root and plans identity | The canonical root of the standalone plans checkout, and the identity of its Git folder |
| Plans branch | The full `refs/heads/` branch the Plans writer commits to |
| Managed scope | For a managed kitchen: its paths, actions and accepted check revision, as in [authority](../chiperus/authority.md) |

A kitchen's ID is its code identity and namespace, as [Chipwarden](../chipwarden/architecture.md#which-kitchens-it-looks-after) uses it.

Every route resolves a kitchen the same way, before it reads or writes anything:

1. Find the installation record. A caller names a kitchen by its ID, or by a path inside its main checkout, which jstack maps to an installation record by Git identity. From then on the path plays no part.
2. Check the installation record's signature, and that it names a canonical main checkout, not a linked worktree.
3. Read the binding. Check the chef's signature, and that it names that code root, code identity and namespace.
4. Check the plans root: it is outside the code checkout, has its own `.git` folder, still has the signed plans identity, has the plans branch checked out, and has the same chef key in its `.git/jstack/owner.pub` as the code checkout.
5. Check the protected destinations list in the owner account names the code root with its integration ref and the plans root with its plans branch.
6. Check no other binding in the owner account names the same plans repository and namespace.

Any failure refuses the route with the reason, and nothing is read or written. A route that writes repeats steps 3 to 6 under the plans lock, just before it commits.

No route finds the plans any other way. It never uses the working directory, `--kitchen`, `DASH_ROOT`, the display's selected board, an environment variable, a station's worktree or a symbolic link to decide which plans to read or write. A cook's own card verbs find the kitchen through its allocation, below.

Two bindings may name the same plans repository under different namespaces, as long as the same chef key signed both. jstack refuses a binding to a plans repository already bound under another key.

```requirements
story: As the chef, I want every reader and writer to reach the plans I bound and nothing else, so that a stray folder or a moved checkout can never become my kitchen's records.
items:
  - { id: R-PLANS-3, when: "a binding's plans root is inside the code checkout, is not a standalone Git checkout, has a different Git identity from the signed one, does not have the signed plans branch checked out, or has a different chef key from the code checkout", then: "every route for that kitchen refuses with the reason before reading or writing the plans", status: planned }
  - { id: R-PLANS-4, when: "a second binding names a plans repository already bound, with the same namespace, or with another namespace under a different chef key", then: "the second binding is refused; with another namespace under the same key, each kitchen reads and writes only its own namespace", status: planned }
  - { id: R-PLANS-5, when: "a chef or Chiperus route for a bound kitchen runs from a subfolder or linked worktree of the code checkout, or with --kitchen or DASH_ROOT naming a folder that has its own .plans/", then: "it reads and writes only the bound namespace, or refuses a --kitchen that names a different kitchen, and never touches that folder's .plans/", status: planned }
```

## The Plans ==writer==

The Plans writer is the one route that changes a bound kitchen's plans. The CLI, the kitchen display, Chiperus's tools, a cook's card verbs and jstack's own filings all go through it. It runs in the host. It never moves a code ref or changes a code checkout, and it never pushes, fetches or changes a remote.

### One ==commit== per call

Each call is one commit on the plans branch, holding every record that call writes and nothing else. A `publish_cards` call with its menu, a filed report with its Ideas, proposals and fault rows, a cutover, and a single trail row are each one commit.

The writer builds the commit from the branch tip without touching the plans checkout's index. It then moves the branch from that tip to the new commit in one compare-and-swap update, and updates the checked-out files to match. The commit message carries the call's subject, its `Plans-Operation` and `Plans-Namespace` trailers, the actor, and the card proof lines today's commit gate checks.

### The plans ==lock==

There is one plans lock per plans repository, so kitchens that share a repository share its lock. Only the host takes it, in the order the [architecture](architecture.md#locks) sets: after the cook slots, station and landing locks, and before the event log lock. A call holds it from reading the branch tip until the branch has moved, then appends its events under the event log lock.

### ==Replay== and recovery

Each call carries the caller's operation ID. Before preparing anything, the writer writes the operation record in the kitchen's records: the ID, the route, the actor and the input digest, as in [every write](api-contract.md#every-write). Just before moving the branch, it adds the base and the prepared commit.

| Found on a repeat of the ID | What the writer does |
|---|---|
| A reply | Returns that reply and writes nothing |
| A prepared commit already on the plans branch | Writes the reply and appends any missing events, then returns |
| A prepared commit not on the branch, and the tip still at its base | The call changed nothing. It prepares the call again and writes it. |
| A prepared commit not on the branch, and the tip moved | It prepares the call again on the new tip, under the conflict rules below |
| A different input digest | Refuses it as a conflict |

On start, the host does the same for every operation with a prepared commit and no reply, so a crash leaves each call wholly written or not at all.

### ==Conflicts==

Every caller, the chef included, names for each existing record it changes the version it read. Trail and fault rows are only ever added, each under its own key, so they never conflict; a row whose key already exists is a replay or a conflict like any other.

For a changed record, the writer compares each field of the version the caller read, the version at the tip and the caller's version:

| Tip against read | Caller against read | Result |
|---|---|---|
| Same | Changed | The caller's value |
| Changed | Same | The tip's value, kept |
| Changed | Changed to the same value | That value |
| Changed | Changed to a different value | Conflict |

One conflict refuses the whole call, naming each record and field, and nothing is written. So the chef's edits survive Chiperus writing a card again, and Chiperus's edits survive the chef's. A card's ID, its claims and its evidence are never changed or removed by anyone. Its words, slices, checks and owned paths do not change while one of its slices has a live allocation.

The plans checkout is a normal checkout the chef can browse and edit. The writer refuses a call that would write a path with unsaved changes, naming the path. Unsaved changes anywhere else are left as they are.

### Who writes ==what==

| Record | Written by |
|---|---|
| Card and menu | Chiperus, with `publish_cards`, `card_edit` and `admit`. The chef, signed, from the CLI and display. jstack, for card moves, verification results and Detective Chip's Ideas. A cook, for `claim`, `suggest` and `log` on its own allocation's card only. |
| Outcome approval | The chef, signed |
| Proposal | jstack, from an accepted report. Its state changes only by the chef's signed `/adopt` or `/dismiss`. |
| Report record | jstack, when it accepts a report |
| Trail row | Chiperus, in its own kitchen's trail |
| Fault row | jstack only |
| Cutover record | `jstack plans cutover` |

Chipwarden and Detective Chip write nothing to the plans. A cook's card verbs reach the host over its allocation's channels, one line of JSON each way, as an investigator's report does. The host checks the allocation is live and the card is that allocation's card. A cook never has a path to the plans.

### What it ==refuses==

The writer refuses, and writes nothing, when:

- the kitchen does not resolve, as in [kitchen identity](#kitchen-identity), or its binding is revoked
- the kitchen's in-repo source has not been retired by a cutover, below
- a path is outside the caller's namespace, under `.git`, ignored by the plans repository, a symbolic link, a submodule or not a regular file
- the actor may not write that record, as in the table above, or a cook names a card other than its allocation's
- the [checkout grant and outcome approvals](../chiperus/authority.md) do not allow the write
- the call conflicts, or would write a path with unsaved changes
- the call names a code path or code ref
- an operation ID is repeated with different input
- the call carries inline evidence larger than the limit in [evidence](#evidence)

A direct `git commit` in a protected plans checkout is refused by jstack's commit hook, which names the writer.

```requirements
story: As the chef, I want each change to my plans written once and whole, without losing anyone's edits, so that a crash, a retry or two writers at once can never leave a half-written or doubled record.
items:
  - { id: R-PLANS-6, when: "a Plans writer call writes several records", then: "the plans branch gains exactly one commit holding exactly those records and naming the call's operation ID, and the code refs, index and checkout are unchanged", status: planned }
  - { id: R-PLANS-7, when: "the writer stops at any point in a call, and the call is then repeated with the same operation ID and input", then: "the plans branch holds that call's records in exactly one commit, and the reply is the same as the first", status: planned }
  - { id: R-PLANS-8, when: "two calls for kitchens that share a plans repository arrive at the same time", then: "each is written as its own commit, one after the other, and neither loses a record of the other", status: planned }
  - { id: R-PLANS-9, when: "a caller changes a field of a record that someone else changed to a different value since the caller read it", then: "the whole call is refused naming the record and field, and nothing is written; a field the caller left as it read it keeps the newer value", status: planned }
  - { id: R-PLANS-10, when: "the plans checkout has unsaved changes at a path a call would write", then: "the call is refused naming the path; unsaved changes at any other path are left byte for byte", status: planned }
  - { id: R-PLANS-11, when: "a git commit is made directly in a protected plans checkout", then: "the commit is refused, naming the Plans writer", status: planned }
  - { id: R-PLANS-12, when: "an actor writes a record the writer table does not list for it, a cook names a card other than its allocation's, or a call changes the words, slices, checks or owned paths of a card with a live allocation", then: "the writer refuses it and writes nothing", status: planned }
```

## Who can ==read== what

| Reader | What | How |
|---|---|---|
| The chef | Every namespace the chef's key bound | The plans checkout directly, and the CLI and display with the chef's key |
| A cook, including a reviewing cook | Nothing in the plans | jstack copies in what it needs at launch: the brief, the check, and for a reviewing cook the approved outcome text. No plans path, mount, gitlink, credential or environment variable reaches its station or sandbox. |
| [Chiperus](../chiperus/README.md) | Its own kitchen's namespace | Its tools, each one a route. Its file tools and confined shell refuse any path in the plans root. |
| [Chipwarden](../chipwarden/README.md) | Menus, cards and trail of every kitchen in the kitchen index | Signed `kitchen_records` reads, resolved by each kitchen's binding |
| [Detective Chip](../detective-chip/README.md) | Her investigation's snapshot only | `kitchen_records`, from the snapshot jstack took at one plans commit when the investigation started |
| The [kitchen display](../dashboard/README.md) | As the chef, one namespace | Each request carries the chef's proof. It writes only through the writer, as the chef. |
| [Dog Pen](../dog-pen/README.md) | Nothing in the plans | |

A read without the chef's proof, or a signed actor request the actor's grant does not cover, returns nothing.

```requirements
story: As the chef, I want only the readers I chose to see my plans, so that a cook can never read the plan it is working to and nothing leaks through a side door.
items:
  - { id: R-PLANS-13, when: "a managed cook is running", then: "a read or listing of any path in the plans root from inside its sandbox fails, and its station, environment, brief and Git config name no plans path, gitlink or credential", status: planned }
  - { id: R-PLANS-14, when: "Chiperus's file tools or confined shell name a path in the plans root", then: "the call is refused and nothing is read", status: planned }
  - { id: R-PLANS-15, when: "the kitchen display or the CLI reads a bound kitchen's plans without the chef's key, or with it", then: "without it the read is refused and returns nothing; with it the read returns that kitchen's namespace and nothing from any other", status: planned }
  - { id: R-PLANS-16, when: "the plans change after an investigation starts", then: "Detective Chip's kitchen_records returns the records as they stood in her snapshot", status: planned }
```

## ==Evidence==

What stays in Git, in the plans: cards, menus, approvals, proposals, report records, trail rows, fault rows and the cutover record, with any evidence up to 64 KiB of text written inline. Executable checks, fixtures and the check lists stay with the code, so they are pinned by the code's commit.

What stays out of Git: sealed hand-ins and their diffs, check receipts, verdicts, test reports, logs, screenshots, staged build bundles, and any other evidence larger than 64 KiB or not text. These live in the private review store in the owner account, outside both checkouts. The plans record names each by its ID, size and SHA-256.

The store has the same readers as the plans. Its folders are private to the chef's login, and only the host reads them. The chef reads it through the CLI and display, Chiperus through `get_record` and `get_review`, Detective Chip through her snapshot, and Chipwarden through its signed reads. A reviewing cook gets only the pinned diff of the candidate it reviews, copied in by jstack. A read whose bytes do not match the recorded SHA-256 reports the mismatch and returns nothing. The store keeps an item while any plans record names it.

```requirements
story: As the chef, I want bulky evidence kept out of my plans but as private as they are, so that the plans stay small and the evidence stays trustworthy.
items:
  - { id: R-PLANS-17, when: "a writer call carries inline evidence larger than 64 KiB or not text, or a stored item is read by a cook, without the chef's proof, or with bytes that do not match its recorded SHA-256", then: "the call or read is refused naming the reason, and nothing is written or returned", status: planned }
```

## ==Cutover== from today's board

A kitchen with an in-repo board moves to the standalone layout once, when it is first bound. `jstack plans cutover`, signed with the chef's key, names the plans checkout, its plans branch and the namespace.

```mermaid
flowchart LR
  accTitle: Cutover from an in-repo board
  accDescr: jstack checks the old board is committed, retires it, copies it into the namespace in one plans commit, and the chef signs the binding. From then on the CLI and display both read the namespace.
  Check["Old board committed"] --> Retire["Retire the old source"] --> Copy["Copy into the namespace"] --> Bind["Chef signs the binding"] --> Switch["CLI and display read the namespace"]
```

1. **Check.** jstack refuses while the old source has unsaved changes, or while the namespace already holds anything but its own earlier cutover. The old source stays writable.
2. **Retire.** jstack records the old source in the protected destinations list as retired, with its Git identity and its tip. From then on every jstack route refuses to write it, naming the bound plans. It stays readable, and its history keeps every card proof as it was.
3. **Copy.** In one Plans writer call, jstack copies every file tracked under the old `.plans/` at that tip into the namespace by the [path rule](#where-paths-resolve), byte for byte, and writes `cutover.json`: the old source's Git identity and commit, and for each file its old path, blob and new path. Ignored and untracked files are not copied. A rerun finds the call by its operation ID and writes nothing new.
4. **Bind.** The chef signs the binding. jstack refuses it while the code checkout has an in-repo source that no cutover retired, while the namespace's `cutover.json` names a different tip, or while the integration ref's tree still holds `.plans/`. The chef removes a tracked `.plans/` with an ordinary commit to the code repository; the cutover never moves a code ref.
5. **Switch.** The CLI and display both decide by the binding, so they switch at the same moment. Neither ever reads the retired source for that kitchen again.

What is reconciled: every card with its ID, words, slices, checks, claims and log; every menu; the trail; the fault log. A namespace in the one-card pilot's shape, with `cards/` and `README.md` directly inside it, moves them into an area named after the namespace. Signing keys are not copied. The plans checkout gets the chef's public key, and the writer its own card key.

What is not carried over: approvals in the old `Requirement: REQ-…` format, which are approved again per requirement as in [spec to cards](../chiperus/spec-to-cards.md#approve-the-outcome), and cooks' to-do lists, which are not records.

What is removed for a bound kitchen:

| Removed | Replaced by | jstack level |
|---|---|---|
| Finding the plans from the working directory or `--kitchen`, falling back to the code repository, and creating a nested `.plans/` repository | The binding, as in [kitchen identity](#kitchen-identity) | 1 |
| Resolving `[paths.shared]` against the code root | The [path rule](#where-paths-resolve) | 1 |
| Writing an in-repo board, and the display reading one | The Plans writer and the display's signed reads | 1, when the kitchen is cut over |
| `station land`, `integrate` and shipped card writes | The managed routes, as [R-JSTK-15](api-contract.md#r-jstk-15) sets out | 3 |
| Links from tracked code files into `.plans/` | The card or menu ID in plain text. `jstack check` reports each link it finds, with its file and line. | 3 |
| Links from the plans to code by a path between checkouts | The repository-relative path at a named commit | 4 |
| The owner-operated one-card publish route, `spec-card-checkout.json`'s single spec, check and planning ref, `spec-card-outcome.json`, and menus at the plans root | `publish_cards`, the binding's integration ref, and approvals in `approvals/` | 4 |

```requirements
story: As the chef, I want my old board moved across whole and then left alone, so that nothing is lost and no one keeps writing to the copy I no longer read.
items:
  - { id: R-PLANS-18, when: "jstack plans cutover finishes, including after an interruption and a rerun", then: "every file tracked under the old .plans/ at the recorded tip is in the namespace at its mapped path with the same bytes, cutover.json lists each one, and the plans branch has exactly one cutover commit", status: planned }
  - { id: R-PLANS-19, when: "a card verb, a display write, integrate or the Plans writer tries to write a retired source", then: "it is refused naming the bound plans, and the retired source can still be read", status: planned }
  - { id: R-PLANS-20, when: "the chef signs a binding for a code checkout with an in-repo source not retired by a matching cutover, or whose integration ref still tracks .plans/", then: "the binding is refused with the next step, and no route treats the kitchen as bound", status: planned }
  - { id: R-PLANS-21, when: "a kitchen has been cut over and bound", then: "jstack card list from the code checkout and the kitchen display show the same cards, all from the namespace, and neither shows a card that is only in the retired source", status: planned }
  - { id: R-PLANS-22, when: "a tracked file in a bound kitchen's code repository links to a path under .plans/", then: "jstack check reports it with the file and line, and exits 1", status: planned }
  - { id: R-PLANS-23, when: "jstack plans cutover runs while the old source has unsaved changes, or while the namespace holds anything but its own earlier cutover", then: "it is refused, nothing is copied, and the old source is still writable", status: planned }
```

## Build ==levels==

Trail rows arrive with jstack's level 1 and card edits with level 2, and both are plans writes in a bound kitchen. So the writer's core comes first, and level 4 adds the calls that write many kinds of record at once.

| jstack level | What of this page works | Requirements |
|---|---|---|
| 1. Records | Both layouts and the path rule, `jstack plans where`, kitchen identity on every route, the writer's lock, one commit per call, replay, conflicts and refusals, trail rows through it, the chef's signed reads, and the cutover | R-PLANS-1 to R-PLANS-11, R-PLANS-15, R-PLANS-18 to R-PLANS-21, R-PLANS-23 |
| 2. Stations and cooks | Card edits and the chef's refinements through the writer, a cook's card verbs over its allocation, launch with no plans in reach, and Chiperus's tools refusing plans paths | R-PLANS-12 to R-PLANS-14 |
| 3. Gates, review and landing | Card moves and verification through the writer, shipped writes refused, links into `.plans/` reported, Detective Chip's snapshot, and stored evidence for sealed hand-ins | R-PLANS-16, R-PLANS-17, R-PLANS-22 |
| 4. The Plans writer | `publish_cards` in one commit, approvals, card snapshots and admission, report filing, proposals and fault rows, all through the core above | Chiperus's [R-STC-2 to R-STC-7](../chiperus/spec-to-cards.md#write-the-cards) and Detective Chip's [R-DC-3 to R-DC-5](../detective-chip/architecture.md#where-findings-go) |
| 5. Many kitchens | Chipwarden's signed reads, resolved through the kitchen index and each binding | [R-JSTK-8](api-contract.md#r-jstk-8) |

## What exists ==today==

| Part | Today | What this page changes |
|---|---|---|
| Binding | `.git/jstack/spec-card-checkout.json`, checked by [`spec-card-admission.ts`](../../jstack/executive-chef/spec-card-admission.ts). It names the namespace, code and plans roots and identities, a planning ref, one spec and one check, and for a managed kitchen its integration ref, paths, actions and check revision. It already refuses plans inside the code checkout. | Adds the plans branch and the same-key check. Drops the planning ref, spec and check at level 4. |
| Protected checkouts | `managed-destinations.json` in the owner account lists code and plans checkouts with their branch and Git identity. [The commit hook](../../jstack/git-hooks/go/managed.go) refuses direct commits in a protected plans checkout. | Adds retired sources. |
| Writing | [`project_publish.go`](../../jstack/cli/go/project_publish.go) takes a lock on the plans checkout, rechecks the binding, and commits a card and then its menu as two commits, each with a compare-and-swap update and a journal in the owner account. Replay finds the card by a marker in its words. | One commit per call, replay by the caller's operation ID, and every plans write goes through it. |
| Reading | [`project-read.ts`](../../jstack/cli/project-read.ts) reads `.plans/<namespace>/cards/` with the chef's key, and refuses two checkouts that bind one plans repository and namespace. | Reads everything in the namespace, for each reader in the table above. |
| Layout | The pilot writes `.plans/<namespace>/cards/` and `.plans/<namespace>/menus/`. Without a binding, [`cardRepo`](../../jstack/dashboard/core/cards/proof.ts) uses `.plans/` as its own repository if it is one, or the code repository, and [`config.ts`](../../jstack/dashboard/core/config.ts) resolves `[paths.shared]` against the code root. | Areas sit under the namespace, so cards are at `.plans/<namespace>/<area>/cards/`, and the commit hook's card paths follow. |
| Evidence | Sealed candidates sit in the owner account's private `grants/candidates/`, refused inside either checkout. | Plans records name stored evidence by ID, size and SHA-256. |
