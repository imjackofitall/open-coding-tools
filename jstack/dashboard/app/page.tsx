"use client";
// The page is the shell. Its modules' Views load in the browser, so this is a client page; the shell
// gets only the names it shows. Environment values in the config are not sent to the browser.
import { Shell } from "../core/shell/shell";
import { config, modules } from "./kitchen";

const byId = Object.fromEntries(modules.map((m) => [m.id, m]));
const shown = { kitchen: config.kitchen, chef: config.chef, modules: config.modules, navigation: config.navigation, stackTools: config.stackTools };

export default function Page() {
  return <Shell config={shown} modules={byId} />;
}
