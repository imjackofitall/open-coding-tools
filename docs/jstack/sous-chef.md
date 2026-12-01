---
title: The sous chef
summary: How the kitchen learns from what goes wrong. Every fault goes into one log, faults are grouped by cause, and the kitchen changes so the same fault can't come back. Each change lets the cooks prove more of their own work, so they can take bigger orders.
order: 5
dog: sniffing
---

This page is about how the kitchen learns from what goes wrong. The headline: a fault is never fixed on its own. It goes into one log, the log is grouped by cause every few days, and a cause several worker agents (cooks) share changes the kitchen itself, so the same fault can't come back. The role that does this is the sous chef. The coordinator agent (the executive chef) plays it, with the `sous-chef-review.md` playbook, when faults build up or when you ask for a review. What waits on you: tasting the sample of landed plates it lists for you.

In a brigade, the sous chef runs the line day to day: checks the stations, trains the cooks, and fixes what keeps going wrong. Lauren Tan calls the role the gardener: "every team needs a gardener", someone who watches the stream of finished work and notices the smells. Every fault the gardener fixes "becomes a rule, so it can't grow back."

## A fault's path

{% drawing "drawings/jstack/fault-path.svg" %}

1. **Found.** A fault is anything the chef corrected, a lane caught, or a cook had to rediscover. The trail's ISSUES and refused rows, and your corrections, are where they turn up.
2. **Logged.** Each fault goes into the kitchen's fault log first: one row with its date, where it came from, its cause, the station, what happened, and the change that removed it, empty until there is one. Nothing is fixed one fault at a time: a fix per fault hides the shared cause.
3. **Grouped.** Every few days, the log is grouped by cause.
4. **Sampled.** You taste a sample of landed plates closely. At volume, nobody tastes every dish.
5. **Changed.** When several cooks share a cause, a slice changes the kitchen. A one-off mistake needs nothing. A change to a part jstack ships lands in jstack first, so every kitchen gets it.

The fault log is a TSV file at the path `kitchen.config` gives as `faults`, under `[paths.shared]`. Here it is `work/faults.tsv`.

## The order for changing the kitchen

Each change goes as high on this list as it can.

1. Architecture or data structures
2. A lint rule or a test
3. A hook or a script
4. A line in a skill

A human reading the diff doesn't count as a rung.

A correction the chef gives twice becomes a rule in the kitchen, never agent memory. "The best rules are in your code."

## The trust ladder

Each rung is a tool that lets cooks prove their own work. The more the chef trusts the tools, the bigger the order and the more cooks at once.

{% drawing "drawings/jstack/trust-ladder.svg" %}

Low on the ladder, the chef watches each cook and has no time to improve the kitchen. The top rungs depend on how well the work can be checked, so every kitchen built from jstack has verification lanes and invariants before it runs unattended.
