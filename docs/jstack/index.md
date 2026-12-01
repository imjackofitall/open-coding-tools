---
title: jstack
nav: Overview
summary: jstack is a set of shared files that lets one person run a team of AI coding agents on their own repo. A coordinator agent splits the work, worker agents each build one piece in their own copy of the repo, other agents check every piece, and nothing leaves your machine without you.
order: 0
dog: false
---

jstack is a set of shared files that lets one person run a team of AI coding agents on their own repo. You say what you want. A coordinator agent splits it into pieces, worker agents each build one piece in their own copy of the repo, and other agents check every piece before it reaches your main branch. Nothing is pushed or released without you.

It is for a developer working alone or nearly alone, who wants many agents working at once without babysitting each one. You copy jstack's files into your repo: rules every agent reads first, gates that refuse risky actions, a small command line tool, the coordinator's instructions, and a local dashboard. These pages define those parts, so any repo can build the same thing. Why I built it is on [About me, and why this exists](/about/).

**To try it,** jump to [Start on your repo](#start-on-your-repo). Nothing on this page needs you to act.

jstack sits on top of the tools you already use, and is neither of them. An agent harness, such as Claude Code, Codex or omp, turns a model into one working agent. An orchestrator, such as nodeterm, opens many agents and shows them to you. jstack works with any of either: [Orchestrator and agent harness](/jstack/orchestrator/).

The words come from a restaurant kitchen, by way of Lauren Tan's [pstack](/pstack/), which jstack is built from. You are the chef. The coordinator agent is the executive chef. The worker agents are cooks.

{% drawing "../jstack/mascot/svg/sitting.svg", "Chipolata, the kitchen's sausage dog, waits under the pass: the counter where cooks hand in their finished work." %}

## The kitchen at a glance

You and a board of cards, first. A card is one piece of work you want done, written as a Markdown file. The board shows every card in one of five lanes: Ideas, Ready, Doing, Review and Done.

{% drawing "drawings/jstack/kitchen-map.svg", "", 1 %}

Then the agents. The executive chef proposes cards into Ideas. You refine them, approve them and move them to Ready. A Ready card is an order: the executive chef splits it into slices, pieces that can each land on main on their own, and gives each slice to one cook.

{% drawing "drawings/jstack/kitchen-map.svg", "", 2 %}

Then what keeps it honest. Every finished slice goes through verification lanes: checks run by agents that did not write it. Their verdicts show on the board. What goes wrong goes to the sous chef, the role that changes the kitchen so the same fault can't come back: [The sous chef](/jstack/sous-chef/).

{% drawing "drawings/jstack/kitchen-map.svg", "", 3 %}

## How a piece of work moves

One card holds one piece of work, with its slices inside it. You write its words and its acceptance items, the checks that say it's done. When you move it to Ready, the executive chef takes it as an order.

The executive chef writes a brief for each slice: the instructions a cook is opened with. Its first line is "read `worker.md`", the kitchen rules. Then it opens one cook per slice, each at a station: the cook's own git worktree at `.stations/<slice>`, on the branch `slice/<slice>`. A lease marks the station as that cook's, and the cook checks it still holds the lease before each edit. If a cook goes quiet, the executive chef takes the lease back and opens a fresh cook at the same station, so two cooks never edit the same files.

{% drawing "drawings/jstack/pass.svg", "", 1 %}

A cook's finished slice is a plate: its commits at the station, and a written reply saying what changed and how it was checked. The cook hands it in at the pass. Then the plate goes through the verification lanes: the gates, the app's invariants, live use of the running app, and a review. Each lane is run by an agent that did not cook the plate, and answers PASS, ISSUES or BLOCKED.

{% drawing "drawings/jstack/pass.svg", "", 2 %}

A plate that passes every lane lands: the executive chef moves its commits onto your local main, one slice at a time. The cooks claim the card's acceptance items with evidence and hand the card back to you in Review. You mark it Done. Pushing and releasing stay with you.

{% drawing "drawings/jstack/pass.svg", "", 3 %}

The executive chef writes one row in the decision trail for every decision it takes: the time, the phase, the decision, why, the evidence, the result and the slice, one TSV file per order. A decision with no row didn't happen, so you can step away and read what it did when you're back.

## Who decides what

The executive chef lands verified slices on the local main; pushing, releasing and marking a card Done are yours. The rule underneath: an agent makes any choice that can be undone, says what it chose and why, and never stops to ask. Anything that can't be undone, or that sets what the work is for, waits for you.

{% drawing "drawings/jstack/who-decides.svg" %}

## What you copy into your repo

jstack is copied, not linked. Its parts land in two folders of your repo, `kitchen/` and `dashboard/`:

- **The kitchen rules,** `worker.md`: what every cook reads before anything else. Beside it, `craft.md`: how good code and writing look, for agents and people alike.
- **The executive chef's skill** and ten playbooks: its loop, and the steps for resuming, integrating, releasing, pausing and tidying up.
- **Gates.** Hooks in `hooks/` refuse an agent's risky action before it runs: a write outside the repo, a delete, an in-place edit, a paid run, a new telemetry package, or a reply that claims a state no command showed. Git's gates in `git-hooks/` check every commit, whoever makes it.
- **A small command line tool,** `jstack.ts`, with five verbs: `sync` copies jstack in, `check` refuses a copied file edited in place, `hooks` wires the gates, `card` is the agents' side of the board, and `station` makes, leases, lands and removes stations. Every other command a kitchen uses is its own.
- **The decision trail** tool, and the checks for cards and invariants.
- **The kitchen display:** a dashboard on your own machine, at `127.0.0.1`. Its first screen is the board. Beside it are the cooks, the lanes' verdicts, the trail and the faults, each a module that reads the kitchen's own records. You and the agents see the same data: [The kitchen display](/jstack/dashboard/).

`sync` records a hash of each copied file, and `check` refuses any copy that no longer matches. A fix to a shared part goes into jstack first, then every kitchen syncs it. That's how what one kitchen learns reaches every other:

{% drawing "drawings/jstack/group.svg" %}

## Start on your repo

You need macOS, Node 24 or later, and a checkout of this repo, open-coding-tools, beside your own.

1. From your repo's root, run `../open-coding-tools/prep/prep`. Prep is a guided setup. It copies jstack in, makes the board with a first card, wires the gates, builds and starts the display, and commits what it wrote. Add `--plain` for plain text and a screen reader.
2. Open the board, write your first real card, and move it to Ready.
3. Open an agent with the executive chef's skill, `kitchen/executive-chef/SKILL.md`, and give it that card as its order.

To do the same steps by hand, one command at a time, see [Building a kitchen](/jstack/adopting/).

## The words

Each is explained where it's first used above. Here they are in one place. The [glossary](/glossary/) has the rest.

| Word | Plain meaning |
|---|---|
| chef | you, the person: you set what to build, write and approve cards, mark them Ready and Done, and sign off |
| executive chef | the coordinator agent: splits an order into slices, briefs and opens one cook per slice, runs the lanes, lands what passes; writes no code |
| cook | a worker agent that builds one slice at its own station, following `worker.md` |
| order | what you asked for, stated as a check that's true when it's done; a Ready card is an order |
| slice | one piece of an order that can land on main on its own, built by one cook |
| card | one Markdown file on the board, under `.plans/`; you write its words and acceptance items, agents take it, claim items with evidence and hand it back |
| station | a cook's own git worktree, `.stations/<slice>` on branch `slice/<slice>`, held by a lease the cook checks before each edit |
| plate | a cook's finished slice: its commits at the station and its written reply, ready for the verification lanes |
| lane | a verification lane: one check every plate passes, run by an agent that didn't cook it; answers PASS, ISSUES or BLOCKED. The board's five columns are lanes too |
| trail | the decision trail: one row per decision the executive chef takes, one TSV file per order |

## The pages

In reading order. Each page's Next button follows it.

**Understand it**

| Page | What it holds |
|---|---|
| [How work moves](/jstack/executive-chef/) | a piece of work from your order to main: the loop, the cooks, the lanes, a quiet cook |
| [The board](/jstack/board/) | cards: who writes what, the five lanes, the card verbs |
| [Start on your repo](/jstack/adopting/) | Prep, or the same steps by hand; then your first card and order |
| [The kitchen display](/jstack/dashboard/) | the dashboard: what it shows and how agents read it |
| [The sous chef](/jstack/sous-chef/) | how the kitchen learns: the fault log, the order for changing the kitchen, the trust ladder |

**Around it**

| Page | What it holds |
|---|---|
| [jstack and your kitchen](/jstack/kitchen/) | what is copied into your repo, why a copy is never edited in place, how fixes reach every kitchen |
| [Orchestrator and agent harness](/jstack/orchestrator/) | the two programs under every kitchen, what jstack asks of each, and phone pushes |
| [Where cooking happens](/jstack/where-to-cook/) | sandboxes, your own build machines, when to use the cloud, how a plate reaches main |

**Reference and house style**

| Page | What it holds |
|---|---|
| [The interface](/jstack/interface/) | every part a kitchen provides: layout and prep, tools, the kitchen rules, gates, budgets |
| [Decision: formal tool](/jstack/decisions/formal-tool/) | why Bend 2 is the one formal tool, how it installs, and who reads a law |
| [Drawing rules](/jstack/diagrams/) | house style: the rules for drawing state, and how this site draws |
| [Prep's artist brief](/jstack/prep-brief/) | house style: the look and voice Prep's screens are reviewed against |
