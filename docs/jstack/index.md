---
title: jstack
nav: Overview
summary: jstack is a set of shared files that lets one person run a team of AI coding agents on their own repo. A coordinator agent proposes the work and splits it, worker agents each build one piece in their own copy of the repo, other agents check every piece, and releases wait for you.
order: 0
dog: false
---

jstack is a set of shared files that lets one person run a team of AI coding agents on their own repo. It is built from Lauren Tan's [pstack](/pstack/), and borrows its restaurant kitchen words. You say what you want. A coordinator agent proposes it as cards for you to approve, then splits each approved card into pieces. Worker agents each build one piece in their own copy of the repo, and other agents check every piece before it reaches your main branch. The coordinator lands and pushes what passes. Releases, deploys and anything else on your sign-off list wait for you.

It is for a developer working alone or nearly alone, who wants many agents working at once without babysitting each one. You copy jstack's files into your repo: rules every agent reads first, gates that refuse risky actions, a small command line tool, the coordinator's instructions, and a local dashboard. These pages define those parts, so any repo can build the same thing. Why I built it is on [About me, and why this exists](/about/).

**To try it,** jump to [Start on your repo](#start-on-your-repo). Nothing on this page needs you to act.

jstack sits on top of the tools you already use, and is neither of them. An agent harness, such as Claude Code, Codex or omp, turns a model into one working agent. An orchestrator, such as nodeterm, opens many agents and shows them to you. jstack works with any of either: [Orchestrator and agent harness](/jstack/orchestrator/).

In those kitchen words, you are the chef. The coordinator agent is the executive chef. The worker agents are cooks.

{% drawing "../jstack/mascot/svg/sitting.svg", "Chipolata, the kitchen's sausage dog, waits under the pass: the counter where cooks hand in their finished work." %}

## The kitchen at a glance

You and a board of cards, first. A card is one piece of work, written as a Markdown file. The board shows every card in one of five lanes: Ideas, Ready, Doing, Review and Done. On these pages a lane is always one of those five.

{% drawing "drawings/jstack/kitchen-map.svg", "", 1 %}

Then the agents. The executive chef proposes cards into Ideas, each with five checks it researched. You refine them and approve them, which moves them to Ready. A Ready card is an order: the executive chef splits it into slices, pieces that can each land on main on their own, and gives each slice to one cook.

{% drawing "drawings/jstack/kitchen-map.svg", "", 2 %}

Then what keeps it honest. Every finished slice is tasted before it lands: checked by agents that did not write it. Each of those checks is a tasting. Their verdicts show on the board. What goes wrong goes to the sous chef, the role that changes the kitchen so the same fault can't come back: [The sous chef](/jstack/sous-chef/).

{% drawing "drawings/jstack/kitchen-map.svg", "", 3 %}

## How a piece of work moves

One card holds one piece of work, with its slices inside it. The executive chef proposes it into Ideas: its words, its slices, a priority, a size and five researched checks. Each check carries its metric: the command that proves it, or "the chef looks" only when no command can. You approve, reject or edit each check in place, and refine the card's words or approve it as it stands. Approve moves it to Ready, once at least one check is accepted. Accepted words are yours, and accepted checks become the card's acceptance items, the checks that say it's done.

You never size work. The size is the agent's estimate: a range in per cent of your weekly limit, a confidence from 1 to 5, and its reason. You can change it. Priority runs from P0 to P3, and the board sorts by it: the executive chef may suggest one, and you set it. When a card is Ready, the executive chef takes it as an order.

The executive chef writes a brief for each slice: the instructions a cook is opened with. Its first line is "read `worker.md`", the kitchen rules. Then it opens one cook per slice, each at a station: the cook's own git worktree at `.stations/<slice>`, on the branch `slice/<slice>`. A lease marks the station as that cook's, and the cook checks it still holds the lease before each edit. If a cook goes quiet, the executive chef takes the lease back and opens a fresh cook at the same station, so two cooks never edit the same files.

{% drawing "drawings/jstack/pass.svg", "", 1 %}

A cook's finished slice is a plate: its commits at the station, and a written reply saying what changed and how it was checked. The cook hands it in at the pass, and its shift is over: it retires. A cook never dies. One that retires without handing in its plate is the fault the executive chef watches for. Then the plate goes through its tastings: the gates, the app's invariants, live use of the running app, and a review. Each tasting is run by an agent that did not cook the plate, and answers PASS, ISSUES or BLOCKED.

{% drawing "drawings/jstack/pass.svg", "", 2 %}

A plate that passes every tasting lands: the executive chef moves its commits onto main, one slice at a time, and pushes main. The cooks claim the card's acceptance items with evidence and hand the card back to you in Review. You mark it Done. Releases and deploys stay with you.

{% drawing "drawings/jstack/pass.svg", "", 3 %}

The executive chef writes one row in the decision trail for every decision it takes: the time, the phase, the decision, why, the evidence, the result and the slice, one TSV file per order. A decision with no row didn't happen, so you can step away and read what it did when you're back.

## Who decides what

The executive chef lands passed plates on main and pushes it: in this kitchen, agents commit straight to main and push. Releases, deploys, anything that costs money and everything else on your sign-off list wait for you, and so does marking a card Done. The rule underneath: an agent makes any choice that can be undone, says what it chose and why, and never stops to ask. Anything that can't be undone, or that sets what the work is for, waits for you.

{% drawing "drawings/jstack/who-decides.svg" %}

When the executive chef does need you, it asks one question at a time, with at least three researched options, its preference first but not pre-selected, and always "Something else", where you write your own answer. It never nags, and never reminds you of a question you haven't answered. Your phone buzzes only when you're needed: cooks never notify you, and the executive chef only for a question, a sign-off, or an order done or blocked.

Each executive chef runs its own kitchen: one repo, its board, its stations and its trail. Toward another kitchen it only says what landed in jstack and why. What that means there is that kitchen's chef's call.

## What you copy into your repo

jstack is copied, not linked. Its parts land in two folders of your repo, `kitchen/` and `dashboard/`:

- **The kitchen rules,** `worker.md`: what every cook reads before anything else. Beside it, `craft.md`: how good code and writing look, for agents and people alike.
- **The executive chef's skill** and ten playbooks: its loop, and the steps for resuming, integrating, releasing, pausing and tidying up.
- **Gates.** Hooks in `hooks/` refuse an agent's risky action before it runs: a write outside the repo, a delete, an in-place edit, a paid run, a new telemetry package, or a reply that claims a state no command showed. Git's gates in `git-hooks/` check every commit, whoever makes it.
- **A small command line tool,** `jstack.ts`, with the nine commands in the table below. Every other command a kitchen uses is its own.
- **The decision trail** tool, and the checks for cards and invariants.
- **The kitchen display:** a dashboard on your own machine, at `127.0.0.1`. Its first screen is the board. Beside it are the cooks, the tastings' verdicts, the trail and the faults, each a module that reads the kitchen's own records. You and the agents see the same data: [The kitchen display](/jstack/dashboard/).

| Command | What it does |
|---|---|
| `sync` | copies jstack's shared parts into your repo's `kitchen/` and `dashboard/` folders |
| `check` | refuses a copied file edited in place |
| `hooks` | wires the gates into Claude Code's settings, or git's gates into git |
| `card` | the agents' side of the board: list, show, propose, take, claim, suggest, review and log |
| `station` | makes a cook's station, checks and beats its lease, takes it back from a quiet cook, lands it on main and removes it |
| `canvas` | tidies every cook's window on the orchestrator's canvas into its area |
| `commit` | learns how your repo writes commits, plans your uncommitted changes as logical commits, and makes them |
| `integrate` | lands a passed plate: merges main in, tests it, lands it, pushes main, closes the retired cook's window and removes its station |
| `line-check` | every station in one table: its cook, commits, uncommitted files, to-dos and spend, flagging quiet and retired cooks |

`sync` records a hash of each copied file, and `check` refuses any copy that no longer matches. A fix to a shared part goes into jstack first, then every kitchen syncs it. That's how what one kitchen learns reaches every other:

{% drawing "drawings/jstack/group.svg" %}

## Start on your repo

You need macOS, Node 24 or later, and a checkout of this repo, open-coding-tools, beside your own.

1. From your repo's root, run `../open-coding-tools/prep/prep`. Prep is a guided setup. It copies jstack in (`jstack.ts sync`, then `check`), makes the board with a first card, wires the gates for Claude Code and for git (`jstack.ts hooks`), builds and starts the display (`dash init`, `dash install`, `dash start`), and commits what it wrote. Add `--plain` for plain text and a screen reader.
2. Open an agent with the executive chef's skill, `kitchen/executive-chef/SKILL.md`, and tell it what you want. It proposes cards into Ideas, each with five checks and a size.
3. Open the board. Approve, reject or edit each check, then approve the card: it moves to Ready, and the executive chef takes it as its order.

To do the same steps by hand, one command at a time, see [Building a kitchen](/jstack/adopting/).

## The words

Each is explained where it's first used above. Here they are in one place. The [glossary](/glossary/) has the rest.

| Word | Plain meaning |
|---|---|
| chef | you, the person: you say what to build, approve the cards the executive chef proposes, set priority, mark cards Done, and sign off releases |
| executive chef | the coordinator agent: proposes cards, splits an order into slices, briefs and opens one cook per slice, runs the tastings, lands and pushes what passes; writes no code |
| cook | a worker agent that builds one slice at its own station, following `worker.md`, and retires when its shift ends |
| order | what you asked for, stated as a check that's true when it's done; a Ready card is an order |
| slice | one piece of an order that can land on main on its own, built by one cook |
| card | one Markdown file on the board, under `.plans/`; the executive chef proposes it, you approve it and its words become yours, agents take it, claim its checks with evidence and hand it back |
| check | one test of whether a card is done, researched by the agent with its metric; you approve, reject or edit it |
| size | the agent's estimate of a card: a range in per cent of your weekly limit, a confidence from 1 to 5, and its reason; you can change it |
| lane | one of the board's five columns: Ideas, Ready, Doing, Review and Done |
| station | a cook's own git worktree, `.stations/<slice>` on branch `slice/<slice>`, held by a lease the cook checks before each edit |
| plate | a cook's finished slice: its commits at the station and its written reply, ready for its tastings |
| tasting | one check every plate passes before it lands, run by an agent that didn't cook it; answers PASS, ISSUES or BLOCKED |
| trail | the decision trail: one row per decision the executive chef takes, one TSV file per order |

## The pages

In reading order. Each page's Next button follows it.

**Understand it**

| Page | What it holds |
|---|---|
| [How work moves](/jstack/executive-chef/) | a piece of work from your order to main: the loop, the cooks, the tastings, a quiet cook |
| [The board](/jstack/board/) | cards: who proposes and approves what, checks and size, the five lanes, the card verbs |
| [Start on your repo](/jstack/adopting/) | Prep, or the same steps by hand; then your first card and order |
| [The kitchen display](/jstack/dashboard/) | the dashboard: what it shows and how agents read it |
| [The sous chef](/jstack/sous-chef/) | how the kitchen learns: the fault log, the order for changing the kitchen, the trust ladder |

**Around it**

| Page | What it holds |
|---|---|
| [jstack and your kitchen](/jstack/kitchen/) | what is copied into your repo, why a copy is never edited in place, how fixes reach every kitchen |
| [Orchestrator and agent harness](/jstack/orchestrator/) | the two programs under every kitchen, what jstack asks of each, and when your phone buzzes |
| [Where cooking happens](/jstack/where-to-cook/) | sandboxes, your own build machines, when to use the cloud, how a plate reaches main |

**Reference and house style**

| Page | What it holds |
|---|---|
| [The interface](/jstack/interface/) | every part a kitchen provides: layout and prep, tools, the kitchen rules, gates, budgets |
| [Decision: formal tool](/jstack/decisions/formal-tool/) | why Bend 2 is the one formal tool, how it installs, and who reads a law |
| [Drawing rules](/jstack/diagrams/) | house style: the rules for drawing state, and how this site draws |
| [Prep's artist brief](/jstack/prep-brief/) | house style: the look and voice Prep's screens are reviewed against |
