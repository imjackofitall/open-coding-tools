// The OCT display opens on Overview, then Board and Verify. The other tabs still read this kitchen’s
// records. This file belongs to the kitchen, not jstack sync.
// NEXT_PUBLIC_DASH_SAMPLE=1, set for both the build and the start, shows the sample kitchen instead
// (fixtures/kitchen/, its made-up pages marked "(sample)"). Next writes the value into the page as it builds,
// so the page and the server list the same modules.
//
// Requirement: DASH-54 This repo's display shows this repo's records, never marked as sample
// Unless NEXT_PUBLIC_DASH_SAMPLE is 1, the display SHALL read the trail and fault log the root kitchen.config
// names, and no module's name, summary or text MAY say "sample" in its own words. A record that quotes the word
// is shown as written.
// Scenario: WHEN the display starts with no environment set THEN Trail shows the orders in the trail folder kitchen.config names, unmarked.
// Relied on: DASH-54 this repo's display reads this repo's trail and faults and never says sample
import { readShared } from "./core/config";
import { type CommandSpec, defineConfig } from "./core/contract";
import * as sample from "./fixtures/kitchen/dash.config";
import { board } from "./modules/board";
import { type DoraAdapter, dora } from "./modules/dora";
import { faults } from "./modules/faults";
import { commands as gitCommands, git } from "./modules/git";
import { health } from "./modules/health";
import machine, { commands as machineCommands } from "./modules/machine";
import { overview } from "./modules/overview";
import { trail } from "./modules/trail";
import verify from "./modules/verify";

const adapters = {
  dora: { deploys: "tags", branch: "main" } satisfies DoraAdapter,
};

const own = defineConfig({
  kitchen: "open-coding-tools",
  chef: "Ben",
  // Commands run from here. Relative paths resolve against the app's folder (npm scripts run there).
  repo: { root: process.env.DASH_ROOT ?? "../..", remote: "origin" },
  port: Number(process.env.DASH_PORT ?? 3333),
  design: { scheme: "sketchbook" },
  modules: ["overview", "board", "verify", "trail", "faults", "git", "dora", "machine", "health"],
  navigation: { overview: "1", board: "2", verify: "3", trail: "5", faults: "6", git: "7", dora: "8", machine: "9" },
  adapters,
  github: { pollSeconds: 45, hourlyCap: 60 },
});

// Read once, as the config loads: the root kitchen.config's shared paths name where trail and faults read.
const shared = readShared(own.repo.root);
const decisions = trail(shared);
const measure = ["bun", "run", "--no-install", "--no-env-file", "jstack/executive-chef/measure.ts", "--json"];
const oct = health({ kitchen: own.kitchen, measure, todos: (shared.ok && shared.value.todos) || "work/todos" });
const cards = board({
  dir: ".plans",
  chef: own.chef,
  line: { shared, events: ".scratch/orchestration/events", lanes: ".scratch/orchestration/lanes", briefs: ".scratch/orchestration/slices", measure },
});
const checks = verify({ chef: own.chef, dir: ".plans" });
const delivery = dora(adapters.dora);
const lead = [oct.module, cards.module, checks.module];
const rest = [decisions.module, faults(shared), git(own.repo), delivery.module, machine];

const isSample = process.env.NEXT_PUBLIC_DASH_SAMPLE === "1";
export const modules = isSample ? sample.modules : [overview([...lead, ...rest]), cards.module, checks.module, ...rest, oct.module];
export const commands: Record<string, CommandSpec> = isSample ? sample.commands : { ...oct.commands, ...cards.commands, ...checks.commands, ...decisions.commands, ...gitCommands, ...delivery.commands, ...machineCommands };
export default isSample ? sample.default : own;
