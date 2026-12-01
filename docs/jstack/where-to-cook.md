---
title: Where cooking happens
summary: Where a kitchen's cooks, checks and builds run. Every station is sandboxed, heavy builds run on your own machines, the cloud only does what they can't, a plate reaches main by the kitchen's own route, and every kitchen keeps three budgets.
order: 8
---

Everything runs on your own machines first. The cloud only does what they can't, at a cost you know before the run. These are my defaults: one developer, Apple hardware, private repos, nothing paid beyond GitHub Pro. Change them for your kitchen, but keep the questions at the end.

{% drawing "drawings/jstack/where-to-cook.svg" %}

A check only moves down a floor when the one above can't run it.

## The station's walls

Every cook works in a sandbox scoped to its station. The sandbox is a gate, so the kitchen writes it and no cook relaxes it. Inside, a cook can read and write its own station, including that station's git metadata, use the toolchain's caches, reach the package registries and GitHub, and run the kitchen's own commands by full path, outside the sandbox when they need to be. It can't touch the home folder, other stations or the main checkout, read secrets (`.env*` other than examples, SSH keys, cloud credentials), reach any other host or telemetry endpoint, or edit the gate files themselves.

What my sessions taught me:

1. **A command covers what the sandbox blocks.** Staging new files, starting a station and repairing main all got blocked and needed me. Each gets its own command, allowed by full path, rather than a wider sandbox: jstack's `station new`, or a kitchen's own `ship --add` and `sync --repair`.
2. **A refusal is a boundary.** A cook that hits one takes the documented route, never another shell, interpreter or tool.
3. **Paths are written out.** No `$VAR`, `~` or relative path in a command that reads, writes or deletes, so the checks can judge it.
4. **Every runtime runs the same walls:** Claude Code's sandbox and hooks, and omp through its hook bridge. A session without the bridge stops at start.
5. **Subagents get the kitchen's station, not the runtime's own worktree,** which skips the lease and leaves folders behind.

## Your own machines first

Hosted macOS minutes cost about ten times Linux, and iPad and Mac builds need macOS. So the heavy work runs on Macs I already own, registered as self-hosted runners with labels for what each can do (`mac-heavy`, `ipad` for the one with the signing identity). Later jobs for a head run on the Mac that built it. Each runner runs as a logged-in user LaunchAgent, because Audio Unit checks and simulators need a user session, and the Macs stay awake on power, because a queued self-hosted job is cancelled after 24 hours. A laptop runs a handful of cooks, not a fleet, so heavy suites go to the pool. Installing to a physical iPad is on my sign-off list. A self-hosted runner never serves a public repo, where a fork's pull request could run code on your machine.

The command that sends work to the pool is careful with GitHub's API: one shared look at the runs per machine, ETag reads, a budget per hour, and never `gh run watch` at its 3-second default.

## The cloud, when it pays

The cloud is for a native check on an OS I don't own (Windows), once a release; light Linux checks, when they're cheaper there than on a busy Mac; public repos, where hosted runners are free; and more cooks than my machines hold, once the spend is approved. Never for anything on every push, hosted macOS builds, polling in a loop, or sending data to a service nobody chose. Cloud agents, pstack's route to more cooks, are paid, so they're on the sign-off list until a cost range is approved.

## Budgets

Every kitchen keeps three, in `kitchen.config`. Free only beyond GitHub Pro, whose Actions allowance is shared by every kitchen on the account. GitHub's API on ETag reads, one poll every 30 to 60 seconds and an hourly cap. And no telemetry to anything you didn't ask for, from the harness, the apps or the tools: the kitchen's `doctor` checks the flags, and a gate refuses a new analytics, crash-reporting or tracing package.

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

A kitchen picks one route and writes it down, and the chef's own git rules win over any default. Here, the executive chef lands each passed slice on local main as a fast-forward and pushes. A kitchen where every push is a decision lands locally and waits for the chef to push. One developer with many cooks landing at once can use a local merge queue, which batches each landing, tests it on the pool and lands it with no person reviewing. A team or a public repo takes pstack's route: a pull request per change, with bots and verifiers, merged when green. On every route a plate passes every tasting before it moves, and releases are the chef's.

CI runs locally first. The kitchen's `check` for the changed paths runs on this machine before every push. A remote run is worth it only when it proves something local can't: another OS, a clean machine, a public record. It's started from a kitchen command or a release, never every push, and watched by the kitchen's own `ci-status` every 30 to 60 seconds. Concurrency groups, short timeouts, one-day artefacts and no hosted macOS keep it cheap. When local and remote disagree, that drift is a fault for the sous chef.

## Your own kitchen's questions

1. What do your machines cost to run, and what does a hosted minute cost you?
2. Which checks need an OS or a device you don't own?
3. Who may push, and does every push need a person?
4. Is the repo public, or will it be?
5. What should a cook never be able to read?
