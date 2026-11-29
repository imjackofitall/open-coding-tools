---
title: The sous chef
summary: Every kitchen has a sous chef who keeps the fault log, groups faults by cause and changes the kitchen so the same fault cannot come back. Each change climbs the trust ladder, so the cooks can take bigger orders.
order: 3
---

In a brigade, the sous chef runs the line day to day: checks the stations, trains the cooks, and fixes what keeps going wrong. In jstack it is the role Lauren calls the gardener: "every team needs a gardener", someone who watches the stream of finished work and notices the smells. Her rule carries over unchanged: every fault fixed "becomes a rule, so it can't grow back."

## The sous chef's review

1. **Watch.** A fault is anything the chef corrected, a lane caught, or a cook had to rediscover.
2. **Log.** Each fault goes into the kitchen's fault log first. Nothing is fixed one at a time: a fix per fault hides the shared cause.
3. **Group.** Every few days, the log is grouped by cause.
4. **Sample.** The chef tastes a sample of merged plates closely. At volume, nobody tastes every dish.
5. **Change the kitchen.** When several cooks take the same shortcut, the kitchen changes. A one-off mistake needs nothing.

## The order for changing the kitchen

Each change goes as high on this list as it can. The last rung does not count.

```mermaid
flowchart TD
  A[Architecture or data structures] --> B[A lint rule or a test]
  B --> C[A hook or a script]
  C --> D[A line in a skill]
  D --> E[A human reading the diff: does not count]
```

A correction the chef gives twice becomes a rule in the kitchen, never agent memory. "The best rules are in your code."

## The trust ladder

Each rung is a tool that lets cooks prove their own work. The more the chef trusts the tools, the bigger the order and the more cooks at once.

```mermaid
flowchart TB
  R1[Watch one cook closely] --> R2[Stop being the meat proxy]
  R2 --> R3[Cooks verify their own plates]
  R3 --> R4[A prepared kitchen]
  R4 --> R5[Plates land overnight, tasted]
```

Low on the ladder, the chef micromanages and has no time to sharpen knives. The top rungs depend on how well the work can be verified, which is why every kitchen in jstack has verification lanes, invariants and statecharts before it runs unattended.
