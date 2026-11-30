// The one place the app names its kitchen: its config, its modules and their commands.
// A kitchen points these at its own dash.config.ts and modules/. Here it is the sample kitchen.
import type { CommandSpec, ModuleDef } from "../core/contract";
import machine, { commands as machineCommands } from "../fixtures/kitchen/modules/machine";

export { default as config } from "../fixtures/kitchen/dash.config";

// Each module's section type differs; defineModule checked each one.
export const modules: ModuleDef<any, any>[] = [machine];
export const commands: Record<string, CommandSpec> = { ...machineCommands };
