# @open-coding-tools/dashboard

jstack's kitchen display: a local dashboard core and generic modules that a kitchen copies and configures.
Design: `docs/jstack/dashboard.md`. Plan: `plans/kitchen-display-plan.md`.

It is being extracted from makersketch's dashboard. Every kitchen name, path, environment variable and the
chef's name come from the kitchen's `dash.config.ts`, never from this code.

## Layout

- `core/contract.ts`: the shared types. `Read<T>`, `CommandSpec`, `SourceSpec`, `ModuleDef` and `defineModule`,
  `WriteSpec`, `DashConfig` and `defineConfig`, and the stream's `Frame`.
- `core/sources/`, `core/sampler.ts`, `core/stream.ts`, `core/writes.ts`, `core/guard.ts`, `core/shell/`: the core.
- `modules/<id>/`: one folder per generic module.
- `app/`: the Next.js app. `app/kitchen.ts` is the one place it names its kitchen: config, modules and their
  commands. `app/server.ts` holds the one sampler and stream. `proxy.ts` puts `core/guard.ts` in front of every route.
- `fixtures/kitchen/`: a sample kitchen with the generic `machine` module (load and swap from sysctl, DASH-26).
  Its config also lists `orders`, which has no module, so the shell's Missing state is always on show.
- `e2e/`: one Playwright spec and its config.

## Commands

From this folder:

- `npm test`: vitest.
- `npm run check-types`: `tsc --noEmit`, which also runs the contract's type tests.
- `npm run dev`, `npm run build`, `npm start`: Next.js on `127.0.0.1`, port `DASH_PORT` (3333 by default), telemetry off.
- `npx playwright test -c e2e/playwright.config.ts`: builds, starts on `DASH_E2E_PORT` (3399) and runs the spec in
  Chromium. With `DASH_E2E_URL` set it runs against a display already up. Screenshots go to `.scratch/test/dashboard-e2e/`.

## First numbers, 30 November 2026

The built app (`next start`) with the sample kitchen: one module, one command. Same machine as `baseline/` (Apple M5,
Node 26.9), load average 11 to 20 from other agents. Measured by hand with `fetch` and `ps`, the way
`baseline/measure.mjs` does, since that script only runs `next dev`.

| Measure | Budget | Baseline (makersketch, `next dev`) | Now (sample kitchen, built) |
|---|---|---|---|
| server start | 2 s, built | 0.83 s | 0.35 to 0.44 s to listening; Next's "Ready in" 91 ms |
| page HTML | 100 ms, 50 KB | 24 ms, 23.8 KB | 9.7 ms median warm (271 ms first), 11.3 KB (3.3 KB gzip) |
| first stream frame | 100 ms, 150 KB | 575 ms, 868 KB | 3.6 ms median warm, 34 ms on a fresh sampler, 170 B |
| sampler CPU per tick | 50 ms | 69 ms | under 2 ms: 0.01 s CPU over 5 ticks, below what `ps` resolves |
| initial JS | 150 KB gzip | not measured | 183 KB gzip in 8 files; the largest is React DOM |

These numbers say the wiring adds little; they say nothing yet about makersketch's real data. Phase 2 measures
that. Initial JS is over budget before any module adds to it: phase 4's `dash check` will catch it.
