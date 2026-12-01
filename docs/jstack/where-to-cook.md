---
title: Where cooking happens
summary: Where a kitchen's cooks, checks and builds run. Every station is sandboxed, heavy builds run on your own machines, the cloud only does what they can't, and every kitchen keeps three budgets.
order: 8
---

Everything runs on your own machines first. The cloud only does what they can't, at a cost you know before the run. These are my defaults: one developer, Apple hardware, private repos, nothing paid beyond GitHub Pro. Change them for your kitchen, but keep the questions at the end.

{% drawing "drawings/jstack/where-to-cook.svg" %}

A check only moves down a floor when the one above can't run it.

## The station's walls

Every cook works in a sandbox scoped to its station. The sandbox is a gate, so the kitchen writes it and no cook relaxes it. A cook can read and write its own station and its git metadata, use the toolchain's caches, reach the package registries and GitHub, and run the kitchen's own commands by full path. It can't touch the home folder, other stations or the main checkout, read secrets (`.env*`, SSH keys, cloud credentials), reach any other host or telemetry endpoint, or edit the gate files.

What my sessions taught me:

1. **A command covers what the sandbox blocks.** Staging new files, starting a station and repairing main all got blocked and needed me. Each now has its own command, allowed by full path.
2. **A refusal is a boundary.** A cook that hits one takes the documented route, never another shell or tool.
3. **Paths are written out.** No `$VAR`, `~` or relative path in a command that reads, writes or deletes.
4. **Every runtime runs the same walls:** Claude Code's sandbox and hooks, and omp through its hook bridge. A session without the bridge stops at start.
5. **Subagents get the kitchen's station,** not the runtime's own worktree, which skips the lease and leaves folders behind.

## Your own machines first

Hosted macOS minutes cost about ten times Linux, and iPad and Mac builds need macOS. So the heavy work runs on Macs I already own, as self-hosted runners, logged in and awake on power, because simulators need a user session and a queued job is cancelled after 24 hours. A self-hosted runner never serves a public repo, where a fork's pull request could run code on your machine.

The cloud is for what my Macs can't do: a Windows check once a release, light Linux checks when they're cheaper, public repos, where hosted runners are free, and more cooks once the spend is approved. Never hosted macOS, anything on every push, or polling in a loop. Cloud agents are paid, so they're on the sign-off list.

## Budgets

Every kitchen keeps three, in `kitchen.config`. Free only beyond GitHub Pro, whose Actions allowance every kitchen on the account shares. GitHub's API on ETag reads, one poll every 30 to 60 seconds and an hourly cap. And no telemetry to anything you didn't ask for: the kitchen's `doctor` checks the flags, and a gate refuses a new analytics, crash-reporting or tracing package.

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

A kitchen picks one route and writes it down, and the chef's own git rules win. Here, the executive chef lands each passed slice on local main and pushes. A kitchen where every push is a decision lands locally and waits for the chef. Many cooks landing at once can use a local merge queue, tested on the pool. A team or a public repo takes pstack's route: a pull request per change, merged when green. On every route a plate passes every tasting first, and releases are the chef's.

CI runs locally first: the kitchen's `check` for the changed paths, before every push. A remote run is worth it only when it proves something local can't, like another OS or a public record, and it's started by a kitchen command or a release, never every push. When local and remote disagree, the drift is a fault for the sous chef.

## Your own kitchen's questions

1. What do your machines cost to run, and what does a hosted minute cost you?
2. Which checks need an OS or a device you don't own?
3. Who may push, and does every push need a person?
4. Is the repo public, or will it be?
5. What should a cook never be able to read?
