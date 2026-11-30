---
title: Cooks
summary: Who is working where. Each station's branch, last commit, uncommitted changes and lease, with stuck ones first.
---

# cooks

One row per station worktree: the station, why it needs the chef (if it does), its branch, when HEAD was
committed, how many files are changed and untracked, and its lease. Rows that need the chef come first,
then the most recent commit.

A row needs the chef when:

- its lease is `held` and its heartbeat is older than `staleSeconds`, or it has no heartbeat;
- its lease file does not parse;
- a folder sits in the stations folder but git does not list it as a worktree;
- git lists the worktree but its folder is gone;
- git could not read the station;
- a lease that is not `done` has no station.

The badge counts those rows, or reads `failed` when git itself could not be read. Worktrees outside the
stations folder are not shown. A stations folder that does not exist yet reads as no stations, not as a
failed read: a kitchen makes it with its first station.

## Sources

Three allowlisted commands, run from the repo root with `execFile`, never a shell:

| Command | argv | ttl |
|---|---|---|
| `cooks-worktrees` | `git worktree list --porcelain` | 10 s |
| `cooks-sweep` | `find <stations> -mindepth 1 -maxdepth 1 -type d -print -exec git --no-optional-locks -C {} status --porcelain=v2 ; -exec git -C {} log -1 --format=# commit.time %ct ;` | 15 s |
| `cooks-leases` | `find <leases> -maxdepth 1 -name *.json -print -exec cat {} ;` (only with a lease folder) | 10 s |

`--no-optional-locks` keeps the display from taking a cook's `index.lock`. A folder git does not list
would read the main checkout's status, so its counts are never shown. When the lease folder does not
exist, the module says so and names it, and the rows show git's view only.

A lease is `<station>.json` holding `state` (`free`, `held` or `done`) and optionally `holder`, `harness`,
`heartbeat` (ISO time) and `busy` (`verb`, `since`). Other keys are ignored.

## Adapter

`cooks(adapter)` returns `{ module, commands }`. In the kitchen's `dash.config.ts`, with `"cooks"` in the
config's `modules`:

```ts
import { cooks } from "./modules/cooks";

// psstack: paths.shared.stations, paths.shared.state + "/leases", stations.lease_stale_s from kitchen.config
const line = cooks({ stations: "stations", leases: ".git/ps/leases", staleSeconds: 600 });
export const modules = [/* … */ line.module];
export const commands = { /* … */ ...line.commands };
```

Both folders are relative to the repo root and must stay inside it. `leases: null` drops the lease
column's source for a kitchen that keeps none.
