# @open-coding-tools/dashboard

jstack's kitchen display: a local dashboard core and generic modules that a kitchen copies and configures.
Design: `docs/jstack/dashboard.md`.

It is being extracted from makersketch's dashboard. Every kitchen name, path, environment variable and the
chef's name come from the kitchen's `dash.config.ts`, never from this code.

## Layout

- `core/contract.ts`: the shared types. `Read<T>`, `CommandSpec`, `SourceSpec`, `ModuleDef` and `defineModule`,
  `WriteSpec`, `DashConfig` and `defineConfig`, and the stream's `Frame`.
- `core/config.ts`: reads the kitchen's `kitchen.config` for its `[paths.shared]` table (`readShared`), the folders
  and files modules such as `trail` and `faults` read.
- `core/sources/`, `core/sampler.ts`, `core/stream.ts`, `core/writes.ts`, `core/guard.ts`, `core/shell/`: the core.
- `modules/<id>/`: one folder per generic module, such as `machine` (load and swap from sysctl, DASH-26).
- `app/`: the Next.js app. `app/kitchen.ts` reads the kitchen's `dash.config.ts` beside it: the config, `modules`
  (each module's code) and `commands`. It names no kitchen. `app/server.ts` holds the one sampler and stream.
  `proxy.ts` puts `core/guard.ts` in front of every route. `/embed/<module>` shows one module alone, with no top bar
  or sidebar: Play Pen shows the Board at `/embed/board`. A module the kitchen does not show is not found there.
- `bin/dash`: installs and runs the display in a kitchen: `init`, `install`, `start`, `stop`, `status`, `open`
  (`open --canvas` opens it in the chef's canvas, in his Your view frame, holding the chef's key), `service install`
  and `service remove`. `dash --help` lists them.
- `dash.config.ts`: here, open-coding-tools' own: health (the first screen: measure.ts and the executive chef's
  to-do list), board, verify, trail, faults and git, reading this repo from its root (the trail, fault log and
  to-do lists its `kitchen.config` names, the executive chef's events and lanes under `.scratch/orchestration/`), with
  nothing marked as sample.
  `NEXT_PUBLIC_DASH_SAMPLE=1`, set for the build and the start, shows the sample kitchen in `fixtures/kitchen/`
  instead. It wires every generic module; cooks and agents read made-up files beside it, so
  `fixtures/kitchen/sample.tsx` marks them "(sample)" with a line atop each page. It also lists `ci`, which has no
  module yet, so the shell's Missing state is on show.
- `e2e/`: Playwright specs and their fixture configuration.

## In a kitchen

`jstack sync` copies `core/`, `app/`, `bin/`, `modules/`, `package.json`, `tsconfig.json`, `next.config.ts`,
`proxy.ts`, `vitest.config.ts` and `VERSION` into `<kitchen>/dashboard/`, with a hash each in `kitchen/jstack.lock`. The
display's own tests stay in jstack: they read its fixtures, which a kitchen does not get. In a kitchen, the
invariants check counts their requirements as held upstream (REQ-7). Sync never writes the kitchen's own
`dash.config.ts`, `adapters/` or `modules/<kitchen>/`. The steps, every command included:
`docs/jstack/dashboard.md`, "Install the display in a kitchen".

## Commands

From this folder:

- `bun run test`: Vitest.
- `bun run check-types`: `tsc --noEmit`, which also runs the contract's type tests.
- `bun run dev`, `bun run build`, `bun run start`: Next.js on `127.0.0.1`, port `DASH_PORT` (3333 by default), telemetry off.
- `bin/dash start`, `stop`, `status`: the built display, the way a kitchen runs it.
- `bun --bun playwright test`: builds and runs the display in Chromium with the sample kitchen on `DASH_E2E_PORT`
  (3399) and a throwaway OCT kitchen on the next port. `DASH_E2E_URL` can point the sample specs at an
  already running sample display. Screenshots go to `.scratch/test/dashboard-e2e/`.

## Numbers, 30 November 2026

The built app (`npm run build`, then `next start` on a free port) with the sample kitchen: overview, orders, cooks,
git and machine wired, `ci` listed with no code. Same machine as `baseline/` (Apple M5, 10 cores, Node 26.9), load
average 3.7. Measured over HTTP the way `baseline/measure.mjs` does (that script only runs `next dev`): bytes as
sent with gzip asked for, times from the request to the last byte or to the first frame.

| Measure | Budget | Baseline (makersketch, `next dev`) | Now (sample kitchen, built) |
|---|---|---|---|
| server start | 2 s, built | 0.83 s | 0.35 s to the first page served |
| page HTML | 100 ms, 50 KB | 24 ms, 23.8 KB | 1.0 ms median of 20 warm (2.2 ms first), 14.7 KB (3.8 KB gzip) |
| first stream frame, per module, warm | 100 ms, 150 KB | 575 ms, 868 KB | overview 4.2 ms, 569 B; orders 2.2 ms, 974 B; cooks 3.1 ms, 549 B; git 1.6 ms, 2.0 KB; machine 1.4 ms, 207 B (medians of 5) |
| first stream frame, fresh server | | 5.4 s, 576 KB | overview 27 ms (the first sampler run), then 2 to 10 ms each, same sizes |
| sampler CPU per tick | 50 ms | 69 ms | under 1 ms: one viewer on overview (which derives every module) used 0.00 to 0.02 s more CPU than none over 30 to 34 ticks; `ps` resolves 0.01 s. The git commands' own CPU is not counted |
| initial JS | 150 KB gzip | not measured | 149.7 KB gzip (149 713 bytes as sent) in 7 files |

Initial JS, file by file: Next and React's runtime is 131.5 KB of it (React DOM 71.8 KB, Next's client 48.9 KB,
two loader files 10.9 KB), the app 17.7 KB, the scheme script 0.5 KB. Next's 39 KB polyfill file is `noModule`, so
current browsers never fetch it. It was 213 KB: cooks' lease check no longer uses zod (33 KB), and the browser
build aliases `yaml` to a stub (`app/browser-yaml.ts`, about 30 KB) because only `derive`, on the server, parses
YAML. Then 152.6 KB. Two changes took it under 150 KB:

- `app/layout.tsx` is a client component. As a server component it imported `./kitchen`, so Next made every
  module's lazy View a client reference and put all five Views in the initial JS (2.3 KB). They now load with
  their module.
- The tooltip (`core/ui/tips.tsx`) loads after the first paint (1.1 KB).

The margin is 0.3 KB. The app's 17.7 KB still holds every module's `derive` and parsers, because
`app/kitchen.ts` hands the page whole modules. A client-only entry per module (id, title, icon, View) would drop
that code; it needs a change to `app/kitchen.ts` and the contract.

These numbers are the sample kitchen's. They say the wiring adds little; they say nothing yet about makersketch's
real data. Phase 2 measures that.
