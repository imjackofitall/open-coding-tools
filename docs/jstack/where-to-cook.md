---
title: Where cooking happens
summary: Where a kitchen's checks and worker agents run, given your money, machines and team. Every station is sandboxed; heavy builds run on your own machines; the cloud is for what your machines cannot do; a plate reaches main by the kitchen's own route; CI runs locally first; and the budgets every kitchen keeps.
order: 1.5
---

This page says where a kitchen's work runs: the worker agents (cooks), the checks on their work, and the builds. The headline: everything runs on your own machines first, and the cloud only does what they can't, at a cost you know before the run. Nothing here needs you to act.

These are the defaults I use: one developer, Apple hardware, private repos, nothing paid beyond GitHub Pro. Change them for your own kitchen; keep the questions.

## The order of preference

{% drawing "drawings/jstack/where-to-cook.svg" %}

A check moves down only when the place above it cannot run it.

## Sandboxing: the station's walls

Every cook works inside a sandbox scoped to its station. The sandbox is a gate, so the kitchen writes it, and no cook relaxes it.

| The sandbox allows | The sandbox denies |
|---|---|
| reading and writing the cook's own station, including that station's git metadata (`.git/worktrees/<station>`, its index and lock files) | the home folder, other stations, and the main checkout's working tree |
| the toolchain's caches (package managers, compiler and simulator caches) | secrets: `.env*` other than examples, SSH keys, cloud credentials |
| network to the package registries and GitHub | every other host, and every analytics or telemetry endpoint |
| the kitchen's own commands, run by their full path, outside the sandbox when they need to be | editing gate files (hooks, settings, the sandbox rules) from inside a session |

Rules from my sessions:

1. **A command covers what the sandbox blocks.** Staging new files, starting a station and repairing main each got blocked by the sandbox and needed me. A kitchen gives each its own command, allowed by full path, rather than widening the sandbox: jstack's `station new`, and commands one kitchen wrote for itself, such as `ship --add` and `sync --repair`.
2. **A refusal is a boundary.** A cook that hits one uses the documented route; it never works around it through another shell, interpreter or tool.
3. **Paths are written out.** No `$VAR`, `~` or relative path in a command that reads, writes or deletes: the sandbox and the safety checks judge what they can read.
4. **Every runtime runs the same walls.** Claude Code's sandbox and hooks, and omp through its hook bridge. A session without the bridge stops at start.
5. **Isolation for subagents is the kitchen's station, not the runtime's own worktree feature.** A runtime that makes its own worktrees bypasses leases and leaves folders behind.

## Build servers: your own machines first

Hosted macOS minutes cost about ten times Linux, and iPad and Mac builds need macOS. So the kitchen's heavy work runs on Macs it already owns, registered as self-hosted runners.

| Rule | Why |
|---|---|
| Each Mac is a self-hosted runner with labels for what it can do (`mac-heavy`, `ipad` for the one with the signing identity, a relay label for light jobs) | the pool routes a job to a machine that can run it; self-hosted minutes cost nothing |
| One build per head: later jobs for the same head run on the Mac that built it | rebuilding per job doubles the time |
| The runner runs as a user LaunchAgent, logged in | GUI-bound validators (Audio Unit checks, simulators) need the user's session |
| Macs stay awake on power while the pool works | a queued self-hosted job is cancelled after 24 hours |
| Local simulators are capped by memory; heavy suites go to the pool | one laptop runs a handful of cooks, not a fleet |
| Installing to a physical iPad is on the chef's sign-off list | the device and its pairing are the chef's |
| A self-hosted runner never serves a public repo | a fork's pull request could run code on your machine |

A build pool needs a send command that is careful with the API: one shared look at the runs list per machine, ETag reads, a budget per hour, and never `gh run watch` at its 3-second default.

## When to use the cloud

Use the cloud for what your own machines cannot do, and only when the cost is known before the run.

| Use the cloud for | Not for |
|---|---|
| a native check on an OS you do not own (Windows), once per release | anything on every push |
| light Linux checks, when they are cheaper there than on a busy Mac | hosted macOS builds: the included allowance is about 290 minutes a month |
| public repos, where standard hosted runners are free | polling run status in a loop |
| more cooks than your machines hold, when the chef approved the spend | anything that sends data to a service the chef did not choose |

Cloud agents (pstack's route to more cooks, each with its own computer) are a paid route: on my sign-off list until the chef approves a cost range.

## Budgets

Every kitchen keeps three budgets, written in `kitchen.config`:

- **Free only beyond GitHub Pro.** GitHub's included Actions compute is one allowance for the whole account, shared by every kitchen. Hosted macOS minutes cost about ten times Linux, so a kitchen's CI runs on its own machines.
- **GitHub API:** ETag reads, one poll every 30 to 60 seconds, never `gh run watch` at its 3-second default, and an hourly cap per kitchen.
- **No telemetry** to anything the chef has not asked for or designed: not from the harness, the apps or the tools. The kitchen's own `doctor` checks the flags, and a gate refuses a new analytics, crash-reporting or tracing dependency.

```mermaid
xychart-beta
  accTitle: Included Actions minutes by runner
  accDescr: Linux 3,000, Windows 1,800, macOS 290 minutes a month.
  title "Included Actions minutes a month on GitHub Pro, by runner"
  x-axis ["Linux", "Windows", "macOS"]
  y-axis "Minutes" 0 --> 3200
  bar [3000, 1800, 290]
```

## How a plate reaches main

A kitchen picks one route and writes it down. The chef's own git rules win over any default.

| Route | How | When it fits |
|---|---|---|
| Land locally, then the chef's push | the executive chef lands each verified slice on local main as a fast-forward; nothing leaves until the chef says push | one developer, CI on this machine, a repo where every push is a decision |
| A local merge queue | each landing becomes a PR the queue batches, tests in the pool and lands; no person reviews it | one developer with many cooks landing at once, CI on your own machines |
| Pull requests with review | pstack's route: a PR per change, with bots and verifiers, merged when verified and green | a team, a public repo, or anything that needs the forge's record |

On any route, every plate passes every verification lane before it moves, and only the chef sends a plate outside the kitchen. On the local route, the one this repo uses, the executive chef lands verified slices on the local main; pushing, releasing and marking a card Done are yours.

## CI: local first, remote as a verdict

| Question | Answer |
|---|---|
| What runs before a push? | the kitchen's `check` for the changed paths, on this machine, always |
| When is a remote run worth it? | when it proves something local cannot: another OS, a clean machine, a public record |
| What triggers a remote workflow? | dispatch from a kitchen command, or a release; never every push in a kitchen with many cooks |
| How is it watched? | the kitchen's own `ci-status`: local results first, then one ETag'd read of the runs list, every 30 to 60 seconds |
| What keeps it cheap? | concurrency groups, short timeouts, one-day artifact retention, no hosted macOS |
| What if local and remote disagree? | the drift is a fault for the sous chef: the same command list should run in both places |

## The questions to answer for your own kitchen

1. What do your machines cost to run, and what does a hosted minute cost you?
2. Which checks need an OS or a device you do not own?
3. Who may push, and does every push need a person?
4. Is the repo public, or will it be?
5. What should a cook never be able to read?
