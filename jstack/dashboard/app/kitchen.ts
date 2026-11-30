// The app's one link to its kitchen: the kitchen's own dash.config.ts, beside this folder.
// That file exports the config (default), `modules` (each module built with its adapter) and
// `commands` (every module's allowlisted commands). `dash init` writes a starter one.
import type { CommandSpec, DashConfig, ModuleDef } from "../core/contract";
import * as kitchen from "../dash.config";

export const config: DashConfig = kitchen.default;
// Each module's section type differs; defineModule checked each one.
export const modules: readonly ModuleDef<any, any>[] = kitchen.modules;
export const commands: Record<string, CommandSpec> = kitchen.commands;
