# The source dashboard's baseline

What makersketch's dashboard costs today, measured against the budgets in `docs/jstack/dashboard.md`. Phase 2 onwards measures against these numbers.

`baseline.json` holds the full run: date, commits, machine, method, and every number. `measure.mjs` made it.

## Run it

```sh
node jstack/dashboard/baseline/measure.mjs --dir ~/src/makersketch/dashboard \
  --dist .next-e2e --out jstack/dashboard/baseline/baseline.json
```

It starts the dashboard with `npm run dev` on a free port, reads the page and the stream, stops the server, and exits 1 if the measured repo's `git status --short` changed or a step failed. It takes about two minutes. Its options are listed at the top of the script.

## Results, 30 November 2026

makersketch `dashboard/` at `e7e1b3d5f` (repo HEAD `3f59767d2`), on real data. Apple M5, 10 cores, 24 GB, Node 26.9. Load average was 35, 26 and 20 during the run (other agents working), so times read high.

| Measure | Budget | Today |
|---|---|---|
| server start | 2 s, built | 0.83 s to listening, `next dev` with a warm Turbopack cache; first page compile 1.5 s more |
| page HTML | 100 ms, 50 KB | 24 ms median warm, 23.8 KB (5.8 KB gzip) |
| first stream frame | 100 ms, 150 KB | 575 ms median (188 to 1,607 ms), 868 KB (203 KB gzip), the same frame for every tab |
| first stream frame, cold | | 5.4 s, 576 KB, before the read commands land |
| sampler CPU per tick | 50 ms | 69 ms |

Bytes per section in the warm first frame: invariants 247 KB, quality 238 KB, board 201 KB, tests 101 KB, buildServer 22 KB, locks 15 KB, git 13 KB, glossaryFile 11 KB, glossary 10 KB, spikes 6 KB, the other ten under 1.1 KB each.

What each tab would cost if it got only the sections it reads (from `app/page.tsx`): board 470 KB, quality 238 KB, invariants 247 KB, git 214 KB, agents 202 KB, tests 138 KB, glossary 11 KB, spikes 6 KB, ask and thinking 0.2 KB, engineering 0 (it reads its own route). The overview reads everything. Even split by tab, board, invariants, quality, git and agents miss the 150 KB budget: they need summaries.

## Choices

- **Build folder `.next-e2e`, not `.next-measure`.** `.next-measure` is not ignored in makersketch, and Next 16's dev server adds `<build folder>/types/**/*.ts` to the tracked `tsconfig.json`, so the repo's status would change. `.next-e2e` is ignored and already in `tsconfig.json`. If makersketch's browser tests run at the same time, their server takes this folder's lock and stops this one; run again.
- **Start is `next dev`.** The built start (`next start`) is the budget's mode, but makersketch only runs `next dev`, and building would write more into its tree.
- **Sampler CPU is measured from outside**: the server's CPU time with one viewer, less its idle CPU, over the ticks seen. It counts the whole tick (reads, command callbacks, serialising), not only the serialising.
- **Not measured here**: write to page (needs a write into makersketch's `.plans`), module switch and initial JS (need a browser). They stay as `dashboard.md` lists them.
