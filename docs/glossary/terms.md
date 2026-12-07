# Glossary terms

The source of the glossary page. One `## Term` per entry, then one-line fields: `Definition` (what
it means now), `Source` (pstack, jstack, kitchen, verification or tools), `Kitchen` (its word in
the kitchen, or `none` when no kitchen word fits) and `Synonyms` (other names for the same thing).

## pstack
- Definition: Lauren Tan's agent skills for Cursor: one router skill, 22 playbooks, 24 principles and the verification skills. jstack is built from it.
- Source: pstack
- Kitchen: Lauren's kitchen
- Synonyms: poteto's stack

## poteto-mode
- Definition: pstack's router skill: matches a task to a playbook, then runs the playbook's steps under the principles.
- Source: pstack
- Kitchen: Aboyeur
- Synonyms: the router

## Playbook
- Definition: The steps for one kind of task, such as bug-fix, feature or autopilot-full, each ending in a reply contract.
- Source: pstack
- Kitchen: Recipe
- Synonyms: recipe

## Principle
- Definition: A rule that changes a choice, such as prove-it-works or subtract-before-you-add; read before it is cited.
- Source: pstack
- Kitchen: Fundamentals
- Synonyms: principle skill

## worker.md
- Definition: The contract every spawned agent reads first: the brief's bar is the whole bar, never ask a person, stop only for irreversible actions.
- Source: pstack
- Kitchen: Kitchen rules
- Synonyms: cooks' contract, worker contract

## Autopilot-full
- Definition: The pstack playbook where each PR has an owner and merges only after an independent swarm has verified it on a green head.
- Source: pstack
- Kitchen: none
- Synonyms: full autopilot

## Autopilot-stack
- Definition: Autopilot-full that stops at verified and green, leaving the merge to the operator.
- Source: pstack
- Kitchen: Hold
- Synonyms:

## Autonomous run
- Definition: The pstack playbook that drives one checkable predicate to done without stopping for a person.
- Source: pstack
- Kitchen: Cook to temp
- Synonyms: autonomous-run

## Swarm
- Definition: Many agents fanned out at once on slices or on the same brief, drained into one report.
- Source: pstack
- Kitchen: Fire
- Synonyms: fan-out, verifier swarm

## Recall
- Definition: Rebuilding recent working context from past transcripts and the shared record before starting work.
- Source: pstack
- Kitchen: Pre-shift
- Synonyms: catch me up

## Ketchup
- Definition: A short catch-up for the person since their last message: pictures first, then the calls waiting on them.
- Source: pstack
- Kitchen: Debrief
- Synonyms: catch-up, morning report

## Decision trail
- Definition: One TSV row per decision the executive chef takes (time, phase, decision, why, evidence, result, slice), one file per piece of work, kept for a reviewer who stepped away.
- Source: pstack
- Kitchen: Log book
- Synonyms: show-me-your-work, trail

## Statechart
- Definition: A Mermaid picture of the states a system moves through. pstack's `statechart` generates one from a TLA+ model; jstack proves the rules behind states with Bend 2 laws instead.
- Source: pstack
- Kitchen: Flow diagram
- Synonyms: state diagram

## Meat proxy
- Definition: A person carrying results between tools and agents by hand. Every kitchen removes this first.
- Source: pstack
- Kitchen: Meat proxy
- Synonyms:

## Trust ladder
- Definition: Each rung is a tool that lets agents prove their own work; the higher the rung, the bigger the work and the more cooks at once.
- Source: pstack
- Kitchen: Trust ladder
- Synonyms:

## Inner loop
- Definition: The loop inside a project: implement, run, check, correct, until the checks pass.
- Source: pstack
- Kitchen: Back of house
- Synonyms:

## Outer loop
- Definition: The loop that brings fresh orders in from chat, email and the tracker and sends each to the right project.
- Source: pstack
- Kitchen: Orders from the floor
- Synonyms:

## Gardener
- Definition: Lauren's word for the person who watches the stream of work, queues the smells and changes the environment so they cannot return. In jstack, Detective Chip.
- Source: pstack
- Kitchen: Detective Chip
- Synonyms: gardening

## jstack
- Definition: Shared files that let one person run a team of coding agents on a repo: the kitchen rules, gates, a small CLI, the executive chef's skill and the kitchen display, copied into each kitchen. Its source of truth is this site.
- Source: jstack
- Kitchen: Operations manual
- Synonyms: the interface

## Michelin kitchen
- Definition: How development happens on one project, built from jstack: its menus, cards, cooks and checks. A project has one kitchen.
- Source: kitchen
- Kitchen: Michelin kitchen
- Synonyms: kitchen

## Agent harness
- Definition: The program that turns a model into one working agent: the loop, its tools and permissions, the rules file, the skills and hooks it loads. Claude Code, Codex, omp and Cursor are agent harnesses.
- Source: jstack
- Kitchen: The cook's kit
- Synonyms: harness, agent CLI, coding agent

## Orchestrator
- Definition: The program that opens many agents, gives each a place to work, wakes one when another is done and shows them all to the chef, whichever agent harness each runs in. Lauren Tan's is Grok Bot; this site's chef uses nodeterm.
- Source: jstack
- Kitchen: none
- Synonyms: agent orchestrator, canvas

## nodeterm
- Definition: The orchestrator this site's chef uses: a canvas of agent sessions in any agent CLI, each in its own worktree, started when the sessions it waits on finish, linked back to the session that opened it, with a board of the work.
- Source: tools
- Kitchen: none
- Synonyms: node terminal

## Grok Bot
- Definition: Lauren Tan's orchestrator: routines a message or a webhook wakes, and the way she launches cloud agents. pstack's make-bot-ui skill builds a page whose buttons wake it.
- Source: pstack
- Kitchen: none
- Synonyms: @Bot

## Chef
- Definition: The person: writes the specs, approves each outcome and its checkout grant once, refines the cards and checks the agents choose, switches kitchens on and off, and publishes. Never writes or approves cards, and never sizes work.
- Source: kitchen
- Kitchen: Chef
- Synonyms: the human, the operator, the developer, the owner

## Spec
- Definition: What the chef writes: a page that says what part of a project must do. The kitchen turns it into menus and cards.
- Source: jstack
- Kitchen: none
- Synonyms: specification, requirements doc

## Menu
- Definition: How a kitchen writes a plan down: one document holding the cards that deliver one outcome. The executive chef writes it; the chef never approves one.
- Source: kitchen
- Kitchen: Menu
- Synonyms: epic, plan document

## Outcome approval
- Definition: The chef agrees what a requirement should achieve, at a pinned spec revision. A changed requirement needs approving again.
- Source: jstack
- Kitchen: none
- Synonyms: sign-off, spec approval

## Checkout grant
- Definition: The chef agrees which locations, branches and actions the work may use. Revoking it stops new writes and landing.
- Source: jstack
- Kitchen: none
- Synonyms: permission, access grant

## Executive chef
- Definition: The terminal coding agent that runs one kitchen, done by Chiperus: turns specs into menus and cards with their checks and size, splits cards into slices, briefs and opens one cook per slice, has the gates and a reviewing cook check every hand-in, and lands what passes on local main. Cooks nothing and reviews nothing itself.
- Source: kitchen
- Kitchen: Executive chef
- Synonyms: coordinator, head of engineering, root agent, Chiperus

## Chiperus
- Definition: The terminal coding agent that does the executive chef's job for one kitchen. It talks only to its own cooks, and takes direction from Chipwarden and the chef.
- Source: jstack
- Kitchen: Executive chef
- Synonyms: 

## Cook
- Definition: A terminal coding agent, done by Chipolata, that cooks one slice at its own station, or reviews a hand-in it didn't write.
- Source: kitchen
- Kitchen: Cook
- Synonyms: worker, subagent

## Station
- Definition: A cook's own worktree, held with a lease, so no two cooks edit the same checkout.
- Source: jstack
- Kitchen: Station
- Synonyms: worktree, workspace, slot

## Lease
- Definition: The record that a cook holds a station, with a heartbeat; the executive chef reclaims it when the cook goes quiet.
- Source: jstack
- Kitchen: Station assignment
- Synonyms: claim

## Slice
- Definition: One independently landable piece of a card, cooked by one cook.
- Source: jstack
- Kitchen: Item
- Synonyms: unit, card slice

## Hand-in
- Definition: A cook's sealed, finished commit for its slice, with a written reply, ready for the gates and review.
- Source: kitchen
- Kitchen: Hand-in
- Synonyms: plate, submission, change, diff, patch

## Card
- Definition: One result on a menu, as one Markdown file on the board (`.plans/<area>/cards/<ID>.md`), its slices inside it. The executive chef writes it into Ideas from the spec, with the checks it chose and a size; the chef sees it and can refine it; it reaches Ready by itself; cooks take it, claim each check with evidence and hand it back for review.
- Source: jstack
- Kitchen: Card
- Synonyms: ticket, order

## Board
- Definition: Every card of a kitchen in five lanes, Ideas, Ready, Doing, Review and Done, kept under `.plans/` and shown as the kitchen display's first screen. A card reaches Ready by itself once its outcome approval and checkout grant hold; the executive chef's changes show in the chef's History with Undo. Done means every check passed. Every change is its own commit.
- Source: jstack
- Kitchen: Board
- Synonyms: kanban

## Brief
- Definition: The written instructions a cook is opened with: first a line to read `worker.md`, then the cook's holder name, the bar, the check that proves it and its files, with the same footer on every brief.
- Source: jstack
- Kitchen: Brief
- Synonyms: prompt

## Chipolata
- Definition: The terminal coding agent that does the cook's job, and jstack's sausage dog, Chip for short. Each of her poses is a kitchen state: sitting, trotting, sniffing, asleep, tail going, ears flat.
- Source: jstack
- Kitchen: Cook
- Synonyms: Chip, sausage dog, dog, mascot

## Land
- Definition: A hand-in's commit reaches main on the chef's machine. The executive chef lands each slice that passed, one at a time. Pushing and releasing stay with the chef.
- Source: jstack
- Kitchen: none
- Synonyms: integrate, merge

## Publish
- Definition: Push, tag or release beyond the chef's machine. Only the chef does it.
- Source: jstack
- Kitchen: none
- Synonyms: release, deploy, ship

## Prep
- Definition: The guided setup that makes a repo into a kitchen: run `../open-coding-tools/jstack/prep/prep` from the repo's root, or add `--plain` for plain text. Not the same as kitchen layout and prep.
- Source: tools
- Kitchen: none
- Synonyms: setup

## Knives
- Definition: Skills, small CLIs and verification tools. Every kitchen's CLI has the same fixed verbs.
- Source: kitchen
- Kitchen: Knives
- Synonyms: tools, skills, CLI

## Kitchen layout and prep
- Definition: The codebase with its types, lint rules and invariants: the narrow path every cook works on.
- Source: kitchen
- Kitchen: Kitchen layout and prep
- Synonyms: mise en place, codebase

## Orders from the floor
- Definition: Bug reports and requests arriving from outside the kitchen: the board, the issue list, chat.
- Source: kitchen
- Kitchen: Orders from the floor
- Synonyms: outer loop

## Gates
- Definition: The automatic checks every hand-in passes on a clean copy before review: the kitchen's own check, the invariants, and any the kitchen adds, such as a simulator or golden renders.
- Source: kitchen
- Kitchen: Gates
- Synonyms: tasting, verification lane, CI

## Verdict
- Definition: A reviewing cook's ruling on a hand-in once the gates pass: pass, issues or inconclusive. Inconclusive is never a pass, and no cook reviews its own work.
- Source: kitchen
- Kitchen: none
- Synonyms: PASS, ISSUES, BLOCKED

## Lane
- Definition: One of the board's five columns a card sits in: Ideas, Ready, Doing, Review or Done.
- Source: jstack
- Kitchen: none
- Synonyms: column

## Check
- Definition: One test of whether a card is done, chosen by the agent with its metric: the command that proves it, or "the chef looks" only when no command can. The chef sees it and can cut or reword it.
- Source: jstack
- Kitchen: none
- Synonyms: acceptance item

## Size
- Definition: The agent's estimate of a card: a range in per cent of the chef's weekly limit, a confidence from 1 to 5, and its reason, logged against the actual. The chef can change it.
- Source: jstack
- Kitchen: none
- Synonyms: estimate

## Hands and eyes
- Definition: The verification skill: launch, drive and observe the real app as a person would.
- Source: kitchen
- Kitchen: Hands and eyes
- Synonyms: verification skill, control skill

## Feature Map
- Definition: A searchable map of every feature: what it is, how a person reaches it, how to drive it, and its traps.
- Source: pstack
- Kitchen: The map
- Synonyms: the map, materialised memory

## Detective Chip
- Definition: The terminal coding agent that investigates finished features and keeps the fault log: it groups faults by cause and files the change that stops the same fault coming back. It never fixes code itself.
- Source: kitchen
- Kitchen: Detective Chip
- Synonyms: sous chef, gardener, investigator

## Fault log
- Definition: Detective Chip's list of faults: anything the chef corrected, the gates or a reviewing cook caught, or a cook had to work out again.
- Source: jstack
- Kitchen: Waste log
- Synonyms: agent failures, faults

## Change the kitchen
- Definition: Fix a repeated fault in the highest place it fits: architecture, then a lint rule or test, then a hook or script, then a skill line.
- Source: kitchen
- Kitchen: Corrective action
- Synonyms: change the bed, encode the lesson

## Restaurant group
- Definition: Several kitchens at once, each with its own executive chef, all built from jstack and all watched by Chipwarden.
- Source: kitchen
- Kitchen: Restaurant group
- Synonyms: 

## Chipwarden
- Definition: The terminal coding agent that does the outer-loop supervisor's job: it reads every kitchen's records, decides which needs attention first, and tells each kitchen's executive chef what to do next. It talks only to executive chefs, never to a cook.
- Source: kitchen
- Kitchen: none
- Synonyms: outer-loop supervisor

## Kitchen display
- Definition: The local page, on 127.0.0.1, where the chef sees a kitchen: the board first, then the cooks, verdicts, the decision trail, faults, git and invariants. It reads the kitchen's own records, so agents see the same data.
- Source: jstack
- Kitchen: KDS (kitchen display system)
- Synonyms: dashboard, dev dashboard, KDS, the chef's view

## Module
- Definition: One screen of the kitchen display (board, cooks, trail, faults...) with its own sources, derive function and view.
- Source: jstack
- Kitchen: Screen
- Synonyms: tab

## Line check
- Definition: The executive chef's check on every event and at least every 30 minutes: each cook judged by its side effects, a stuck cook replaced.
- Source: jstack
- Kitchen: Line check
- Synonyms: round, root audit, half-hourly round

## Status-claim gate
- Definition: A gate that refuses a reply stating run, queue or push state unless a command run this turn backs it.
- Source: jstack
- Kitchen: Probe check
- Synonyms: read the logs rule

## Sign-off list
- Definition: The irreversible actions a kitchen leaves to the chef: release, deploy, paid routes, deleting data.
- Source: jstack
- Kitchen: Sign-off
- Synonyms: stop list, pause list, operator gates

## kitchen.config
- Definition: A kitchen's paths, stations, gates, gate map and budgets, read by every script.
- Source: jstack
- Kitchen: Setup sheet
- Synonyms:

## doctor
- Definition: A kitchen's own knife, not one of jstack's commands: says whether this machine and toolchain are ready, and whether telemetry is off.
- Source: jstack
- Kitchen: Opening checklist
- Synonyms:

## ci-status
- Definition: A kitchen's own knife, not one of jstack's commands: reports runs, queue and failures, local results first, GitHub only with ETag reads and a poll budget.
- Source: jstack
- Kitchen: All day
- Synonyms: queue status

## Handover
- Definition: A short, task-only file for the next agent, copied to the clipboard.
- Source: jstack
- Kitchen: Shift handover
- Synonyms: handoff, handover prompt

## mstack
- Definition: An example kitchen for an iPad CAD app: stations, a Mac pool for CI, a merge queue and the most refined dashboard.
- Source: examples
- Kitchen: Flagship
- Synonyms: makersketch-stack

## psstack
- Definition: An example kitchen for an audio plugin studio, built from jstack almost whole; its local Mac is the CI.
- Source: examples
- Kitchen: Sister restaurant
- Synonyms: plugin-studio-stack

## Invariant
- Definition: A rule a part of the app must always keep: a Requirement ID with one test, and a Bend 2 law for its pure decision rule.
- Source: verification
- Kitchen: Critical control point
- Synonyms: requirement

## Bend 2
- Definition: jstack's one formal tool: a language whose laws are types a proof must inhabit; `bend <file> --verdict` checks every proof.
- Source: verification
- Kitchen: none
- Synonyms: Bend

## Law
- Definition: A pure decision rule stated in Bend 2 and proved, linked from its requirement with `Proved: <file>!<law>`; never weakened to pass.
- Source: verification
- Kitchen: Critical limit
- Synonyms: Proved

## Conformance test
- Definition: A test that runs a law's cases through the real code, so the Bend model and the code cannot drift.
- Source: verification
- Kitchen: Calibration
- Synonyms:

## TLA+
- Definition: A language for modelling how a system moves between states; TLC, its checker, runs on Java. pstack's `statechart` draws from it; jstack uses Bend 2 instead.
- Source: pstack
- Kitchen: none
- Synonyms: TLC

## Pele
- Definition: The Mermaid renderer pstack's statechart uses; draws every diagram on this site as SVG at build time.
- Source: tools
- Kitchen: none
- Synonyms:

## omp
- Definition: The coding-agent runtime the kitchens run in, alongside Claude Code; the omp bridge runs Claude Code's hooks under it.
- Source: tools
- Kitchen: none
- Synonyms: oh-my-pi

## Merge queue
- Definition: The local queue that tests landing changes together and moves main; mstack's way a hand-in reaches main.
- Source: tools
- Kitchen: none
- Synonyms: 

## Self-hosted runner
- Definition: A machine of the kitchen's own registered with GitHub Actions, so CI costs nothing from the included allowance.
- Source: tools
- Kitchen: In-house
- Synonyms: pool Mac, the pool

## Sandbox
- Definition: The walls of a cook's station: what it may read, write and reach on the network, written by the kitchen and never relaxed by a cook.
- Source: jstack
- Kitchen: Segregation
- Synonyms: sandbox rules

## Build pool
- Definition: The kitchen's own machines, registered as self-hosted runners, where heavy builds and device builds run instead of the cloud.
- Source: jstack
- Kitchen: Commissary
- Synonyms: Mac pool, build server, local CI

## Cloud agent
- Definition: An agent on a hosted computer of its own: pstack's route to more cooks, a paid route in jstack until the chef approves a cost.
- Source: pstack
- Kitchen: Agency cook
- Synonyms: cloud worker

## Remote CI
- Definition: A hosted workflow run, worth it only when it proves what local checks cannot: another OS, a clean machine, a public record.
- Source: tools
- Kitchen: Third-party audit
- Synonyms: GitHub Actions, hosted CI

## Pull request
- Definition: The forge's record of a change. One of three routes a hand-in takes to main; the others are a local merge and a local merge queue.
- Source: tools
- Kitchen: none
- Synonyms: PR
