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
- Definition: One TSV row per decision the executive chef takes (time, phase, decision, why, evidence, result, slice), one file per order, kept for a reviewer who stepped away.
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
- Definition: Each rung is a tool that lets agents prove their own work; the higher the rung, the bigger the order and the more cooks at once.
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
- Definition: Lauren's word for the person who watches the stream of work, queues the smells and changes the environment so they cannot return. jstack's sous chef.
- Source: pstack
- Kitchen: Sous chef
- Synonyms: gardening

## jstack
- Definition: Shared files that let one person run a team of coding agents on a repo: the kitchen rules, gates, a small CLI, the executive chef's skill and the kitchen display, copied into each kitchen. Its source of truth is this site.
- Source: jstack
- Kitchen: Operations manual
- Synonyms: the interface

## Michelin kitchen
- Definition: One repo's kitchen, built from jstack. It runs on an orchestrator and agent harnesses, and is neither.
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
- Definition: The person: says what to build, approves the cards and checks the executive chef proposes (accepted words are his), sets priority, marks cards Done, and signs off releases. Never sizes work.
- Source: kitchen
- Kitchen: Chef
- Synonyms: the human, the operator, the developer

## Executive chef
- Definition: The coordinator agent: proposes cards with their checks and size, splits an order into slices, briefs and opens one cook per slice, runs the tastings, and lands and pushes what passes. Cooks nothing itself.
- Source: kitchen
- Kitchen: Executive chef
- Synonyms: coordinator, head of engineering, root agent

## Cook
- Definition: A worker agent that cooks one slice at its own station.
- Source: kitchen
- Kitchen: Cook
- Synonyms: worker, subagent, owner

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

## Order
- Definition: What the chef asked for, stated as a checkable predicate before any cooking starts. A Ready card is an order, which the executive chef splits into slices.
- Source: kitchen
- Kitchen: Order
- Synonyms: task, exit condition

## Slice
- Definition: One independently landable piece of an order, cooked by one cook.
- Source: jstack
- Kitchen: Item
- Synonyms: unit, card slice

## Plate
- Definition: A cook's finished slice, committed at its station with a text report, ready for its tastings.
- Source: kitchen
- Kitchen: Plate
- Synonyms: change, diff, patch

## Card
- Definition: One piece of work as one Markdown file on the board (`.plans/<area>/cards/<ID>.md`), its slices inside it. The executive chef proposes it into Ideas with five researched checks and a size; the chef approves, rejects or edits each check and approves the card into Ready, and accepted words are his; agents take it, claim each item with evidence and hand it back for review.
- Source: jstack
- Kitchen: Card
- Synonyms: ticket

## Board
- Definition: Every card of a kitchen in five lanes, Ideas, Ready, Doing, Review and Done, kept under `.plans/` and shown as the kitchen display's first screen. The chef approves a card into Ready; the executive chef can move one there too once its checks are complete, and that move shows in the chef's History with Undo. Done means every check passed. Every change is its own commit.
- Source: jstack
- Kitchen: Board
- Synonyms: kanban

## Brief
- Definition: The written instructions a cook is opened with: first a line to read `worker.md`, then the cook's holder name, the bar, its files and its tastings, with the same footer on every brief.
- Source: jstack
- Kitchen: Brief
- Synonyms: prompt

## The pass
- Definition: Where a cook hands in its plate: the cook's signal that its slice is done, so the executive chef can send it to its tastings.
- Source: kitchen
- Kitchen: The pass
- Synonyms: pass event, handing in

## Chipolata
- Definition: jstack's sausage dog, who lives under the pass. Each pose is a kitchen state: sitting, trotting, sniffing, asleep, tail going, ears flat.
- Source: jstack
- Kitchen: none
- Synonyms: sausage dog, dog, mascot

## Land
- Definition: A plate's commits reach main. The executive chef lands each passed slice on local main, one at a time, and pushes main; releasing stays with the chef.
- Source: jstack
- Kitchen: none
- Synonyms: integrate, merge

## Retire
- Definition: A cook finishing its shift and ending. A cook that retires without handing in its plate is the case the kitchen watches for.
- Source: kitchen
- Kitchen: Retire
- Synonyms: finish, end

## Prep
- Definition: The guided setup that makes a repo into a kitchen: run `../open-coding-tools/prep/prep` from the repo's root, or add `--plain` for plain text. Not the same as kitchen layout and prep.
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

## Tasting
- Definition: One check every plate passes before it lands, run by an agent that did not cook it: gates, invariants, live, review, and the kitchen's own. Answers PASS, ISSUES or BLOCKED. The chef also tastes a sample of landed plates. The skill and the trail still call a tasting a lane.
- Source: kitchen
- Kitchen: Tasting
- Synonyms: verification lane, verifier, sampling, expo

## Lane
- Definition: One of the board's five columns a card sits in: Ideas, Ready, Doing, Review or Done.
- Source: jstack
- Kitchen: none
- Synonyms: column

## Check
- Definition: One test of whether a card is done, researched by the agent with its metric: the command that proves it, or "the chef looks" only when no command can. The chef approves, rejects or edits it.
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

## Sous chef
- Definition: The role that keeps the fault log, groups faults by cause and changes the kitchen so the same fault cannot come back.
- Source: kitchen
- Kitchen: Sous chef
- Synonyms: gardener

## Fault log
- Definition: The sous chef's queue of faults: anything the chef corrected, a tasting caught, or a cook had to rediscover.
- Source: jstack
- Kitchen: Waste log
- Synonyms: agent failures, faults

## Change the kitchen
- Definition: Fix a repeated fault in the highest place it fits: architecture, then a lint rule or test, then a hook or script, then a skill line.
- Source: kitchen
- Kitchen: Corrective action
- Synonyms: change the bed, encode the lesson

## Restaurant group
- Definition: Several kitchens at once, each with its own executive chef, all built from jstack.
- Source: kitchen
- Kitchen: Restaurant group
- Synonyms:

## Kitchen display
- Definition: The local page, on 127.0.0.1, where the chef sees a kitchen: the board first, then the cooks, tasting verdicts, the decision trail, faults, git and invariants. It reads the kitchen's own records, so agents see the same data.
- Source: jstack
- Kitchen: KDS (kitchen display system)
- Synonyms: dashboard, dev dashboard, KDS, the chef's view

## Module
- Definition: One screen of the kitchen display (board, cooks, trail, faults...) with its own sources, derive function and view.
- Source: jstack
- Kitchen: Screen
- Synonyms: tab

## Line check
- Definition: The executive chef's check every 30 to 60 minutes: each cook judged by its side effects, a stuck cook replaced.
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
- Definition: A kitchen's paths, stations, tastings, gate map and budgets, read by every script.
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
- Definition: The local queue that tests landing changes together and moves main; mstack's way a plate reaches main.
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
- Definition: The forge's record of a change. One of three routes a plate takes to main; the others are a local merge and a local merge queue.
- Source: tools
- Kitchen: none
- Synonyms: PR
