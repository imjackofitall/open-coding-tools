---
title: Architecture
summary: Chipwarden is Chipolata run in its outer-loop supervisor mode, once per owner account. How it finds kitchens, proves who it is, wakes, directs each Chiperus and shares the machine's cooks.
swipe: Architecture
type: contract
status: specified
availability: Specified, not built. The build levels on the overview say what is built first and what each level needs from Chiperus and jstack.
order: 31
related:
  - README.md
  - api-contract.md
  - display.md
  - ../chiperus/architecture.md
  - ../jstack/README.md
  - ../dog-pen/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## One per owner ==account==

Chipwarden is [Chipolata](../chipolata/README.md) started in its outer-loop supervisor mode. Like [Chiperus](../chiperus/architecture.md#one-program-three-modes), it shares Chipolata's pane, model connection, grant checks, refusals and session journal, and differs in what it looks after, which tools its model gets and what its grant allows.

| Mode | Looks after | Its grant |
|---|---|---|
| Executive chef | One kitchen | The kitchen's checkout grant and outcome approvals |
| Outer-loop supervisor | Every kitchen the chef has bound, on this owner account | Read every kitchen's records; write only directions and cook limits to them |

There is one Chipwarden per owner account on the machine. It keeps its state, its journal, trail, settings and the chef's kitchen order, in `~/Library/Application Support/jstack/chipwarden/`, and holds an exclusive lock on that folder while it runs; a second start is refused. Until [Dog Pen](../dog-pen/README.md) can host a long-running session, the chef starts it in a Nodeterm pane, and that pane is its Chat. Dog Pen's `submit` isn't used to start it: it admits one run per operation and serialises only Chiperus runs, so it neither keeps Chipwarden running nor stops a second one.

When Chipwarden is stopped, the cook limits it last wrote stay in force, and every kitchen keeps working within them.

## Which kitchens it ==looks after==

A kitchen is a project with a signed managed-project binding: the chef's record that ties a code checkout to its private plans, its project name and its integration branch. A kitchen's ID is its binding's checkout identity and project name; its name is the project name. jstack refuses a second binding with a name already in use, so names are unique. jstack's launcher approval only says where a checkout is, and Dog Pen's registration only says how to start a process; neither makes a checkout a kitchen. A project registered only for planning has no cooks, so Chipwarden doesn't look after it.

When the chef signs a binding, jstack also writes an entry for it in the account's kitchen index, `~/Library/Application Support/jstack/kitchens/`, pointing at the signed record in the checkout. That write is where jstack enforces unique names, and the index is the one list of kitchens. Chipwarden watches the index, so a new kitchen is picked up as soon as it is bound. When the chef revokes a binding, jstack writes the revocation to the index and, in the same write, closes that kitchen's open directions as `withdrawn`. Any Chipwarden read or write that jstack receives after the revocation is written is refused; one already answered or written stands.

```requirements
story: As the chef, I want Chipwarden to look after exactly the kitchens I bound, so that it never reaches into a checkout I didn't hand over.
items:
  - { id: R-CW-2, when: "a kitchen's managed-project binding is revoked", then: "jstack closes its open directions as withdrawn in the same write, and refuses every Chipwarden read and write for that kitchen that arrives afterwards", status: planned }
```

## Who it ==is==

jstack must know that a read, direction or cook limit came from Chipwarden, and that an answer came from that kitchen's Chiperus. Each gets an actor grant, as the managed reviewer does today: a record the chef signs that names the role, the grant generation and the actor's public key. Chipwarden's grant is signed with the chef's key, the same key that signs every binding, and is kept in jstack's grants folder for the account, with its current generation. It covers every kitchen in the index signed with that key, so binding a new kitchen needs no new grant. Each Chiperus's grant also names its kitchen, and is kept with that kitchen's binding. Revoking or replacing a grant raises its generation, and jstack then refuses the old one.

The actor's private key is loaded by the Chipolata process at launch and is never shown to the model. Every request Chipwarden or Chiperus makes to jstack, reads included, carries the actor's signature over the request and the current time. jstack checks the chef's signature on the grant, the actor's signature on the request, the role, the kitchen, the grant generation and that the time is within a minute, and refuses anything that fails one of them.

## Every tool call is ==checked==

Chipwarden's model never acts directly. Every tool call is checked against its grant before anything happens.

- **Reads.** It reads each kitchen's menus, cards, stations, leases, line check, trail and event log through one jstack route, by kitchen ID. jstack resolves the checkout and plans from the binding, as in [kitchen identity](../jstack/plans.md#kitchen-identity). When only part of a kitchen can be read, the result names the parts and why.
- **Writes to kitchens.** Only two: a direction to a kitchen's Chiperus, and the cook limits.
- **Its own records.** It writes its own trail, journal and notification records, as Chiperus does.

It has no shell. File reads name a kitchen and stay inside that kitchen's checkout.

```requirements
story: As the chef, I want Chipwarden to steer kitchens without touching their work, so that each kitchen's plan and code stay with its executive chef.
items:
  - { id: R-CW-1, when: "Chipwarden's model asks to write anything to a kitchen other than a direction or cook limits, or a request reaches jstack without a valid actor signature", then: "it is refused and nothing is read or written, while Chipwarden's own trail and notification records still work", status: planned }
```

## What ==wakes== it

jstack appends every hand-in, gate result, verdict, landing, lease change, park result, refused replacement, card or menu change, kitchen switch and direction event to the kitchen's event log. Each event also carries the time it was written. Each log has an epoch ID that changes whenever the log is reset, so an event is identified by its epoch and sequence number. Beside each log jstack keeps a notice file holding only the epoch and latest sequence number, updated after each append, which the owner account can watch for changes. The events themselves are read through the authorised route.

Chipwarden watches every kitchen's notice file. On start, and when it picks up a new kitchen, it reads that kitchen's log from its saved sequence number, then starts watching, then reads once more, so nothing written in between is missed. If a log's epoch changes, it reads the log again from the start and skips any event it has already handled, by its operation and step. Its 30-minute timer reads every kitchen's log as well, so an event whose notice was never written is still found. It saves a kitchen's sequence number once the decision that event led to has its result row. For a direction, `given` is that result.

| Event | What it does |
|---|---|
| A landing, lease change, park result, refused replacement, card or menu change | Checks that kitchen for drift, and shares the cooks again if what the kitchen can use changed |
| A hand-in, gate result or repair request | Shares the cooks again if what the kitchen can use changed |
| A kitchen is switched | Shares the cooks again, below |
| A direction is answered | Checks whether the sign is gone |
| The chef writes in its pane | Answers, or acts on it |
| 30 minutes since a kitchen was last checked | Checks that kitchen |

Each kitchen has its own 30-minute timer, so a busy kitchen never delays the check on a quiet one. A check that couldn't read some of the evidence, or that lacks the history a sign needs, is marked incomplete. It reports no sign that the missing evidence would decide, and the kitchen shows as stale until a full check succeeds.

Every decision is written to its trail twice, under one operation ID: once as planned and once with its result. On restart Chipwarden looks each planned operation up in jstack by its ID, records its result or decides afresh, and restores its open directions from the logs. It never waits for an answer before reading on.

```requirements
story: As the chef, I want Chipwarden to notice a change in any kitchen without being asked, so that a kitchen going wrong gets attention while I'm away.
items:
  - { id: R-CW-3, when: "jstack appends an event that creates a drift sign in a kitchen that is on", then: "a running Chipwarden checks that kitchen and reports the sign with its evidence, without being asked, and after a restart it handles that event once", status: planned }
  - { id: R-CW-4, when: "a kitchen is switched off", then: "Chipwarden checks it for no drift and gives it no direction until it is switched on", status: planned }
```

## ==Directions==

A direction is how Chipwarden tells a kitchen's Chiperus to fix a drift sign. It says which sign, with its evidence, and what to do in plain words. It is done when the sign is gone. Directions only fix drift. They never reorder a kitchen's cards; Chiperus owns its plan, and the order across kitchens is set through cook limits.

Each direction has a direction ID. Each event about it carries that ID and the operation ID of the write that made it.

1. Chipwarden gives it with `direct`. jstack writes a `given` event.
2. Chiperus answers `working` when it starts. This is not final.
3. Chiperus answers `done` or `refused`, with a reason, or Chipwarden withdraws it. The first of these is final, and it is the final event of the `direct` operation. jstack serialises writes to a direction, so of two arriving together, the first wins and the second is refused. A retry of the write that won returns its first result.

Chipwarden tells the chef once, with the sign, the direction and any answer, when:

- the direction has no answer by the kitchen's next check
- it has said `working` for longer than the kitchen's `landing_gap`, or 60 minutes if the kitchen has none
- it was refused
- it was answered `done` and the sign is still there at the next check

After that, Chipwarden gives no new direction for the same sign until the sign has been seen gone, or the chef has answered the escalation. The chef's answer is a `chef` row in Chipwarden's trail, so a restart knows it was given. A sign that comes back after being seen gone is a new one.

Chipwarden keeps at most one open direction per sign per kitchen, and never repeats one that is open.

```requirements
story: As the chef, I want each kitchen told once what to fix, and to hear about it only when the fix doesn't hold, so that I'm not pulled into what the kitchens can sort out.
items:
  - { id: R-CW-5, when: "Chipwarden gives a direction", then: "it appears once in that kitchen's event log, and jstack refuses a direction or answer signed by the wrong actor, for the wrong kitchen or role, or under an old grant generation", status: planned }
  - { id: R-CW-6, when: "a direction is unanswered at the next check, working for longer than the landing gap, refused, or done while its sign remains", then: "Chipwarden tells the chef once, and gives no new direction for that sign until it has been seen gone or the chef has answered", status: planned }
```

## Sharing ==cooks==

The machine limit is one number per owner account, in Chipwarden's settings. jstack keeps the account's cook count in one file under `~/Library/Application Support/jstack/`, changed only under its lock.

**A live cook** is any cook with a launch record in a kitchen of this account whose process isn't confirmed stopped, whatever its runtime, whether it is starting, working or quiet, whether it still holds its lease, and whether its kitchen is on, off or revoked. Every route that starts a cook writes its launch record: Dog Pen's `cook`, `open-cook` and jstack's `launch`.

**What a kitchen can use** is its live cooks, plus one for each:

- slice of an admitted card with no live cook, whose `dependsOn` cards are all Done, and whose station isn't dirty or unresolved
- candidate that passed the gates and waits for a reviewing cook
- repair requested and not yet started

**Who gets them.** The capacity to share is the machine limit, less the live cooks of kitchens that are off or revoked. For a kitchen whose last check was incomplete, Chipwarden keeps the last use it read in full, and never lowers its limit on missing data. Chipwarden shares it between the kitchens that are on, in the chef's order:

1. Each kitchen that can use a cook gets one, in order, while any remain.
2. The rest go to kitchens in order, each up to what it can use.

This is a fixed rule: the same order, limit and use always give the same limits. Chipwarden writes the limits for every kitchen that is on as one record. jstack gives an off kitchen a limit of zero itself, as part of the switch, whether Chipwarden is running or not. A kitchen switched back on gets the number in its `kitchen.config` from jstack, as part of the switch, until Chipwarden's next sharing, which the switch triggers. The machine limit still applies.

**Launching.** A launch first reserves a slot, then starts the cook. jstack reserves under its lock only if the reservation keeps both the kitchen and the account within their limits, counting every live cook and every open reservation. The slot becomes the live cook once its process is confirmed started. A launch that fails gives its slot back. A reservation not confirmed started within two minutes is released, and one whose launch didn't survive a reboot is retired without a cook, as Dog Pen retires an unconfirmed spawn. A reservation can't be confirmed once its kitchen is off or revoked, or once the live count is over either limit; jstack releases it instead. Lowering a limit stops no cook: running cooks finish their slices, and no new slot is reserved until the live count is under both limits.

```requirements
story: As the chef, I want the machine's cooks to go where they matter most, so that my most important kitchen moves fastest without overloading the Mac.
items:
  - { id: R-CW-7, when: "two cook launches in any kitchens of this account ask for the last free slot at the same time", then: "jstack reserves it for exactly one, and the account's live cooks never go over the machine limit", status: planned }
  - { id: R-CW-10, when: "a reservation is not confirmed started within two minutes, or its kitchen is switched off or revoked first", then: "jstack releases it and no cook starts on it", status: planned }
  - { id: R-CW-8, when: "a kitchen is switched off", then: "its limit is zero at once, and its live cooks keep counting against the machine limit until each process is confirmed stopped", status: planned }
  - { id: R-CW-9, when: "Chipwarden shares the cooks", then: "the limits it writes match the fixed rule exactly for the order, machine limit and use it read, including the one-each first pass", status: planned }
```
