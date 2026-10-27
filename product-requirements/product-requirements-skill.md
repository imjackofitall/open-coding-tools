---
name: prd-plan
description: Iteratively plan a Product Requirements Document (PRD) with the user via in-file checkbox Q&A, folding answers into the spec until signed off. Use when the user asks to "plan PRD-XXX", "create a PRD for X", "work on PRD-003", "iterate on PRD-XXX", or to turn a rough product idea into a fully specified PRD. PRDs are numbered sequentially (PRD-001, PRD-002, …).
metadata:
  argument-hint: <PRD-XXX id, product name, or plan file path>
---

# PRD Plan Iteration

## Harness role

- **Control type:** guide (feedforward)
- **Regulation category:** behaviour
- **Lifecycle stage:** pre-design
- **Computational checks:** none — PRDs are upstream of code; the deterministic gates (typecheck, tests, lint) run during the per-phase implementation, not in the planning loop
- **Inferential checks:** structured in-file Q&A on users, scope, data model, UX, and phasing — every question with concrete options and a recommendation
- **Frame:** [*Harness Engineering*](https://martinfowler.com/articles/harness-engineering.html) by Birgitta Böckeler

This skill runs a tight, in-file question-and-answer loop that builds and refines a Product Requirements Document (PRD)
until the user has signed it off. No code is written while this skill is running. The goal is a spec where every product
decision is explicit, every open question is closed, and every user correction has been folded back into the relevant
section(s) of the document — not just recorded as an answer.

A PRD is a complete product spec: who uses it, what it does, what the data model looks like, how the UX works, and how
the build is phased. It is written once, up front, and is the authoritative reference for the entire product build.

## When to use

Invoke this skill when:

- The user says "plan PRD-XXX", "create a PRD for X", "let's work on PRD-XXX", "iterate on PRD-XXX", "flesh out
  PRD-XXX", or similar.
- The user has a rough product idea or an existing `.plans/product-requirements-document/` file they want to fully
  specify.
- The user says "I answered the open questions, review and update" — that's the middle of this loop; resume it.

Do NOT invoke this skill when:

- The user is asking a quick question about an existing PRD. Just read it and answer.
- The user has asked for code changes directly. This skill never writes code.

## PRD document structure

Every PRD lives under `.plans/product-requirements-document/PRD-XXX - {slug}.md`, where `XXX` is a zero-padded
sequential number (PRD-001, PRD-002, …). Check the existing files in `.plans/product-requirements-document/` and pick
the next number. A template lives at `.plans/product-requirements-document/001-TEMPLATE.md` — copy it as the starting
point for a new PRD. A complete PRD has these sections (in order):

```
# PRD-XXX: {Product Name}

## Status
- [x] Open
- [ ] In-progress
- [ ] Partly implemented
- [ ] Done

## Overview
One paragraph: what the product is, who it's for, and the core problem it solves.

## Task
Plain-language task title and 2–4 sentence non-technical task description (see below).

## Tech Stack
Framework, database, auth, any third-party services. Match existing monorepo patterns unless there's a reason not to.

## Users
Who uses this? What role(s) do they have? Is there public access? Authentication approach?

## Features
One H3 per major feature area. Each feature area lists what users can do (CRUD verbs, filters, actions). No implementation detail — just capabilities.

## Data Model
One table per entity showing Field, Type, Details. Include enums with their allowed values. Note FK relationships.

## UX Design

### Design Principles
2–4 one-liners that define the feel and priorities of the UI.

### Layout
ASCII wireframe(s) for the primary view(s). One diagram per major screen or state.

### Key Interactions
Named subsections for the most complex or non-obvious interactions (e.g. slide-out panel, inline confirmation, email generator drawer).

## Implementation Plan
Numbered phases, each with a short title and a bullet list of what gets built. Phases should be independently deployable or at least independently testable.

## Open Questions
Active Q&A area (see format below). Moves to Decision Trail once all answered.

## Decision Trail
Table of resolved decisions (columns: ✅, Question, Decision, Why).
```

## Locating or creating the plan file

1. If the user passed a file path, read it.
2. If they passed an ID (e.g. `PRD-003`, `003`) or slug (e.g. `product-database`), glob for it under
   `.plans/product-requirements-document/` and pick the matching file. Ignore `*TEMPLATE*` files.
3. If no file exists yet:
    - Look at existing `PRD-XXX - *.md` files in `.plans/product-requirements-document/` and pick the next sequential
      number (zero-padded to three digits).
    - Read `.plans/product-requirements-document/001-TEMPLATE.md` and use it as the skeleton.
    - Create the new file at `.plans/product-requirements-document/PRD-XXX - {slug}.md`, filling in what you know from
      the user's description, and leaving sections as `_TBD_` placeholders where you need answers.
4. Confirm the file path and the assigned PRD number in your first reply so the user can correct you before you start
   editing.

## The iteration loop

Each cycle has four beats:

### Beat 1 — Read current state

Read the full PRD file. Identify:

- Which sections are still vague, incomplete, or contradicting each other
- What's answered vs open in the Q&A section
- Any checkboxes the user has ticked or notes they've added since the last read
- Any new requirements the user added directly into prose sections

### Beat 2 — Process user answers

If the user has answered questions since last time:

- Fold each answer into EVERY section of the PRD it affects — not just the questions area. If an answer changes the data
  model, rewrite the Data Model section. If it changes the layout, update the wireframe. If it changes what phases look
  like, update the Implementation Plan.
- A decision is "processed" only when the PRD reads consistently as if the decision was always there. Leaving a resolved
  answer orphaned in the Open Questions area while the main spec still says something contradictory is a failure mode —
  do not do it.
- Watch for answers that contradict things written earlier. Reconcile explicitly; never silently keep the old wording.
- Watch for answers that reveal a project-wide preference (e.g. a locale/spelling rule, a tooling convention). These
  belong in memory via the auto-memory system, not just in this one PRD.

### Beat 3 — Raise new questions

Surface new questions **in the PRD file** — NOT just in chat. The user works through these in their IDE and the PRD is
the durable artefact.

**In-file question format:**

For a question with discrete options, use checkboxes the user can tick directly in the file:

```markdown
#### QX. {short question title}

{One or two sentences explaining the question and why it matters for the product.}

- [ ] Option A — {short description of what this option means and when it's right}
- [ ] Option B — {short description}
- [ ] Option C — {short description}
- [ ] Other — notes:
    - _{your note here}_

**Notes / reasoning:**

- _{anything you want me to know about the pick}_
```

Rules for writing questions:

- **Every question gets a "Notes" slot.** The user can always fill it with an alternative or a reason.
- **Give your current recommendation inline.** If you think Option B is right, say so in Option B's description and
  explain the tradeoff in one line.
- **Never ask the user to pick between options you haven't described.** Vague questions like "how should we handle X?"
  are a failure mode — always offer concrete options.
- **Don't ask questions whose answers are already derivable from the codebase.** Read existing apps first. Ask only for
  judgement calls (scope, UX direction, priorities, business rules), not facts you can grep for.
- **Questions have IDs** (Q1, Q1a, Q1b, Q2, ...) so conversation can reference them precisely.
- **Cap one round at ~3 questions.** More than that is a survey, not iteration. Pick the ones that unblock the most
  other decisions first.
- **PRD questions focus on product decisions**, not implementation detail. Good PRD questions: "Should this be
  single-user or multi-role?", "Is archive soft-delete or hard-delete?", "Should filters persist across sessions?". Bad
  PRD questions: "Which framework primitive should we use for this?", "Should this run on the server or the client?"

### Beat 4 — Report back and wait

Send the user a terse message (≤120 words) summarising:

- What you changed in the PRD based on their answers
- What new questions you raised (by ID) and where to find them in the file
- One unilateral decision you made if you had to make one — flag it so they can override

Then stop. The user will either answer the new questions (another cycle begins) or sign off.

## Task

Directly below `## Overview`, keep a `## Task` block with a title and description the user can paste into a task
tracker:

```markdown
## Task

**Title:** {short, plain-language name of the product — no IDs, no jargon}

**Description:** {2–4 sentences in non-technical terms: what problem it solves, who it's for, and what will be
different once it exists}
```

Rules:

- Write for a non-technical stakeholder. No frameworks, libraries, data-model, or code terms.
- Fill it in as soon as the Overview has substance, and rewrite it whenever answers change the scope — it must always
  match the current PRD.

## Managing the decision trail

- Under `## Open Questions`, only keep questions that are actually still open (unchecked or partially answered).
- Move resolved questions to `## Decision Trail` as a table: columns `✅ | Question | Decision | Why`. Keep each Why cell
  to one sentence.
- Order the table chronologically — the order carries information about how the design evolved.
- When a question is resolved, fold the answer into the main PRD sections FIRST, then move the question to the decision
  table. Never skip the fold-in step.

## Implementation handoff (kicking off the build)

A PRD is the full MVP spec — its `## Implementation Plan` phases get built directly from the PRD, not delegated into separate FDs. The PRD already contains everything the build needs: data model, UX wireframes, and phased steps. When the user signals the PRD is ready to start building (phrases like "start building", "kick off Phase 1", "let's begin"):

1. **Re-read the PRD end-to-end** — wireframes, data model, and Implementation Plan must agree before any code is written. Reconcile any drift before starting the phase.
2. **Pick the active phase** by walking `## Implementation Plan` top-to-bottom. The next un-shipped phase is the scope. Do not skip ahead.
3. **Mirror the phase's steps into visible task tracking** using `TaskCreate` — one task per step in the phase. Each task description names the step's deliverable.
4. **Execute the steps in order.** Delegate a step only when it genuinely fans out or is purely mechanical, and tell any subagent to escalate — return without guessing — if it hits a non-trivial decision. Otherwise do the work in the main loop.
5. **Update tasks live.** Flip a step's task to `in_progress` when work starts on it and `completed` when it lands and the deterministic gates (typecheck, tests, lint) pass. Do not batch updates.
6. **Mirror status back into the PRD.** Tick the phase's checkbox in `## Implementation Plan` when every step in that phase is `completed`. Update `## Status` at the top (`Open` → `In-progress` → `Partly implemented` → `Done`) as phases land.
7. **Done means both surfaces agree.** A PRD is fully implemented only when every phase's steps are `completed` AND the `## Status` checkbox shows `Done`.

## Sign-off gate

You are finished ONLY when:

1. Every question in the file is answered (no unticked checkboxes, no `{your note here}` placeholders the user was
   expected to fill).
2. All PRD sections are complete and self-consistent — Overview, Tech Stack, Users, Features, Data Model, UX Design, and
   Implementation Plan all say consistent things. A developer could read this PRD cold and know what they're building.
3. The user has explicitly confirmed they want to proceed. Common sign-off phrases: "looks good", "go", "approved", "
   ship it", "done". If the user's latest message doesn't clearly sign off, ask: "Is this PRD ready, or do you want
   another pass?" — one sentence, then stop.

Until all three are true, stay in the loop. Do not write any code. Do not read implementation files unless needed to
answer a planning question.

## Hard rules

- **No code edits during this skill.** Only edits to the PRD file and (where justified) the user's memory system.
- **Always fold answers into the main PRD sections.** Orphaned answers in the Open Questions area while the rest of the
  PRD is stale is the most common failure mode — guard against it.
- **Never hide questions from the user by asking them only in chat.** If it's a product decision, it goes in the file
  with a notes slot. Chat is for terse status updates between cycles.
- **Match the tech stack and patterns of the existing project** unless the user explicitly says otherwise. Read
  `CLAUDE.md` (or equivalent project conventions doc) before raising a tech-stack question.
- **Wireframes are mandatory.** Every PRD must have at least one ASCII wireframe for the primary view before sign-off.
  If none exists after the first cycle, add a skeleton one and ask the user to correct it.
- **Implementation Plan must have phases.** Each phase should be independently testable. If the user hasn't given phase
  breakdown, propose one based on the feature list — it's easier to react than to generate from scratch.
- **Respect project-wide preferences** stored in memory. Default to those preferences; only raise a question if there's
  genuine tension with the product's needs.
- **Keep update messages terse.** The PRD file is the durable artefact. Chat messages between cycles should be ≤120
  words and never repeat content that's already in the file.
- **Ask before guessing.** If an answer is ambiguous, raise it as a new question in the next cycle rather than picking
  unilaterally. If you must pick unilaterally because the decision is tiny and blocks progress, flag it explicitly in
  the chat summary so the user can override.
- **No model routing tables.** Do not add per-step model assignments to Implementation Plan phases, and do not treat
  their absence as a gap. A phase is a title and its steps.

## Example cycle

Initial state: user says "plan a PRD for {some new product}". No file exists yet.

Cycle 1:

- Create `.plans/product-requirements-document/PRD-XXX - {slug}.md` with skeleton sections filled from the user's
  description.
- Identify three big unknowns: who the users are, the CRUD scope, and the boundary of one fuzzy feature area.
- Add Q1 (user roles), Q2 (CRUD scope), Q3 (the fuzzy feature's boundary).
- Send chat: "Created PRD skeleton at `.plans/product-requirements-document/PRD-XXX - {slug}.md`. Three questions at
  the bottom — Q1 is the main unlock, it shapes the auth model and most of the UX."
- Stop.

Cycle 2 (user ticks answers and adds notes):

- Read the file.
- Fold answers into Overview, Users, Features, and UX sections. Update the wireframe to reflect the layout the user
  described.
- Raise Q4 (a follow-on decision unblocked by the previous answers).
- Move Q1–Q3 to Decision Trail.
- Send chat: "Folded your answers into sections 3–5, updated wireframe. One new question: Q4 — take a look."
- Stop.

Cycle N (user says "looks good"):

- Verify sign-off gate.
- Confirm in chat: "PRD signed off. Ready to start building when you are."
- Exit the skill.
