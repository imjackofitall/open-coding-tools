// A tiny sample kitchen, so the app has something real to show. It lists `orders` without a module
// of that id on purpose: the shell must say so, and the e2e spec switches to it by key.
// open-coding-tools' own dash.config.ts re-exports this file; a kitchen's is shaped the same way.
import { defineConfig } from "../../core/contract";
import machine, { commands as machineCommands } from "../../modules/machine";

export const modules = [machine];
export const commands = { ...machineCommands };

export default defineConfig({
  kitchen: "sample",
  chef: "the chef",
  // Commands run from here. Relative paths resolve against the app's folder (npm scripts run there).
  repo: { root: process.env.DASH_ROOT ?? "fixtures/kitchen", remote: "origin" },
  port: Number(process.env.DASH_PORT ?? 3333),
  design: { scheme: "sketchbook" },
  modules: ["machine", "orders"],
  adapters: {},
  ownerTokenEnv: "DASH_OWNER_TOKEN",
  github: { pollSeconds: 45, hourlyCap: 60 },
});
