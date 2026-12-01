# The kitchen display's speed budgets

`dash check` holds these budgets in each kitchen's Gates tasting, on the kitchen's real data, and a miss fails the check. The baseline is makersketch's dashboard, measured on 30 November 2026 by `jstack/dashboard/baseline/measure.mjs` into `baseline/baseline.json`. The machine was busy with other agents (load average 35), so its times read high.

| Measure | Budget | Baseline |
|---|---|---|
| server start, built | 2 s | 0.83 s to listening, as `next dev` |
| page HTML | 100 ms, 50 KB | 24 ms, 24 KB |
| first stream frame, any module | 100 ms, 150 KB | 575 ms median, 868 KB (all 20 sections at once) |
| sampler CPU per tick | 50 ms | 69 ms; every section is serialised every second |
| new source data on the page | 2 s | 2 s (existing requirement) |
| write to page | 200 ms | 200 ms (existing requirement) |
| module switch | 100 ms | not measured |
| initial JS | 150 KB gzip | not measured |

The largest wins: send only the open module and the badges, send summaries and load a record's detail when it is opened, tick each module at its own rate, and skip derive when inputs are unchanged.

Where the 868 KB goes, from the same run:

```mermaid
xychart-beta
  accTitle: First stream frame by section
  accDescr: invariants 247, quality 238, board 201, tests 101, CI pool 22, locks 15, git 13 KB.
  title "First stream frame by section (KB)"
  x-axis ["invariants", "quality", "board", "tests", "CI pool", "locks", "git"]
  y-axis "KB" 0 --> 260
  bar [247, 238, 201, 101, 22, 15, 13]
```

Invariants, quality and the board each miss the budget on their own today. Under the budget, a module sends summaries: a card's title, state and slices, or a requirement's ID and verdict.
