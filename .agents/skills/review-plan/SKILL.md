---
name: review-plan
description: Have an independent, read-only reviewer critically review a plan or specification before it is revised or built. Use after writing or changing a plan, spec or design, and before sending any review prompt.
---

# Review a plan

An independent reviewer critically reviews the plan or spec you just wrote. You do not dispatch it until the user approves the exact prompt.

## Before you dispatch

1. Tell the user, in your own words, what you think they want reviewed: the plan or spec, its scope, and the files it covers.
2. Show the exact prompt you intend to send.
3. Wait for the user's explicit approval. Until then, do not dispatch the reviewer, revise the plan or start building.

## The prompt

- Give the goal and the hard requirements. Do not sell, defend or explain your design.
- Ask the reviewer to work out the smallest complete solution from first principles before it reads your plan.
- Then ask it to rank what is wrong, what is missing, and what it would cut.
- For each finding, ask for the consequence and a concrete proposed change.
- Ask for the fewest tests that would prove the requirements.
- Do not ask for a favourable verdict or a fixed number of findings.
- The reviewer is read-only.

## After approval

Send the exact approved prompt, unchanged. Report every finding, and any disagreement you have with it, with evidence, before you revise the plan.
