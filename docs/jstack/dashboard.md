---
title: "The kitchen display: the chef's view of the kitchen"
nav: The kitchen display
summary: Every kitchen runs one local kitchen display, its dashboard. It opens on the board. The chef reads a page; the executive chef and cooks read the same data as JSON or plain text.
order: 4
dog: asleep
---

Every kitchen runs one kitchen display, a dashboard on your own machine. It serves you first and the agents second, and it always opens on [the board](/jstack/board/). What the old now screen tried to say belongs in the board's sidebar, not a page of its own.

The core came from makersketch's dashboard, which already had sources checked against a schema, an allowlist of commands, one shared sampler, a stream of server-sent events, and a requirement with a test for every behaviour. jstack copies that core into each kitchen unchanged, and each kitchen adds modules: the overview's tiles, the board, CI runs, the cooks and their leases, git, invariants, an architecture drawing, the decision trail, the fault log, and the machine's load.

## How a value reaches the page

{% drawing "drawings/jstack/dashboard.svg", "", 1 %}

A module is one folder. It names its sources, files read through a zod schema or commands from the allowlist, run with fixed arguments and never through a shell. One timer per process reads each source once a tick, however many pages and agents are watching. The module's `derive` is pure, sources in and a section out, and it isn't re-run when nothing changed. A page only receives the badges and the module it's showing.

Every value comes from its source as it is now. A missing or broken file shows as missing, naming the file, never as zero. If a read fails, the stream ends and the page says Reconnecting, so stale data never passes for live.

{% drawing "drawings/jstack/dashboard.svg", "", 2 %}

Your actions are writes: answer a question, move a card, archive. A module declares each one with its zod input, and nothing else writes. Every write needs the owner key, which only the page `dash open` opened holds, so a cook posting without it gets a 403. A card write is its own commit, signed with the key, and pages update within 200 ms.

## Agents read the same thing

The page, the JSON and the command line all render one section. `dash <id> --json` puts `{source, readAt}` on every value, so a cook's claim about state can cite it. `dash <id>` prints the same rows as text, 40 lines at most, and `dash list` prints each module's summary. The words are the kitchen's: chef, executive chef, cook, station, slice, lane, plate, plus run, check, receipt and lease.

## First look

Someone seeing a page for the first time should know within seconds what it is, what it's telling them, and whether they need to do anything. Codes, IDs and long tables come after. A page only its builder can read fails, however right its data.

`jstack/dashboard/scripts/first-look.ts` checks it. It screenshots each page at 1280 by 800 once its sources have loaded, and shows only the picture to three fresh readers with no tools. The truth comes from the kitchen's records, never the page's own words, so a misleading tile fails. A page passes at 3 of 3. It runs in the tasting of every plate that changes the display, and below 3 the verdict is ISSUES. It costs money and takes minutes, so it doesn't run on every commit.

## Fast and local

`dash check` holds the speed budgets in the Gates tasting, on the kitchen's real data. The baseline is makersketch's dashboard on 30 November 2026, on a machine busy with other agents (load average 35), so its times read high.

| Measure | Budget | Baseline |
|---|---|---|
| server start, built | 2 s | 0.83 s, as `next dev` |
| page HTML | 100 ms, 50 KB | 24 ms, 24 KB |
| first stream frame | 100 ms, 150 KB | 575 ms, 868 KB |
| sampler CPU a tick | 50 ms | 69 ms |
| new data on the page | 2 s | 2 s |
| write to page | 200 ms | 200 ms |
| module switch | 100 ms | not measured |
| initial JS | 150 KB gzip | not measured |

Where the 868 KB goes:

```mermaid
xychart-beta
  accTitle: First stream frame by section
  accDescr: invariants 247, quality 238, board 201, tests 101, CI pool 22, locks 15, git 13 KB.
  title "First stream frame by section (KB)"
  x-axis ["invariants", "quality", "board", "tests", "CI pool", "locks", "git"]
  y-axis "KB" 0 --> 260
  bar [247, 238, 201, 101, 22, 15, 13]
```

Three sections blow the budget on their own. The fix is to send summaries, a card's title, state and slices, and load the detail when it's opened.

It's local only. It binds to `127.0.0.1`, runs a built Next.js with React, zod and lucide icons, bundles its fonts, sets a `default-src 'self'` policy, turns Next's telemetry off, and makes no request out except the allowlisted commands. `dash check` refuses an analytics or error-reporting package.

## Shared like the rest

The core and the generic modules are copied with a version and a hash, and `dash check` refuses a copy that differs, so changes go to jstack first. A module a second kitchen needs moves into jstack behind an adapter, and passes against every kitchen's sample data. Each module carries its own requirements, `<ID>-<n>` with one test each, and the core's are `DASH-<n>`. Setting it up is on [start on your repo](/jstack/adopting/).
