---
title: Chipwarden
summary: A terminal coding agent that does the outer-loop supervisor's job. It keeps every kitchen on plan by directing each kitchen's Chiperus, and shares the machine's cooks between kitchens.
swipe: Chipwarden
type: overview
status: specified
availability: Specified, not built. Dog Pen's host can already register a Chipwarden launcher, but nothing runs one yet. The build levels below say what is built first.
order: 50
related:
  - architecture.md
  - display.md
  - api-contract.md
  - ../chiperus/README.md
  - ../dog-pen/README.md
  - ../jstack/README.md
mascot: chipwarden.svg
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## What it ==is==

Chipwarden is [Chipolata](../chipolata/README.md) run in its outer-loop supervisor mode. There is one per owner account on the machine. It looks after every kitchen the chef has bound, talks only to each kitchen's [Chiperus](../chiperus/README.md), and approves nothing. The [architecture](architecture.md) covers how it runs, proves who it is, and reaches each kitchen.

## Its ==job==

Chipwarden's job is to get each kitchen's plan done. It does three things:

1. **Watches.** It reads every kitchen's records through [jstack](../jstack/README.md), and spots an executive chef drifting off its plan.
2. **Directs.** When a kitchen drifts, it gives that kitchen's Chiperus a direction: which sign to fix, and why. Chiperus answers each one.
3. **Shares cooks.** It sets how many cooks each kitchen may run, within the machine's limit, so the kitchens that matter most get the most. When a kitchen is switched off, the capacity its cooks used goes to the kitchens still on, once those cooks have stopped.

It never moves cards, opens cooks, lands work or edits code. It never talks to a cook. It never switches a kitchen on or off; only the chef does, with `/kitchen` in Chipwarden's or Chiperus's pane today, and in Dog Pen later.

## Drifting off ==plan==

jstack checks each kitchen that is on for these signs:

| Sign | When it counts |
|---|---|
| Work off the plan | A live cook is working a card that is on no menu. |
| Work not admitted | A live cook is working a card with no admission record. jstack writes one whenever a card is admitted, and keeps it when the card moves on to Doing. Until Chiperus level 4, a move to Ready on the board writes it. |
| A broken menu | A menu names a card that doesn't exist. |
| Spread too thin | More menus have cards in Doing than the kitchen's `menu_limit`. |
| Nothing landing | For the whole of the last `landing_gap` at least one cook was live, and nothing landed in the kitchen. Any landing resets the clock. |
| Stuck on the line | A station's park ended dirty or unresolved, or jstack refused to replace its cook because the old process wasn't confirmed stopped, and the same station is still so at the next check. |

A card on several menus counts as on a menu. A kitchen missing `menu_limit` or `landing_gap` isn't checked for that sign. For each sign, Chipwarden directs that kitchen's Chiperus to fix it, and tells the chef when the fix doesn't hold.

## Build ==levels==

Chipwarden is built in levels. Each level works on its own and is built on the one before. Each level names what it needs from Chiperus and jstack; until those exist, its tests use fixture kitchens with those records already written.

| Level | What works | Needs | Requirements |
|---|---|---|---|
| 1. It runs and talks | The supervisor mode starts once per owner account, proves who it is, finds every bound kitchen, reads each one's records, has its pane, and asks and tells the chef. | Managed-project bindings, the actor grant, and jstack's signed kitchen reads. A kitchen with no switch record yet shows as on. | [R-CW-1](architecture.md#r-cw-1), [R-CW-2](architecture.md#r-cw-2), [R-CWAPI-1](api-contract.md#r-cwapi-1), [R-CWAPI-2](api-contract.md#r-cwapi-2), [R-CWDISP-1](display.md#r-cwdisp-1), [R-CWDISP-2](display.md#r-cwdisp-2) |
| 2. It watches | It wakes on every kitchen's events, checks each kitchen for drift, reports it to the chef, and lets the chef switch kitchens from its pane. | Chiperus level 2: the event log with times and epochs, notice files, admission records, launch records, switch and park events. "Nothing landing" needs Chiperus level 3's landings and isn't checked before then. Cards already in Doing when admission records ship are given one as they ship. | [R-CW-3](architecture.md#r-cw-3), [R-CW-4](architecture.md#r-cw-4), [R-CWDISP-3](display.md#r-cwdisp-3), [R-CWDISP-4](display.md#r-cwdisp-4) |
| 3. It directs | It gives directions to each kitchen's Chiperus and reads the answers; jstack withdraws them when a kitchen goes off or is revoked. | Chiperus answering directions, [R-CHEF-11](../chiperus/architecture.md#r-chef-11). | [R-CW-5](architecture.md#r-cw-5), [R-CW-6](architecture.md#r-cw-6), [R-CWAPI-3](api-contract.md#r-cwapi-3), [R-JSTK-8](../jstack/api-contract.md#r-jstk-8) |
| 4. It shares cooks | It sets every kitchen's cook limit within the machine's limit, in the chef's order. | jstack's launch records from every launch route, cook slots checking both limits, and confirmed process stops. | [R-CW-7](architecture.md#r-cw-7), [R-CW-8](architecture.md#r-cw-8), [R-CW-9](architecture.md#r-cw-9), [R-CW-10](architecture.md#r-cw-10) |
| Later | Dog Pen hosts it as a long-running session, and cards can depend on cards in another kitchen. | | |

Until level 4, each kitchen's cook limit stays the number in its `kitchen.config`.

## Talking to ==Chipwarden==

The chef can talk to Chipwarden at any time, in its [pane](display.md), and later in Dog Pen's Chipwarden Chat. Ask how a kitchen is going, or set which kitchen matters most. Questions about one card or one cook go to that kitchen's Chiperus.

## What stays ==local==

Each kitchen's Chiperus owns its plan, engineering choices and slices. [Dog Pen](../dog-pen/README.md) starts and stops processes. jstack owns the records, leases, verification and station cleanup. Only the chef switches a kitchen on or off, approves outcomes and grants, and publishes.
