---
title: Chipwarden
summary: Chipolata run in its outer-loop supervisor mode. It keeps every kitchen on plan by directing each kitchen's Chiperus, and it shares the machine's cooks between kitchens.
swipe: Chipwarden
type: overview
status: specified
availability: Specified, not built. Play Pen's host can already register a Chipwarden launcher, but nothing runs one yet. The build levels below say what is built first.
order: 50
related:
  - architecture.md
  - display.md
  - api-contract.md
  - ../chiperus/README.md
  - ../play-pen/README.md
  - ../jstack/README.md
mascot: chipwarden.svg
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What it ==is==

Chipwarden is [Chipolata](../chipolata/README.md) run in its outer-loop supervisor mode. There is one per owner account on the machine. It looks after every kitchen the chef has bound. It talks only to each kitchen's [Chiperus](../chiperus/README.md), and it approves nothing. The [architecture](architecture.md) covers how it runs, how it proves who it is, and how it reaches each kitchen.

## Its part of the ==lifecycle==

Chipwarden owns part 2 of [the lifecycle](../lifecycle/README.md), across every kitchen. This is that part in detail, for two kitchens, A and B.

```sequence
title: Chipwarden shares the cooks
desc: Chipwarden reads each kitchen's events through jstack and checks it for drift. It directs a kitchen's Chiperus to fix a sign through jstack, and tells the chef when the fix doesn't hold. It shares the machine's cooks by writing every kitchen's cook limit as one record. A lowered limit stops no cook, so a cook moves only when its slice is done.
cast:
  - { id: W, name: Chipwarden, look: board }
  - { id: J, name: jstack, look: audit }
  - { id: A, name: Kitchen A's Chiperus, look: executive-chef }
  - { id: B, name: Kitchen B's Chiperus, look: executive-chef }
  - { id: C, name: Chef, look: chef }
bands:
  - title: It reads each kitchen
    layer: 1
    steps:
      - { from: W, to: J, say: Kitchen A's events since last read }
      - { from: J, to: W, say: New events, reply: true }
      - { from: W, to: J, say: Drift check for kitchen A }
      - { from: J, to: W, say: "Nothing landing, with evidence", reply: true }
  - title: It directs, and the fix fails
    layer: 2
    steps:
      - { from: W, to: J, say: Direct A to fix it }
      - { from: J, to: A, say: Fix nothing landing, refused: true }
      - { from: A, to: J, say: "Refused, with a reason", reply: true }
      - { from: J, to: W, say: Direction refused, reply: true }
      - { from: W, to: C, say: "Sign, direction and answer" }
  - title: It shares the cooks
    layer: 3
    steps:
      - { from: W, to: J, say: What each kitchen can use }
      - { from: J, to: W, say: Live cooks and waiting work, reply: true }
      - { from: W, to: W, say: Share in the chef's order }
      - { from: W, to: J, say: Drift check for kitchen B }
      - { from: J, to: W, say: "Spread too thin, with evidence", reply: true }
  - title: It hands on through jstack
    layer: 4
    steps:
      - { from: W, to: J, say: Cook limits and a direction }
      - { from: J, to: J, say: "A's cooks finish, no new slot" }
      - { from: J, to: B, say: Direction }
      - { from: B, to: J, say: Working on it, reply: true }
```

## Its ==job==

Chipwarden's job is to get each kitchen's plan done. It does three things:

1. **Watches.** It reads every kitchen's records through [jstack](../jstack/README.md). It spots an executive chef drifting off its plan.
2. **Directs.** When a kitchen drifts, Chipwarden gives that kitchen's Chiperus a direction. The direction says which sign to fix, and why. Chiperus answers each one.
3. **Shares cooks.** It sets how many cooks each kitchen may run, within the machine's limit. The kitchens that matter most get the most. When a kitchen is switched off, its cooks' share goes to the kitchens still on, once those cooks have stopped.

It never moves cards, opens cooks, lands work or edits code. It never talks to a cook. It never switches a kitchen on or off. Only the chef does that. Today the chef uses `/kitchen` in Chipwarden's pane or Chiperus's pane. Later the chef will use Play Pen.

## Drifting off ==plan==

This table is the one definition of drift. jstack's `drift_check` works drift out from one kitchen's records. It only reads, and it writes nothing. It takes its reading at one event sequence number and at the request's time. It checks each kitchen that is on for these signs:

| Sign | When it counts |
|---|---|
| Work off the plan | A live cook is working a card that is on no menu. |
| Work not admitted | A live cook is working a card with no admission record. jstack writes an admission record whenever a card is admitted. It keeps the record when the card moves on to Doing. Until Chiperus level 4, a card's first cook launch writes it. |
| A broken menu | A menu names a card that doesn't exist. |
| Spread too thin | More menus have cards in Doing than the kitchen's `menu_limit`. |
| Nothing landing | For the whole of the last `landing_gap`, at least one cook was live and nothing landed in the kitchen. Any landing resets the clock. |
| Stuck on the line | A station is stuck at one check and still stuck at the next. A station is stuck when its park ended dirty or unresolved. It is also stuck when jstack refused to replace its cook because the old process wasn't confirmed stopped. |
| Sent back again | The chef has sent the same screen, page or figure back twice. The kitchen's Chiperus stops building it and rewrites its requirements, as Ready to build (C-READY-5) sets out. Chipwarden keeps the count for every kitchen, so a rule learnt in one kitchen holds in all of them. |

A card on several menus counts as on a menu. A kitchen missing `menu_limit` or `landing_gap` isn't checked for that sign. For each sign, Chipwarden directs that kitchen's Chiperus to fix it. It tells the chef when the fix doesn't hold.

## Build ==levels==

Chipwarden is built in levels. Each level works on its own and builds on the one before. Every level needs jstack's level 5. That level comes after the single-kitchen levels and brings all of Chipwarden's routes at once. Each level also names what it needs from Chiperus. Until those parts exist, its tests use fixture kitchens with those records already written.

| Level | What works | Needs | Requirements |
|---|---|---|---|
| 1. It runs and talks | The supervisor mode starts once per owner account, proves who it is, finds every bound kitchen, reads each one's records, has its pane, and asks and tells the chef. | Managed-project bindings, and jstack level 5's actor grant, kitchen index and signed kitchen reads. A kitchen's binding writes its first switch record, set to off, when it goes live, so every kitchen has one. | [R-CW-1](architecture.md#r-cw-1), [R-CW-2](architecture.md#r-cw-2), [R-CWAPI-1](api-contract.md#r-cwapi-1), [R-CWAPI-2](api-contract.md#r-cwapi-2), [R-CWDISP-1](display.md#r-cwdisp-1), [R-CWDISP-2](display.md#r-cwdisp-2) |
| 2. It watches | It wakes on every kitchen's events, checks each kitchen for drift, reports it to the chef, and lets the chef switch kitchens from its pane. | Chiperus level 2: the event log with times and epochs, notice files, admission records, launch records, switch and park events. "Nothing landing" needs Chiperus level 3's landings and isn't checked before then. Cards already in Doing when admission records ship are given one as they ship. | [R-CW-3](architecture.md#r-cw-3), [R-CW-4](architecture.md#r-cw-4), [R-CWDISP-3](display.md#r-cwdisp-3), [R-CWDISP-4](display.md#r-cwdisp-4) |
| 3. It directs | It gives directions to each kitchen's Chiperus and reads the answers. jstack withdraws them when a kitchen goes off or its binding is revoked. | Chiperus answering [directions](api-contract.md#directions-and-answers). | [R-CW-5](architecture.md#r-cw-5), [R-CW-6](architecture.md#r-cw-6), [R-CWAPI-3](api-contract.md#r-cwapi-3), [R-JSTK-8](../jstack/later-levels.md#r-jstk-8) |
| 4. It shares cooks | It sets every kitchen's cook limit within the machine's limit, in the chef's order. | jstack's launch records from every launch route, cook slots checking both limits, and confirmed process stops. | [R-CW-7](architecture.md#r-cw-7), [R-CW-8](architecture.md#r-cw-8), [R-CW-9](architecture.md#r-cw-9), [R-CW-10](architecture.md#r-cw-10) |
| Later | Play Pen hosts it as a long-running session, and cards can depend on cards in another kitchen. | | |

Until level 4, each kitchen's cook limit stays the number in its `kitchen.config`.

## Talking to ==Chipwarden==

The chef can talk to Chipwarden at any time in its [pane](display.md). Later the chef can also use Play Pen's Chipwarden Chat. Ask how a kitchen is going, or set which kitchen matters most. Questions about one card or one cook go to that kitchen's Chiperus.

## What stays ==local==

Each kitchen's Chiperus owns its plan, engineering choices and slices. [Play Pen](../play-pen/README.md) starts and stops processes. jstack owns the records, leases, verification and station cleanup. Only the chef switches a kitchen on or off, gives outcome approvals and checkout grants, and publishes.
