---
title: Detective Chip
summary: How the kitchen learns from what goes wrong. Detective Chip investigates finished features and reviews the fault log. She groups faults by cause and files the change that stops the same fault coming back.
order: 5
dog: sniffing
---

Lauren Tan says "every team needs a gardener", someone who watches the finished work and notices the smells. Every fault the gardener fixes "becomes a rule, so it can't grow back." In a jstack kitchen, Detective Chip does that job. She never writes or fixes code. She investigates and files what she finds. A finding becomes an Idea only when it breaks a requirement you approved or a Craft rule, in a file the kitchen owns. The kitchen's own check for it must fail before her patch and pass after. A test she writes herself is never enough. Any other finding becomes a proposed requirement for you. The executive chef runs the Ideas like any other work.

## After a large feature

When a menu the executive chef marked for investigation is done, the executive chef sends Detective Chip to investigate it. She checks the finished work against the Craft rules and specs at the landing that finished the menu. She looks for boundaries that disagree, waste, missing or weak tests, broken standards, duplication, dead code, bugs and security. Each finding she can prove has its category, its impact, the smallest correction and links to the original cards. A finding becomes an Idea only when it breaks a requirement you approved or a Craft rule. The kitchen's own check for it must also fail before her patch and pass after. Anything else waits for you as a proposed requirement, which you adopt or dismiss. A suspicion she can't prove stays out. An investigation doesn't reopen the original verdict or approve a fix.

## A fault's path

{% drawing "drawings/jstack/fault-path.svg" %}

A fault is something you corrected, or something the gates, a check after landing or a reviewing cook caught. It is a failed gate, a review with issues, a refused hand-in, a card check that fails after landing, a red main, or a correction you record with `/fault`.

Nothing is fixed one fault at a time, because a fix for each fault hides the cause the faults share. jstack writes each fault into the fault log as it happens. Each row holds its date, where it came from, its cause, the card, what happened, the change that removes it, and its state. The state is open, queued behind a change, fixed, or accepted when you dismiss its proposal. A row whose change is abandoned opens again. You add your corrections with `/fault`. The log is a TSV file in the plans, at the `faults` path in `kitchen.config`'s `[paths.shared]`. In this repository it is `.plans/faults.tsv`.

Every few days, Detective Chip reviews the log. With each review, jstack lists a sample of recent landings for you to look at closely, because nobody can look closely at every hand-in. When faults on two or more cards share a cause and one change would have stopped them all, she files that change to the kitchen. A one-off needs nothing. A change to something jstack ships comes to you as a proposal. That change lands in jstack first, so every kitchen gets it.

The change goes as high up this list as it can: architecture or data structures, then a lint rule or a test, then a hook or a script, then a line in a skill. A person reading the diff isn't a rung. A correction you give twice becomes a rule in the kitchen. It is never kept in a coding agent's memory files. "The best rules are in your code."

## The trust ladder

{% drawing "drawings/jstack/trust-ladder.svg" %}

Each rung is a tool that lets cooks prove their own work. The more you trust the tools, the bigger the work can be and the more cooks can run at once. Low on the ladder, you watch every cook and have no time left to improve the kitchen. The top rungs depend on how well the work can be checked. That is why every kitchen built from jstack has its gates and invariants before it runs unattended.
