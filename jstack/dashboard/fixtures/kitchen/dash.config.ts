// A tiny sample kitchen with every generic module wired, so the app has something to show.
// `board`, the first screen, comes first. It also lists `ci`, which has no module yet, on purpose: the shell must
// say so, and the e2e spec switches to it by key. `dora` and `agents` come after it so the spec's keys stay the
// same, and `verify`, `trail` and `faults` after them. Its data is beside this file: `plans/` for orders,
// `leases/` and `stations/` for cooks and agents, `.plans/<area>/cards/` for board and verify, `work/lanes/`
// for the board's lane verdicts, `work/slices/` for the briefs that name its cooks and plates in words, and
// `kitchen.config`, whose [paths.shared] names `work/trail/`, `work/faults.tsv`
// and `work/todos/` for trail, faults, agents and the board's cooks. git and dora read the repo this folder is in.
// open-coding-tools' own dash.config.ts shows this kitchen when NEXT_PUBLIC_DASH_SAMPLE is 1; a kitchen's own
// dash.config.ts is shaped the same way.
import { readShared } from "../../core/config";
import { defineConfig } from "../../core/contract";
import { agents, leases } from "../../modules/agents";
import { board } from "../../modules/board";
import { type CooksAdapter, cooks } from "../../modules/cooks";
import { type DoraAdapter, dora } from "../../modules/dora";
import { faults } from "../../modules/faults";
import { commands as gitCommands, git } from "../../modules/git";
import machine, { commands as machineCommands } from "../../modules/machine";
import orders from "../../modules/orders";
import plansAreas, { type AreasOptions } from "../../modules/orders/plans-areas";
import { overview } from "../../modules/overview";
import { trail } from "../../modules/trail";
import verify from "../../modules/verify";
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
  modules: ["board", "overview", "orders", "cooks", "git", "machine", "ci", "dora", "agents", "verify", "trail", "faults"],
  adapters,
  github: { pollSeconds: 45, hourlyCap: 60 },
});

const plans = plansAreas(adapters.orders);
const line = cooks(adapters.cooks);
const delivery = dora(adapters.dora);
const health = agents({ source: leases(adapters.agents.leases), stuckAfterSeconds: adapters.agents.stuckAfterSeconds });
const checks = verify({ chef: config.chef, dir: ".plans" });
// Read once, as the config loads: kitchen.config's [paths.shared] names where trail and faults read.
const shared = readShared(config.repo.root);
const decisions = trail(shared);
// The board, with the kitchen line beside it. measure.ts runs from the sample's root on its first order; one wave,
// so the hypotheses read not measured.
const workbench = board({
  dir: ".plans",
  chef: config.chef,
  line: { shared, events: "work/events", lanes: "work/lanes", briefs: "work/slices", measure: ["node", "../../../executive-chef/measure.ts", "--json", "--order", "sample-order"] },
});
// A note says the data is made up, never that nothing here is happening: the page must still read as a kitchen's.
const firstScreen = sample(workbench.module, "These cards and records are made up, read from fixtures/kitchen/, to show the board as a kitchen sees it. Changes to a card write to its file.");
// Orders, cooks and agents read the made-up files beside this one, so every page says so. git and
// dora read this repo and machine this computer: those are real.
const others = [
  firstScreen,
  sample(orders(plans), "These orders are made up, read from fixtures/kitchen/plans/. They are not this repo's plans."),
  sample(line.module, "This lease is made up, read from fixtures/kitchen/leases/, to show a stuck cook as a kitchen sees one."),
  git(config.repo),
  machine,
  delivery.module,
  sample(health.module, "This lease is made up, read from fixtures/kitchen/leases/, to show a stuck agent as a kitchen sees one."),
  sample(checks.module, "These checks are made up, read from fixtures/kitchen/.plans/. Changes here write to those files."),
  sample(decisions.module, "These decisions are made up, read from fixtures/kitchen/work/trail/. They are not this repo's trail."),
  sample(faults(shared), "These faults are made up, read from fixtures/kitchen/work/faults.tsv. They are not this repo's fault log."),
];

export const modules = [firstScreen, overview(others), ...others.slice(1)];
// board and verify both read every card through the one `cards` command.
export const commands = { ...plans.commands, ...line.commands, ...gitCommands, ...machineCommands, ...delivery.commands, ...health.commands, ...workbench.commands, ...decisions.commands };
export default config;
