---
title: Machine
summary: This machine's load averages, cores and swap, as sysctl prints them.
---

# Machine

The 1, 5 and 15 minute load averages, the core count and swap used of swap total, read from
`sysctl -n vm.loadavg vm.swapusage hw.ncpu` every 10 seconds. macOS only.

It needs the chef when the 1 minute load is above the core count (badge "busy") or when sysctl's output
does not parse (badge "failed", and the view names the command). It never shows a failed read as zero. The
page's first line says which: busy, or nothing needs you, with swap's share used, since macOS adds swap as it
needs it and a full swap alone is no fault.

Sources: one allowlisted command, `machine`. No adapter: it reads the machine, not the kitchen.

Wiring, in a kitchen's `dash.config.ts`:

```ts
import machine, { commands as machineCommands } from "./modules/machine";
export const modules = [machine];
export const commands = { ...machineCommands };
```

Requirement DASH-26 is in `index.ts`; `derive.test.ts` checks it.
