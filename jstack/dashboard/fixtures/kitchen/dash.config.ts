// A tiny sample kitchen, so the app has something real to show. It lists `orders` without a module
// of that id on purpose: the shell must say so, and the e2e spec switches to it by key.
import { defineConfig } from "../../core/contract";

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
