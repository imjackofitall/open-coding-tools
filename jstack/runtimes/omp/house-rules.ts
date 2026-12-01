// The chef's house rules, enforced: a call that breaks one is blocked before it runs, with the rule named, in every
// session in this kitchen (the executive chef's and each cook's, whose station links this .omp).
//   1. TypeScript on Node, never Python: no Python eval cell, no python, python3 or pip in a shell command.
//   2. Never read the chef's owner key: no `security find-generic-password` (a Keychain read prompts him, and the
//      key is his). A display test uses a throwaway kitchen with its own key.
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

// Python run as a command: at the start, or after ; & | ( ` or $(, optionally behind sudo, env VAR=x, exec or time.
const PYTHON = /(^|[;&|(`]|\$\()\s*((sudo|exec|time)\s+|env\s+(\S+=\S*\s+)*)*(python[0-9.]*|pip[0-9]*|pipx|uv|uvx)(\s|$)/m;
const KEYCHAIN_READ = /\bsecurity\s+find-(generic|internet)-password\b/;

/** The house rule a tool call breaks, or null. */
export function broken(toolName: string, input: Record<string, unknown>): string | null {
	if (toolName === "eval" && input.language === "py")
		return "TypeScript on Node, never Python: write this cell with language \"js\".";
	const command = typeof input.command === "string" ? input.command : "";
	if (toolName === "bash" && PYTHON.test(command))
		return "TypeScript on Node, never Python: use node, a .ts script or the js eval instead.";
	if (toolName === "bash" && KEYCHAIN_READ.test(command))
		return "Never read the chef's owner key from the Keychain: test the display on a throwaway kitchen with its own key.";
	return null;
}

export default function houseRules(pi: ExtensionAPI) {
	pi.on("tool_call", async (event) => {
		const rule = broken(event.toolName, (event.input ?? {}) as Record<string, unknown>);
		if (rule) return { block: true, reason: `House rule: ${rule}` };
	});
}
