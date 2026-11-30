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

## Commands

From this folder:

- `npm test`: vitest.
- `npm run check-types`: `tsc --noEmit`, which also runs the contract's type tests.
- `npm run dev`, `npm run build`, `npm start`: Next.js on `127.0.0.1`, port `DASH_PORT` (3333 by default), telemetry off.
