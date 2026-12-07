---
title: Agents
summary: Agent health. Who works, who waits on the chef, who is stuck or failed, longest waiting first, the day's utilisation, and each agent's to-do list.
---

# agents

Agent health for any orchestrator. An adapter turns the orchestrator's own files or commands into
sessions; this module counts them and says what needs the chef.

A session is `{ id, name, kind, state, since, lastActivity, cwd?, note? }`. `state` is `working`, `idle`,
`needs-you`, `stuck` or `failed`. `since` (when it entered that state) and `lastActivity` are ms since
the epoch, or null when the adapter cannot tell.

## What it shows

- Need you: sessions waiting on the chef, stuck or failed. This is the tile's `metric`, with its trend
  over the last 24 hours, and the badge.
- Working, out of all sessions.
- Utilisation over the last 24 hours: agent-time working divided by agent-time present (every state but
  failed), weighted by time from the recorded history. With no history yet it covers only now.
- Errors in the last hour: failed sessions whose `since` is within the hour.
- One bar split by state, then every session: those needing the chef first, longest waiting first, then
  working, then idle.
- Each agent's to-do list, by name: the task in progress first, then pending, then done and dropped,
  each in the list's own order, with its phase and when the list was written.

A `working` session with no activity for `stuckAfterSeconds`, or none recorded, is shown as stuck, with
"No activity for 12 min" as its note. It has waited since its last activity. An adapter may also report
`stuck` itself.

No sessions and no failed read: the page says "No agents running", the tile is calm and there is no
badge. A failed read names its file and shows as failed, never as no agents.

## To-do lists

One `<agent>.json` per agent in the `todos` folder (kitchen.config's `[paths.shared] todos`, default
`work/todos`), as omp's kitchen-todos backend writes them (`.omp/extensions/todos.ts`): a cook's under
its `COOK_SLICE`, the executive chef's as `coordinator.json`.

```json
{ "name": "TD1", "at": "2026-12-01T09:00:00.000Z", "phases": [{ "name": "Build", "tasks": [{ "content": "Write it", "status": "in_progress" }] }] }
```

`status` is `in_progress`, `pending`, `completed` or `abandoned`. A file that is not such a list names
itself and says why, never shows as an empty list. No folder means no lists. The module reads it with
one allowlisted command:

| Command | argv | ttl |
|---|---|---|
| `agents-todos` | `find <todos> -maxdepth 1 -name *.json -print -exec cat {} ;` | 10 s |

## History

`record` keeps the counts as `agents.working`, `agents.idle`, `agents.needsYou`, `agents.stuck` and
`agents.failed`. The module reads them back for one day. The Overview may read them too.

## Adapter

```ts
export type AgentSource = {
  from: string;                                   // where the sessions come from, shown on the page
  sources: Sources;                               // what it reads; not named `now` or `history`
  commands?: Record<string, CommandSpec>;         // its allowlisted commands, if any
  read: (sources: Record<string, unknown>, now: number) =>
    { sessions: AgentSession[]; missing: { file: string; why: string }[]; pending: boolean };
};
```

`read` is pure, like `derive`: resolved sources and the clock in, sessions out.

### Built in: station leases

`leases(dir)` reads lease files, one `<slice>.json` each, as psstack's `ps serve` writes them, with one
allowlisted command:

| Command | argv | ttl |
|---|---|---|
| `agents-leases` | `find <dir> -maxdepth 1 -name *.json -print -exec cat {} ;` | 10 s |

| Lease | Session |
|---|---|
| `held` | `working`; `since` from `taken`, `lastActivity` from `heartbeat`; `busy.verb` as "running validate" |
| `free` | `idle`, since its last heartbeat |
| `done` | not shown: the cook has gone |
| not JSON, or no `state` of the three | `failed`, saying why |

`kind` is the lease's `harness`, or `cook`. Leases never say a cook waits on the chef; a kitchen whose
orchestrator does writes its own adapter. No lease folder reads as no agents.

## In a kitchen

```ts
import { agents, leases } from "./modules/agents";

// psstack: paths.shared.state + "/leases", lease_stale_s and paths.shared.todos from kitchen.config
const health = agents({ source: leases(".git/ps/leases"), stuckAfterSeconds: 600, todos: "work/todos" });
export const modules = [/* … */ health.module];
export const commands = { /* … */ ...health.commands };
```

A kitchen's own adapter lives in its `dashboard/adapters/`, never in jstack.
