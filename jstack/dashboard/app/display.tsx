"use client";
// The shell with the kitchen's modules: the whole display at /, or one module alone at /embed/<module>. Its modules'
// Views load in the browser, so this is a client component; the shell gets only the names it shows. Environment
// values in the config are not sent to the browser.
import { notFound } from "next/navigation";
import { Shell } from "../core/shell/shell";
import { config, modules } from "./kitchen";

const byId = Object.fromEntries(modules.map((m) => [m.id, m]));
const shown = { kitchen: config.kitchen, chef: config.chef, modules: config.modules, navigation: config.navigation, stackTools: config.stackTools };

export function Display({ only }: { only?: string }) {
  // A module the kitchen does not show has no page of its own.
  if (only !== undefined && !config.modules.includes(only)) notFound();
  return <Shell config={shown} modules={byId} only={only} />;
}
