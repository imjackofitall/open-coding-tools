---
title: Architecture
summary: Chipwarden is Chipolata run in its outer-loop supervisor mode, once per owner account. This page covers how it finds kitchens, proves who it is, wakes, directs each Chiperus and shares the machine's cooks.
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
  - ../play-pen/README.md
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## One per owner ==account==

Chipwarden is [Chipolata](../chipolata/README.md) run in its outer-loop supervisor mode. Like [Chiperus](../chiperus/architecture.md#one-program-three-modes), it shares Chipolata's pane, model connection, grant checks, refusals and session journal. It differs in what it looks after, which tools its model gets and what its grant allows.

| Mode | Looks after | Its grant |
|---|---|---|
| Executive chef | One kitchen | The kitchen's checkout grant and outcome approvals |
| Outer-loop supervisor | Every kitchen the chef has bound, on this owner account | Read every kitchen's records, and write only directions and cook limits to them |

There is one Chipwarden per owner account on the machine. It keeps its state in `~/Library/Application Support/jstack/chipwarden/`. Its state is its journal, its trail, its settings and the chef's kitchen order. While it runs, it holds an exclusive lock on that folder. A second start is refused. Until [Play Pen](../play-pen/README.md) can host a long-running session, the chef starts it in a Nodeterm pane, and that pane is its Chat. Play Pen's `submit` isn't used to start it. `submit` admits one run per operation and serialises only Chiperus runs. So it would not keep Chipwarden running, and would not stop a second one.

When Chipwarden is stopped, the cook limits it last wrote stay in force, and every kitchen keeps working within them.

## Which kitchens it ==looks after==

A kitchen is a project with a signed managed-project binding. The binding is the chef's record that ties a code checkout to its private plans, its namespace and its integration ref. A kitchen's ID is its binding's code identity and namespace. Its name is its namespace. jstack refuses a second binding with a name already in use, so names are unique. jstack's launcher approval only says where a checkout is. Play Pen's registration only says how to start a process. Neither makes a checkout a kitchen. A project registered only for planning has no cooks, so Chipwarden doesn't look after it.

When the chef signs a binding, jstack also writes an entry for it in the account's kitchen index, `~/Library/Application Support/jstack/kitchens/`. The entry points at the signed record in the checkout. jstack enforces unique names in that write, and the index is the one list of kitchens. Chipwarden watches the index, so it picks up a new kitchen as soon as it is bound. When the chef revokes a binding, jstack writes the revocation to the index. In the same write, it closes that kitchen's open directions as `withdrawn`. jstack refuses any Chipwarden read or write that it receives after the revocation is written. A read already answered, or a write already made, stands.

```requirements
story: As the chef, I want Chipwarden to look after exactly the kitchens I bound, so that it never reaches into a checkout I didn't hand over.
items:
  - { id: R-CW-2, when: "a kitchen's managed-project binding is revoked", then: "jstack closes its open directions as withdrawn in the same write, and refuses every Chipwarden read and write for that kitchen that arrives afterwards", status: planned }
```

## Who it ==is==

jstack must know that a read, direction or cook limit came from Chipwarden, and that an answer came from that kitchen's Chiperus. Each of them gets an actor grant, as the managed reviewing cook does today. An actor grant is a record the chef signs that names the role, the grant generation and the actor's public key. The chef signs Chipwarden's grant with the chef's key, the same key that signs every binding. jstack keeps that grant in its grants folder for the account, with its current generation. The grant covers every kitchen in the index signed with that key, so binding a new kitchen needs no new grant. Each Chiperus's grant also names its kitchen, and is kept with that kitchen's binding. Revoking or replacing a grant raises its generation, and jstack then refuses the old one.

The Chipolata process loads the actor's private key at launch and never shows it to the model. Every request Chipwarden or Chiperus makes to jstack, reads included, carries the actor's signature over the request and the current time. jstack checks the chef's signature on the grant, the actor's signature on the request, the role, the kitchen and the grant generation. It also checks that the time is within a minute. It refuses anything that fails one of these checks.

## Every tool call is ==checked==

Chipwarden's model never acts directly. Every tool call is checked against its grant before anything happens.

- **Reads.** It reads each kitchen's menus, cards, stations, leases, line check, trail and event log through one jstack route, by kitchen ID. jstack resolves the checkout and plans from the binding, as in [kitchen identity](../jstack/plans.md#kitchen-identity). When only part of a kitchen can be read, the result names the parts it couldn't read, and why.
- **Writes to kitchens.** It makes only two: a direction to a kitchen's Chiperus, and the cook limits.
- **Its own records.** It writes its own trail, journal and notification records, as Chiperus does.

It has no shell. File reads name a kitchen and stay inside that kitchen's checkout.

```requirements
story: As the chef, I want Chipwarden to steer kitchens without touching their work, so that each kitchen's plan and code stay with its executive chef.
items:
  - { id: R-CW-1, when: "Chipwarden's model asks to write anything to a kitchen other than a direction or cook limits, or a request reaches jstack without a valid actor signature", then: "it is refused and nothing is read or written, while Chipwarden's own trail and notification records still work", status: planned }
```

## What ==wakes== it

jstack appends every hand-in, gate result, verdict, landing, lease change, park result, refused replacement, card or menu change, kitchen switch and direction event to the kitchen's event log. Each event also carries the time it was written. Each log has an epoch ID that changes whenever the log is reset. An event is known by its epoch and sequence number. Beside each log, jstack keeps a notice file that holds only the epoch and the latest sequence number. jstack updates it after each append. It also keeps a copy of the notice file in that kitchen's folder of the kitchen index. Chipwarden watches that copy for changes. Chipwarden reads the events themselves through jstack's kitchen events route.

Chipwarden watches every kitchen's notice file. On start, and when it picks up a new kitchen, it reads that kitchen's log from its saved sequence number. It then starts watching and reads once more, so it misses nothing written in between. If a log's epoch changes, it reads the log again from the start. It skips any event it has already handled, which it knows by the event's operation and step. Its 30-minute timer also reads every kitchen's log, so it still finds an event whose notice was never written. It saves a kitchen's sequence number once the decision that the event led to has its result row. For a direction, `given` is that result.

| Event | What it does |
|---|---|
| A landing, lease change, park result, refused replacement, card or menu change | Checks that kitchen for drift, and shares the cooks again if what the kitchen can use changed |
| A hand-in, gate result or repair request | Shares the cooks again if what the kitchen can use changed |
| A kitchen is switched | Shares the cooks again, below |
| A direction is answered | Checks whether the sign is gone |
| The chef writes in its pane | Answers, or acts on it |
| 30 minutes since a kitchen was last checked | Checks that kitchen |

Each kitchen has its own 30-minute timer, so a busy kitchen never delays the check on another. A check that couldn't read some of the evidence, or that lacks the history a sign needs, is marked incomplete. It reports no sign that the missing evidence would decide. The kitchen shows as stale until a full check succeeds.

Chipwarden writes every decision to its trail twice, under one operation ID, once as planned and once with its result. On restart, Chipwarden looks each planned operation up in jstack by its ID, and either records its result or decides afresh. It restores its open directions from the logs. It never waits for an answer before reading on.

```requirements
story: As the chef, I want Chipwarden to notice a change in any kitchen without being asked, so that a kitchen going wrong gets attention while I'm away.
items:
  - { id: R-CW-3, when: "jstack appends an event that creates a drift sign in a kitchen that is on", then: "a running Chipwarden checks that kitchen and reports the sign with its evidence, without being asked, and after a restart it handles that event once", status: planned }
  - { id: R-CW-4, when: "a kitchen is switched off", then: "Chipwarden checks it for no drift and gives it no direction until it is switched on", status: planned }
```

## ==Directions==

A direction is how Chipwarden tells a kitchen's Chiperus to fix a drift sign. It says which sign, with its evidence, and what to do, in plain words. It is done when the sign is gone. Directions only fix drift. They never reorder a kitchen's cards. Chiperus owns its plan, and Chipwarden sets the order across kitchens through cook limits.

Each direction has a direction ID. Each event about it carries that ID and the operation ID of the write that made it.

1. Chipwarden gives it with `direct`. jstack writes a `given` event.
2. Chiperus answers `working` when it starts. This is not final.
3. Chiperus answers `done` or `refused`, with a reason, or Chipwarden withdraws it. Whichever comes first is final. It is the final event of the `direct` operation. jstack serialises writes to a direction. Of two writes that arrive together, the first wins and jstack refuses the second. A retry of the write that won returns its first result.

Chipwarden tells the chef once, with the sign, the direction and any answer, when:

- the direction has no answer by the kitchen's next check
- it has said `working` for longer than the kitchen's `landing_gap`, or 60 minutes if the kitchen has none
- it was refused
- it was answered `done` and the sign is still there at the next check

After that, Chipwarden gives no new direction for the same sign until the sign has been seen gone or the chef has answered. The chef's answer is a `chef` row in Chipwarden's trail, so after a restart Chipwarden knows the answer was given. A sign that comes back after being seen gone is a new one.

Chipwarden keeps at most one open direction per sign per kitchen, and never repeats one that is open.

```requirements
story: As the chef, I want each kitchen told once what to fix, and to hear about it only when the fix doesn't hold, so that I'm not pulled into what the kitchens can sort out.
items:
  - { id: R-CW-5, when: "Chipwarden gives a direction", then: "it appears once in that kitchen's event log, and jstack refuses a direction or answer signed by the wrong actor, for the wrong kitchen or role, or under an old grant generation", status: planned }
  - { id: R-CW-6, when: "a direction is unanswered at the next check, working for longer than the landing gap, refused, or done while its sign remains", then: "Chipwarden tells the chef once, and gives no new direction for that sign until it has been seen gone or the chef has answered", status: planned }
```

## Sharing ==cooks==

The machine limit is one number per owner account, in Chipwarden's settings. jstack keeps the account's cook slots in one file under `~/Library/Application Support/jstack/`. The cook slots are the account's live cooks and open reservations. jstack changes that file only under the cook slots lock.

**A live cook** is any cook with a launch record in a kitchen of this account whose process isn't confirmed stopped. It counts whatever its runtime, whether it is starting, working or quiet, whether it still holds its lease, and whether its kitchen is on, off or revoked. Every route that starts a cook writes its launch record: Play Pen's `cook`, `open-cook` and jstack's `launch`.

**What a kitchen can use** is its live cooks, plus one for each:

- slice of an admitted card with no live cook, whose `dependsOn` cards are all Done, and whose station isn't dirty or unresolved
- candidate that passed the gates and waits for a reviewing cook
- repair requested and not yet started
- investigation due or asked for and not yet running

**Who gets them.** The capacity to share is the machine limit, less the live cooks of kitchens that are off or revoked. For a kitchen whose last check was incomplete, Chipwarden keeps the last use it read in full, and never lowers that kitchen's limit on missing data. Chipwarden shares the capacity between the kitchens that are on, in the chef's order:

1. Each kitchen that can use a cook gets one, in order, while any remain.
2. The rest go to kitchens in order, each up to what it can use.

This is a fixed rule. The same order, machine limit and use always give the same limits. Chipwarden writes the limits for every kitchen that is on as one record. When a kitchen is switched off, jstack itself sets its limit to zero as part of the switch, whether Chipwarden is running or not. When a kitchen is switched back on, jstack sets its limit to the number in its `kitchen.config`, as part of the switch. That number holds until Chipwarden next shares the cooks, which the switch triggers. The machine limit still applies.

**Launching.** A launch first reserves a slot, then starts the cook. Under the cook slots lock, jstack reserves a slot only if the reservation keeps both the kitchen and the account within their limits. It counts every live cook and every open reservation. The slot becomes the live cook once its process is confirmed started. A launch that fails gives its slot back. jstack releases a reservation that is not confirmed started within two minutes. jstack retires a reservation whose launch didn't survive a reboot, and starts no cook for it. Play Pen retires an unconfirmed spawn the same way. A reservation can't be confirmed once its kitchen is off or revoked, or once the live count is over either limit. jstack releases it instead. Lowering a limit stops no cook. Running cooks finish their slices. jstack reserves no new slot until the live count is under both limits.

```requirements
story: As the chef, I want the machine's cooks to go where they matter most, so that my most important kitchen moves fastest without overloading the Mac.
items:
  - { id: R-CW-7, when: "two cook launches in any kitchens of this account ask for the last free slot at the same time", then: "jstack reserves it for exactly one, and the account's live cooks never go over the machine limit", status: planned }
  - { id: R-CW-10, when: "a reservation is not confirmed started within two minutes, or its kitchen is switched off or revoked first", then: "jstack releases it and no cook starts on it", status: planned }
  - { id: R-CW-8, when: "a kitchen is switched off", then: "its limit is zero at once, and its live cooks keep counting against the machine limit until each process is confirmed stopped", status: planned }
  - { id: R-CW-9, when: "Chipwarden shares the cooks", then: "the limits it writes match the fixed rule exactly for the order, machine limit and use it read, including the one-each first pass", status: planned }
```
