// A tiny sample kitchen with every generic module wired, so the app has something to show.
// It also lists `ci`, which has no module yet, on purpose: the shell must say so, and the e2e spec
// switches to it by key. `dora` and `agents` come after it so the spec's keys stay the same. Its data
// is beside this file: `plans/` for orders, `leases/` and `stations/` for cooks and agents. git and
// dora read the repo this folder is in.
// open-coding-tools' own dash.config.ts re-exports this file; a kitchen's is shaped the same way.
import { defineConfig } from "../../core/contract";
import { agents, leases } from "../../modules/agents";
import { type CooksAdapter, cooks } from "../../modules/cooks";
import { type DoraAdapter, dora } from "../../modules/dora";
import { commands as gitCommands, git } from "../../modules/git";
import machine, { commands as machineCommands } from "../../modules/machine";
import orders from "../../modules/orders";
import plansAreas, { type AreasOptions } from "../../modules/orders/plans-areas";
import { overview } from "../../modules/overview";
import { sample } from "./sample";

const adapters = {
  orders: { dir: "plans" } satisfies AreasOptions,
  cooks: { stations: "stations", leases: "leases", staleSeconds: 600 } satisfies CooksAdapter,
  // Deploys are `v` tags on main, the default.
  dora: { deploys: "tags", branch: "main" } satisfies DoraAdapter,
  agents: { leases: "leases", stuckAfterSeconds: 600 },
};

const config = defineConfig({
  kitchen: "sample",
  chef: "the chef",
  // Commands run from here. Relative paths resolve against the app's folder (npm scripts run there).
  repo: { root: process.env.DASH_ROOT ?? "fixtures/kitchen", remote: "origin" },
  port: Number(process.env.DASH_PORT ?? 3333),
  design: { scheme: "sketchbook" },
  modules: ["overview", "orders", "cooks", "git", "machine", "ci", "dora", "agents"],
  adapters,
  ownerTokenEnv: "DASH_OWNER_TOKEN",
  github: { pollSeconds: 45, hourlyCap: 60 },
});

const plans = plansAreas(adapters.orders);
const line = cooks(adapters.cooks);
const delivery = dora(adapters.dora);
const health = agents({ source: leases(adapters.agents.leases), stuckAfterSeconds: adapters.agents.stuckAfterSeconds });
// Orders, cooks and agents read the made-up files beside this one, so every page says so. git and
// dora read this repo and machine this computer: those are real.
const others = [
  sample(orders(plans), "These orders are made up, read from fixtures/kitchen/plans/. They are not this repo's plans."),
  sample(line.module, "This lease is made up, read from fixtures/kitchen/leases/. No cook is working here."),
  git(config.repo),
  machine,
  delivery.module,
  sample(health.module, "This lease is made up, read from fixtures/kitchen/leases/. No agent is working here."),
];

export const modules = [overview(others), ...others];
export const commands = { ...plans.commands, ...line.commands, ...gitCommands, ...machineCommands, ...delivery.commands, ...health.commands };
export default config;
