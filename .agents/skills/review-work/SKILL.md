---
name: review-work
description: Have an independent, read-only reviewer critically review finished work, such as a feature, code change, bug fix or commit, before anything is changed in response. Use after completing work and before sending any review prompt.
---

# Review finished work

An independent reviewer critically reviews the work you just completed: a feature, code change, bug fix or commit. You do not dispatch it until the user approves the exact prompt.

## Before you dispatch

1. Tell the user, in your own words, what you believe needs review, and the scope of the changes: the commits, files and behaviour.
2. Show the exact prompt you intend to send.
3. Wait for the user's explicit approval. Until then, do not dispatch the reviewer, change the code or start addressing possible issues.

## The prompt

It must:

- Give the original goal, the hard requirements and the relevant constraints, without selling, defending or justifying the implementation.
- Ask the reviewer to work out the smallest complete and correct solution from first principles before it examines the implementation.
- Have it inspect the actual code, diff, commits, tests and surrounding architecture, not your summary of the work.
- Have it verify independently that every requirement is met. Passing tests do not prove the work is correct or complete.
- Have it look for correctness issues, missing behaviour, regressions, side effects, needless complexity, architectural violations and maintainability problems.
- Ask what it would remove, simplify, reuse or do differently, and why.
- Ask whether the work solves the underlying problem or only its visible symptoms.
- Ask it to rank findings by severity and practical impact. Each finding gives evidence, file and line, the consequence of leaving it, and a concrete proposed change.
- Ask it to keep verified defects apart from assumptions, risks and preferences.
- Ask for the fewest meaningful tests that prove the requirements, and whether existing tests give false confidence.

Do not ask for a favourable verdict, a fixed number of findings, or changes for their own sake. The reviewer must be free to conclude that the work is correct, needlessly complex, fundamentally flawed or incomplete.

The reviewer is strictly read-only. It may read the repository and run non-destructive checks. It must not change files, make commits or fix anything.

## After approval

Send the exact approved prompt, unchanged. Report every finding without filtering, softening or leaving any out. Then say separately where you agree or disagree with the reviewer, with evidence for each disagreement. Change nothing until the user has seen the findings and approved the next step.
