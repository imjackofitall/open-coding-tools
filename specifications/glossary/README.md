---
title: Glossary
summary: One name for every thing in Open Coding Tools. Use the word in the first column, never the words in the last column.
swipe: Glossary
type: overview
status: proposed
availability: First pass. The specifications do not all use these words yet.
order: 1000
updated: "2026-12-07"
author:
  by: Claude
  model: anthropic/claude-opus-5-5
---

## Who does the ==work==

A role is the job. Who does it is the person or tool that does the job. Name the job by its role, and the program by its tool. Chipolata is a terminal coding agent. Chiperus, Chipwarden and Detective Chip are Chipolata run in other modes. Each mode has its own scope, its own way of talking and its own approval bounds. Chipolata is also the kitchen's sausage-dog mascot, Chip for short.

| Role | Who does it | It means | Don't say |
|---|---|---|---|
| **Chef** | You | Directs the work: approves outcomes, grants checkouts, switches kitchens on and off, and publishes. | owner, user, operator, human |
| **Executive chef** | [Chiperus](../chiperus/README.md) | Plans one kitchen's work, hands each slice to a cook, and has jstack open another cook to review every candidate. It never reviews itself. There is one per kitchen. | planner, head chef, coordinator |
| **Cook** | [Chipolata](../chipolata/README.md) | Works one slice in its own station, or reviews a candidate it did not write. | worker, reviewer, taster |
| **Outer-loop supervisor** | [Chipwarden](../chipwarden/README.md) | Keeps every kitchen's plan moving and shares cooks between kitchens. | coordinator, manager |
| **Investigator** | [Detective Chip](../detective-chip/README.md) | Investigates finished work and the fault log. She edits nothing in the kitchen. Her only write is her report, which carries a patch for each covered finding. A finding becomes an Idea only when two things hold. It breaks an approved requirement or a Craft rule, in a file the kitchen owns. The kitchen's own check for it fails before her patch and passes after, when jstack runs it. Every other finding becomes a proposed requirement for the chef. | auditor, sous chef, gardener |

## Where work ==happens==

| Say | It means | Don't say |
|---|---|---|
| **Project** | The code being built: a repository, a monorepo, or wherever the work lives. | repo, codebase, app |
| **Kitchen** | How development happens on a project: its menus, cards, cooks and checks. A project has one kitchen. | workspace, team, pipeline |
| **[jstack](../jstack/README.md)** | The shared toolkit every kitchen runs on. It keeps the records for cards, stations, checks and landing. It is not an agent or an orchestrator. | harness |
| **[Play Pen](../play-pen/README.md)** | The macOS app the chef directs every kitchen from. It launches and supervises every agent process. | IDE, dashboard |
| **Owner account** | The macOS account the chef runs every kitchen under. jstack keeps the actor grants, the kitchen index, cook limits and cook slots in its folder there, `~/Library/Application Support/jstack/`. There is one Chipwarden per owner account. | user account |
| **[Kitchen display](../dashboard/README.md)** | The local page that shows one kitchen's board, cooks, decisions and evidence. | dashboard |
| **Sandbox** | What a cook's station may read, write and reach. The kitchen writes it, and no cook relaxes it. | jail, container |
| **[Plans](../jstack/plans.md)** | A kitchen's private records: menus, cards, approvals, the trail, the fault log and evidence. They live in the project's `.plans` folder, apart from the project's code. Once the kitchen is bound, they live in its namespace in a separate private plans checkout. The plans are not the same as a plan. | plans checkout |
| **[Station](../jstack/architecture.md#station-leases)** | The working copy a cook works in, named after its slice. In a bound kitchen it is a Git repository of its own, holding only the history the cook may see. | worktree, workspace, slot |

## Specs and ==approval==

| Say | It means | Don't say |
|---|---|---|
| **[Spec](../README.md)** | A page that says what part of a project must do. Open Coding Tools keeps its specs in `specifications/`. | specification document, requirements doc |
| **[Requirement](../chiperus/spec-to-cards.md#one-requirement-format)** | One rule a spec says must hold. It is written in the spec's `requirements` block with a short ID such as `R-STC-2`, and proved by a named test. | acceptance criterion, REQ |
| **User story** | Why a requirement matters, in the form "As the chef, I want …, so that …". | job story, rationale |
| **Decision** | A recorded choice between options, kept in a `decisions/` folder beside the spec it shapes. | ADR, design note |
| **Decision trail** | The executive chef's record of its decisions, with one row per decision it takes while running the work. A decision with no row did not happen. | log, history |
| **[Outcome approval](../chiperus/authority.md)** | The chef agrees what a requirement should achieve, at a pinned spec revision. A changed requirement needs approving again. | sign-off, spec approval |
| **[Checkout grant](../chiperus/authority.md)** | The chef agrees which locations, branches and actions the work may use. Revoking it stops new writes and landing. | permission, access grant |

## Plans and ==menus==

| Say | It means | Don't say |
|---|---|---|
| **Plan** | What will be built to meet an outcome, and in what order. The idea, however it is written down. | roadmap, strategy |
| **Menu** | How a kitchen writes a plan down: one document holding the cards that deliver one outcome. | epic, plan document |
| **Card** | One result on a menu, with its own checks. | story, ticket, item, task |
| **Milestone** | A card whose check runs the whole path end to end, depending on the cards that must be done first. See [milestones](../chiperus/milestones.md). | checkpoint, phase, deadline |
| **MVP**, **MLP** | The first milestone card, minimum viable product, which proves the work can be done; and the last, minimum lovable product, which its users choose over how they work today. | prototype, beta, v1 |
| **Slice** | One cook's part of a card, built in its own station. A card has one or more. | sub-task, task, assignment |
| **Ideas**, **Ready**, **Doing**, **Review**, **Done** | The five lanes a card or menu moves through. | backlog, to do, in progress |
| **Depends on** | A card names the cards it waits for. Sharing a menu never makes one card wait for another. | prerequisite, link |
| **Stable ID** | A record's ID, such as `MUD001` or `UD-14`, which never changes. Always written after the short title, as in From approved spec to landed software (MUD001). See [stable IDs](../craft/stable-ids.md). | number, key |
| **Blocked** | A card that depends on a card that is not done yet. | waiting, stuck |

## Cooks at ==work==

| Say | It means | Don't say |
|---|---|---|
| **Brief** | The instructions a cook opens with: read `worker.md` first, then its holder name, the bar, the check that proves it, and the only files it may touch. | prompt, ticket |
| **[Lease](../jstack/architecture.md#station-leases)** | jstack's record of which cook holds a station. Only that cook may edit it. | lock, claim |
| **Heartbeat** | The time jstack last answered a cook's lease check, which shows it is still running. | ping, check-in |
| **Live** | A cook whose process is not confirmed stopped, whether it is starting, working or quiet. Every live cook counts against the cook limits. | running, alive |
| **Working** | A live cook that has sent a heartbeat in the last 10 minutes. | running, active |
| **Quiet** | A cook whose process is running but whose heartbeat is over 10 minutes old. It still counts against the cook limits. | idle, stalled |
| **Parked** | A cook the executive chef stopped at a safe point. Its process has stopped, and it still holds its card and station. | paused, suspended |
| **Paused** | A kitchen the chef has switched off. jstack admits no new launch, gate run, review or landing in it. A hand-in already under way still seals, and Chiperus parks every running cook. Its cooks stay parked until the chef switches the kitchen back on. | stopped, disabled |
| **[Drift sign](../chipwarden/README.md#drifting-off-plan)** | A pattern in a kitchen's records showing its executive chef working off its plan, such as a cook on a card that is on no menu. | red flag, smell |
| **[Direction](../chipwarden/architecture.md#directions)** | Chipwarden's word to a kitchen's Chiperus to fix one drift sign. Chiperus answers it working, done or refused. | order, command, instruction |
| **Cook limit** | The most cooks a kitchen may run at once, set by Chipwarden within the machine's limit. | quota, cap |

## Proof and ==landing==

| Say | It means | Don't say |
|---|---|---|
| **Check** | What proves a card's result: a command, a test or a look. It names its input and expected result, and is shown failing on a wrong one. | acceptance criterion, done-when |
| **[Hand-in](../chipolata/managed-hand-in.md)** | A cook's sealed, finished commit for its slice. | plate, submission |
| **[Candidate](../jstack/architecture.md#pin-the-candidate)** | The exact commit under review, fixed at hand-in. A changed commit is a new candidate. | patch, change, PR |
| **Gates** | The automatic checks jstack runs on a clean copy of every candidate: the kitchen's own check and its invariants. | tasting, CI |
| **Verdict** | The reviewing cook's ruling on a candidate once the gates pass: pass, issues or inconclusive. | approval, sign-off, tasting |
| **[Land](../jstack/architecture.md#review-and-land)** | Move the project's main branch to a candidate that passed, on this machine only. | merge, integrate, ship |
| **Receipt** | jstack's record that something happened: a check ran, an approval was given, or a candidate landed. | log, proof |
| **Fault log** | The kitchen's list of faults. jstack writes a row for each fault source in [Detective Chip's table](../detective-chip/architecture.md#reviewing-faults), including each correction the chef records with `/fault`. Detective Chip reviews it. | bug list, backlog |
| **Publish** | Push, tag or release beyond this machine. Only the chef does it. | release, deploy, ship |
