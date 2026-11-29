---
title: "The kitchen display: the chef's view of the kitchen"
nav: The kitchen display
summary: Tasting at volume needs a place to taste from. Every kitchen runs one local kitchen display (a KDS, its dashboard), jstack's core copied unchanged plus modules. The chef reads a page; the executive chef and cooks read the same data as JSON or plain text.
order: 5
---

A module that two kitchens use moves into jstack, so what one kitchen sharpens reaches the others. The core is extracted from the most refined kitchen dashboard we have, which already sets the pattern: schema-checked sources, an allowlist of commands, one shared sampler, a server-sent event stream, and a requirement with a test for every behaviour.

## Principles

1. **Every value comes from its source as it is now.** A missing or malformed source shows as missing, naming the file, never as zero.
2. **One read, many viewers.** A source is read once per tick per process, however many pages, agents and CLIs are watching.
3. **Send only what is looked at.** A page subscribes to the badges and the open module; nothing else crosses the wire.
4. **Same data for agents and humans.** The page, the JSON endpoint and the CLI all render one derived section.
5. **Local only.** Binds to 127.0.0.1, fetches nothing from the internet itself, carries no analytics, loads no remote fonts or scripts.
6. **Boring stack.** Next.js (built, not `next dev`), React, zod, lucide icons. Nothing a module can't do with those.

## Architecture

Built up in two steps. First, how a value reaches the page:

```mermaid
flowchart TB
  S[Files and allowed commands] --> T[One sampler tick]
  T --> D[Module derives a section]
  D --> P[Page, JSON and CLI]
```

Then the chef's actions, added:

```mermaid
flowchart TB
  S[Files and allowed commands] --> T[One sampler tick]
  T --> D[Module derives a section]
  D --> P[Page, JSON and CLI]
  P -->|chef answers or moves a card| W[Declared write]
  W -->|written, page updates| T
```

### Core (copied byte-identical into each kitchen)

| Part | Does |
|---|---|
| `sources/files` | reads a path through a zod schema; returns `{ok, value}` or `{ok: false, file, why}` |
| `sources/run` | runs only named commands: fixed argv, argument checked against a pattern, result cached for the command's TTL, never a shell string |
| `sampler` | one timer per process; each module ticks at its own interval; a module whose inputs did not change is not re-derived |
| `stream` | server-sent events; a client subscribes to `badges` plus the modules it shows; patches carry only changed sections; a failed read ends the stream so the page shows Reconnecting, never stale data as live |
| `writes` | each write is declared by a module with its zod input; destructive writes need the owner token; every write fires `written` so pages update within 200 ms |
| `shell` | sidebar with icon, name and badge; keys 1-9 and 0; narrow-window icon grid; light, dark and system; skip link; each module's h1 first |
| `ui` | Table, Badge, Tile, Sparkline, Bar, CopyChip, Tooltip, Age, Markdown (lazy), Empty and Missing states |
| `cli` | `dash list`, `dash <id>` (plain text table), `dash <id> --json`, `dash check` (budgets below) |
| `config` | `dash.config.ts`: repo name, root, port, enabled modules and their order |

### Module contract

A module is one folder: `modules/<id>/`.

```ts
export default defineModule({
  id: "ci",                       // kebab case, stable: URLs, keys and requirement IDs use it
  title: "Tests and builds",
  icon: FlaskConical,
  summary: "What ran, what failed, what is queued, per machine.",  // first line agents read
  sources: { runs: file("ci/runs.json", Runs), status: command("ciStatus") },
  tick: 2_000,                    // ms; the sampler never reads faster than the slowest source TTL
  derive: (s) => ({ ... }),       // pure: sources in, section out; no IO, no clock (now is a source)
  badge: (sec) => sec.failed.length || null,
  tile: (sec) => ({ label, value, tone }),   // the Overview reads tiles, never other modules' sections
  text: (sec) => rows,            // the CLI's plain table
  View: lazy(() => import("./view")),
  writes: {},                     // optional, declared actions only
});
```

Each module folder also holds `README.md` (frontmatter `title`, `summary`), `derive.test.ts`, one Playwright spec, and, where `derive` encodes a rule, `LAWS.bend` and `PROOF.bend` (Bend 2) with a conformance test running the law's cases through `derive`.

## Readable by agents

- `dash <id> --json` returns the section with `{source, readAt}` on every value, so a cook's status claim can cite it.
- `dash <id>` prints the same rows as text, at most 40 lines; `--all` for more.
- Each module's zod output schema exports as JSON Schema at `/api/m/<id>/schema`.
- Module READMEs open with a 2-5 line summary; `dash list` prints them.
- Vocabulary is the jstack kitchen's (chef, executive chef, cook, station, slice, lane, plate) plus run, check, receipt and lease. A module uses those words or defines its own in its README.

## Speed budgets

Checked by `dash check` in each kitchen's Gates lane on the kitchen's real data. A miss fails the check.

| Measure | Budget | Baseline today (the source dashboard) |
|---|---|---|
| server start, built | 2 s | runs as `next dev` |
| page HTML | 100 ms, 50 KB | 133 ms, 24 KB |
| first stream frame, any module | 100 ms, 150 KB | 86 ms, 867 KB (all 20 sections at once) |
| sampler CPU per tick | 50 ms | not measured; every section is serialised every second |
| new source data on the page | 2 s | 2 s (existing requirement) |
| write to page | 200 ms | 200 ms (existing requirement) |
| module switch | 100 ms | not measured |
| initial JS | 150 KB gzip | not measured |

The largest wins are known: send only the open module and the badges, send summaries and load a record's detail when it is opened, tick each module at its own rate, and skip derive when inputs are unchanged.

Where the 867 KB goes, measured on 2026-11-29 by reading the first stream frame and serialising each section on its own (Python's JSON separators, so each bar reads about 2% high):

```mermaid
xychart-beta
  title "First stream frame by section (KB)"
  x-axis ["invariants", "quality", "board", "tests", "CI pool", "locks", "git"]
  y-axis "KB" 0 --> 280
  bar [265, 245, 206, 108, 24, 16, 14]
```

Invariants, quality and the board each miss the budget on their own today. Under the budget, a module sends summaries (a card's title, state and slices; a requirement's ID and verdict), and a record's detail loads when the chef opens it.

## Module catalogue

Generic modules live in jstack and are copied like the core. Kitchen modules live in the kitchen.

| Module | Shows | Adapter a kitchen supplies |
|---|---|---|
| `overview` | tiles from every enabled module, this machine's load, swap and disk | none |
| `orders` | the board: columns, cards, slices, questions waiting on the chef, answer form | a plan reader: frontmatter cards, or a markdown plan index |
| `ci` | latest run per check, queue, runners, failures, flaky, durations | the `ci-status` JSON contract |
| `cooks` | the executive chef, each cook, its station, lease, heartbeat and what it runs | station and lease paths |
| `git` | main, cooks' branches ahead and behind, unpushed, remotes | remotes to compare |
| `invariants` | requirements, their tests, Bend 2 proof state per part | requirement reader |
| `states` | statecharts generated from checked models, each card, lease, run and slice drawn in its current state, broken states marked | the kitchen's TLA+ models and a view per chart |
| `architecture` | the kitchen's parts and how they connect, drawn from `kitchen.config` and the code, built up one part at a time | none |
| `trail` | decision-trail rows per slice | trail paths |
| `faults` | the sous chef's fault log, grouped by cause, and the kitchen changes made | fault log path |
| `machine` | load, swap, disk, simulators | none |

`states` and `architecture` follow jstack's [diagram rules](/jstack/diagrams/): generated, never hand-drawn; the reader's words; about 20 arrows at most; a drifted chart fails `dash check`.

## Contribution model

1. The core and generic modules are copied with a `VERSION` and a hash. `dash check` refuses a copied file whose hash differs from jstack's: changes go to jstack first.
2. `jstack sync` copies jstack's core and generic modules into a kitchen and lists what changed.
3. A kitchen module that a second kitchen needs moves to jstack, behind an adapter for the kitchen-specific part.
4. A generic change lands with its tests passing against every kitchen's fixtures, kept in jstack as sample data.
5. Each module carries its own requirements (`<ID>-<n>` with one test each); the core's are `DASH-<n>`.

## Writes

Writes are the chef's actions: answer a question, move a card, archive. A module declares each action, its zod input and the command or file it touches. Nothing else writes. Destructive actions need the owner token set in the server's environment.

## No telemetry

Next.js telemetry off (`NEXT_TELEMETRY_DISABLED=1`), a `default-src 'self'` content security policy, fonts and icons bundled, no analytics or error-reporting dependency (refused by `dash check`), and no outbound request from the server except the allowlisted commands.

## Implementation plan

| Phase | Delivers | Done when |
|---|---|---|
| 1 | Extract the core (sources, run, sampler, stream, writes, shell, ui) from the source kitchen's dashboard into `jstack/dashboard/core`; that dashboard runs on the copied core | its existing requirement tests pass unchanged |
| 2 | Module contract; its tabs become modules; per-module subscriptions | first frame under 150 KB on real data; all tests pass |
| 3 | CLI and JSON twin | `dash <id> --json` equals the page's section for every module |
| 4 | `dash check`: speed budgets, hash check, diagram drift | runs in the Gates lane; fails on a forced regression |
| 5 | `states` and `architecture` modules from the first TLA+ model and `kitchen.config` | each chart regenerates in `dash check`; a hand edit fails it |
| 6 | The second kitchen adopts the core and generic modules with its adapters, plus its own modules | its dashboard passes `dash check` |
| 7 | Promotion loop: one module sharpened in each kitchen and synced to the other | both kitchens on the same core version |
