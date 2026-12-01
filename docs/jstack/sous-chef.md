---
title: The sous chef
summary: How the kitchen learns from what goes wrong. Every fault goes into one log, the log is grouped by cause, and the kitchen changes so the same fault can't come back. Each change lets the cooks prove more of their own work, so they can take bigger orders.
order: 5
dog: sniffing
---

In a brigade the sous chef runs the line day to day: checks the stations, trains the cooks, fixes what keeps going wrong. Lauren Tan calls the role the gardener: "every team needs a gardener", someone who watches the finished work and notices the smells. Every fault the gardener fixes "becomes a rule, so it can't grow back."

Here the executive chef plays sous chef, with the `sous-chef-review.md` playbook, when faults build up or you ask for a review. The one thing it needs from you is tasting the sample of landed plates it lists.

## A fault's path

{% drawing "drawings/jstack/fault-path.svg" %}

A fault is anything you corrected, a tasting caught, or a cook had to work out again. They turn up in the trail's ISSUES and refused rows, and in your corrections.

Nothing gets fixed one fault at a time, because a fix per fault hides the cause they share. Each one goes into the fault log first: a row with its date, where it came from, its cause, the station, what happened, and the change that removed it, empty until there is one. The log is a TSV file at the `faults` path in `kitchen.config`'s `[paths.shared]`; here, `work/faults.tsv`.

Every few days the log is grouped by cause, and you taste a sample of landed plates closely. At volume nobody tastes every dish. When several cooks share a cause, a slice changes the kitchen. A one-off needs nothing. A change to something jstack ships lands in jstack first, so every kitchen gets it.

The change goes as high up this list as it can: architecture or data structures, then a lint rule or a test, then a hook or a script, then a line in a skill. A human reading the diff isn't a rung. A correction you give twice becomes a rule in the kitchen, never agent memory. "The best rules are in your code."

## The trust ladder

{% drawing "drawings/jstack/trust-ladder.svg" %}

Each rung is a tool that lets cooks prove their own work. The more you trust the tools, the bigger the order and the more cooks at once. Low on the ladder you're watching every cook, with no time left to improve the kitchen. The top rungs depend on how well the work can be checked, which is why every kitchen built from jstack has its tastings and invariants before it runs unattended.
