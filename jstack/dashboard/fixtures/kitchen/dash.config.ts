// A tiny sample kitchen with every generic module wired, so the app has something to show.
// It also lists `ci`, which has no module yet, on purpose: the shell must say so, and the e2e spec
// switches to it by key. Its data is beside this file: `plans/` for orders, `leases/` and `stations/`
// for cooks. git reads the repo this folder is in.
// open-coding-tools' own dash.config.ts re-exports this file; a kitchen's is shaped the same way.
import { defineConfig } from "../../core/contract";
import { type CooksAdapter, cooks } from "../../modules/cooks";
import { commands as gitCommands, git } from "../../modules/git";
import machine, { commands as machineCommands } from "../../modules/machine";
import orders from "../../modules/orders";
import plansAreas, { type AreasOptions } from "../../modules/orders/plans-areas";
import { overview } from "../../modules/overview";
import { sample } from "./sample";

const adapters = {
  orders: { dir: "plans" } satisfies AreasOptions,
  cooks: { stations: "stations", leases: "leases", staleSeconds: 600 } satisfies CooksAdapter,
};

const config = defineConfig({
  kitchen: "sample",
  chef: "the chef",
  // Commands run from here. Relative paths resolve against the app's folder (npm scripts run there).
  repo: { root: process.env.DASH_ROOT ?? "fixtures/kitchen", remote: "origin" },
  port: Number(process.env.DASH_PORT ?? 3333),
  design: { scheme: "sketchbook" },
  modules: ["overview", "orders", "cooks", "git", "machine", "ci"],
  adapters,
  ownerTokenEnv: "DASH_OWNER_TOKEN",
  github: { pollSeconds: 45, hourlyCap: 60 },
});

const plans = plansAreas(adapters.orders);
const line = cooks(adapters.cooks);
// Orders and cooks read the made-up files beside this one, so every page says so. git reads this
// repo and machine this computer: those are real.
const others = [
  sample(orders(plans), "These orders are made up, read from fixtures/kitchen/plans/. They are not this repo's plans."),
  sample(line.module, "This lease is made up, read from fixtures/kitchen/leases/. No cook is working here."),
  git(config.repo),
  machine,
];

export const modules = [overview(others), ...others];
export const commands = { ...plans.commands, ...line.commands, ...gitCommands, ...machineCommands };
export default config;
