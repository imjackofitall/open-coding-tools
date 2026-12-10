// Makes Nodeterm's three kitchen agents on this Mac: "jstack cook", "omp cook" and "Chiperus", each with the base agent
// and launch command `omp-in-nodeterm.md` names. Nodeterm reads its agents from settings.json only at start and writes
// its own copy back, so this refuses while Nodeterm runs. A matching agent keeps its ID; a differing one is corrected.
// Usage: node .agents/guides/nodeterm-agents.mts [--check] [--settings FILE]
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Agent = { id: string; label: string; launchCmd: string; baseAgent?: string; promptInjectionMode: string; [k: string]: unknown };
type Want = Pick<Agent, "label" | "launchCmd" | "baseAgent">;

const repo = path.resolve(import.meta.dirname, "../..");
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const wanted: Want[] = [
	{ label: "jstack cook", baseAgent: "opencode", launchCmd: `${quote(path.join(os.homedir(), "Library/Application Support/jstack/bin/jstack"))} launch cook` },
	{ label: "omp cook", baseAgent: "grok", launchCmd: `sh ${quote(path.join(repo, "jstack/runtimes/omp/nodeterm-cook.sh"))}` },
	{ label: "Chiperus", baseAgent: undefined, launchCmd: `${quote(path.join(os.homedir(), ".chipolata/bin/chipolata"))} --executive-chef` },
];

/** The agents after making each wanted one, and what changed. Pure: IDs for new agents come from `id`. */
export function reconcile(agents: readonly Agent[], want: readonly Want[], id: () => string): { agents: Agent[]; changes: string[] } {
	const next = [...agents];
	const changes: string[] = [];
	for (const w of want) {
		const i = next.findIndex((a) => a.label === w.label);
		if (i < 0) {
			next.push({ id: id(), ...w, promptInjectionMode: "argv" });
			changes.push(`added ${w.label}`);
		} else if (next[i].launchCmd.trim() !== w.launchCmd || next[i].baseAgent !== w.baseAgent || (w.baseAgent === undefined && next[i].args)) {
			next[i] = { ...next[i], ...w, args: "" };
			changes.push(`corrected ${w.label}`);
		}
	}
	return { agents: next, changes };
}

const args = process.argv.slice(2);
const check = args.includes("--check");
const at = args.indexOf("--settings");
const file = at >= 0 ? args[at + 1] : path.join(os.homedir(), "Library/Application Support/node-terminal/settings.json");
const settings = JSON.parse(fs.readFileSync(file, "utf8")) as { customAgents?: Agent[] };
const { agents, changes } = reconcile(settings.customAgents ?? [], wanted, () => `custom:${randomUUID()}`);

for (const w of wanted) console.log(`${w.label}: ${agents.find((a) => a.label === w.label)!.id}`);
if (!changes.length) {
	console.log("All three agents are in place.");
	process.exit(0);
}
console.log(changes.join("\n"));
if (check) process.exit(1);
if (at < 0) {
	let running = true;
	try {
		execFileSync("/usr/bin/pgrep", ["-x", "nodeterm"], { stdio: "ignore" });
	} catch {
		running = false;
	}
	if (running) {
		console.error("Nodeterm is running and would overwrite this. Quit Nodeterm, run this again, then start Nodeterm.");
		process.exit(3);
	}
}
fs.copyFileSync(file, `${file}.bak-agents`);
fs.writeFileSync(file, JSON.stringify({ ...settings, customAgents: agents }, null, 2) + "\n");
console.log(`Wrote ${file}. Set kitchen.config [team] cook_agent to the jstack cook ID above.`);
