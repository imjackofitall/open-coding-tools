---
title: Detective Chip
summary: How the kitchen learns from what goes wrong. Detective Chip investigates finished features and keeps the fault log, groups faults by cause, and files the change that stops the same fault coming back.
order: 5
dog: sniffing
---

Lauren Tan says "every team needs a gardener": someone who watches the finished work and notices the smells. Every fault the gardener fixes "becomes a rule, so it can't grow back." Here that's Detective Chip. It never writes or fixes code. It investigates and files what it finds: an Idea when the finding breaks a requirement you approved or a craft rule, and a proposed requirement for you otherwise. The executive chef runs the Ideas like any other work.

## After a large feature

When a menu the executive chef marked for investigation is done, it sends Detective Chip to investigate it against the craft rules and specs at that commit: boundaries that disagree, waste, missing or weak tests, broken standards, duplication, dead code, bugs and security. Each evidenced finding has its category, impact, the smallest correction and links to the original cards. It becomes an Idea only when it breaks something you already approved and comes with a check that fails before its fix and passes after. Anything else waits for you as a proposed requirement, which you adopt or dismiss. A suspicion it can't prove stays out. An investigation doesn't reopen the original verdict or approve a fix.

## A fault's path

{% drawing "drawings/jstack/fault-path.svg" %}

A fault is something you corrected, or the gates or a reviewing cook caught: a failed gate, a review with issues, a refused hand-in, or a correction you record with `/fault`.

Nothing gets fixed one fault at a time, because a fix per fault hides the cause they share. jstack writes each one into the fault log as it happens: a row with its date, where it came from, its cause, the card, what happened, the change that removes it, and whether that change is queued or has fixed it. You add your corrections with `/fault`. The log is a TSV file in the plans, at the `faults` path in `kitchen.config`'s `[paths.shared]`; here, `.plans/faults.tsv`.

Every few days Detective Chip groups the log by cause and lists a sample of landed work for you to look at closely. At volume nobody looks at every dish. When a cause shows up on two or more cards, it files one change to the kitchen. A one-off needs nothing. A change to something jstack ships comes to you as a proposal, because it lands in jstack first, so every kitchen gets it.

The change goes as high up this list as it can: architecture or data structures, then a lint rule or a test, then a hook or a script, then a line in a skill. A person reading the diff isn't a rung. A correction you give twice becomes a rule in the kitchen, never agent memory. "The best rules are in your code."

## The trust ladder

{% drawing "drawings/jstack/trust-ladder.svg" %}

Each rung is a tool that lets cooks prove their own work. The more you trust the tools, the bigger the work and the more cooks at once. Low on the ladder you're watching every cook, with no time left to improve the kitchen. The top rungs depend on how well the work can be checked, which is why every kitchen built from jstack has its gates and invariants before it runs unattended.
