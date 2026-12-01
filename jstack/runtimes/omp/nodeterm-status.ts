// omp -> nodeterm status bridge, with the kitchen's push policy. Installed as a symlink from
// ~/.omp/agent/extensions/nodeterm-status.ts (docs/jstack/orchestrator.md says how).
//
// nodeterm turns hook events into a node's canvas state, and every move into "done" or "needs you" into a phone
// push. Its switches for that are machine-wide, so the sorting happens here, by who the session is:
//   cook     a session with COOK_SLICE: shows working on the canvas, never pushes.
//   chef     the executive chef, any other session in a kitchen (a folder with kitchen.config): pushes only when
//            it asks, needs an approval, or says with tell_chef that an order is done or blocked.
//   plain    anything else: exactly as nodeterm's own omp bridge did.
// policy() is the pure core and is tested; the default export is the shell that reads omp's events and posts.
//
// Plain sessions speak nodeterm's opencode dialect, as before. Cooks and the chef speak its copilot dialect,
// because only that one has a turn end that is not "done" (SessionEnd clears the state and pushes nothing) and
// carries a message into the push (the question, or which order is done).
//
// Inert outside nodeterm: no NODETERM_NODE_ID in the env means no poster.

import fs from "node:fs";
import path from "node:path";

export type Role = "cook" | "chef" | "plain";
export type Told = { order: string; outcome: "done" | "blocked"; note: string };
export type Event =
	| { kind: "session" } // started or switched
	| { kind: "turn" } // a turn starts
	| { kind: "tool"; ask: boolean; question?: string }
	| { kind: "tool-end"; ask: boolean }
	| { kind: "approval"; tool: string }
	| { kind: "approval-end" }
	| { kind: "plan" }
	| { kind: "plan-end" }
	| { kind: "turn-end"; told: readonly Told[] }
	| { kind: "shutdown" };
export type Post = { agent: "opencode" | "copilot"; payload: Record<string, unknown> };

/** Who the session is. A cook carries COOK_SLICE; any other session inside a kitchen is its executive chef. */
export function role(cookSlice: string | undefined, inKitchen: boolean): Role {
	if (cookSlice) return "cook";
	return inKitchen ? "chef" : "plain";
}

/** The question an ask call puts to the chef, for the push. omp's ask takes `questions[]` or one `question`. */
export function askText(args: unknown): string | undefined {
	const a = args as { question?: unknown; questions?: { question?: unknown }[] } | undefined;
	const q = Array.isArray(a?.questions) ? a.questions[0]?.question : a?.question;
	return typeof q === "string" && q.trim() ? oneLine(q) : undefined;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const toldLine = (t: Told) => oneLine(`${t.order} ${t.outcome}: ${t.note}`);

// Requirement: PUSH-1 A cook never pushes to the chef's phone
// A session with COOK_SLICE MUST post nothing that nodeterm turns into a push: no "done", no question, no
// approval. It MAY show working on the canvas, and its turn end clears that without a push.
// Scenario: WHEN a cook asks, needs an approval or ends a turn THEN nothing it posts makes a push.
// Relied on: PUSH-1 a cook's events never make a push
//
// Requirement: PUSH-2 The executive chef pushes only when it needs the chef
// An executive chef's ordinary turn end MUST NOT post "done". It MUST push when it asks the chef, when a tool
// waits for his approval, and when it says with tell_chef that an order is done or blocked, with that message.
// Scenario: WHEN the chef's session ends a turn without tell_chef THEN its state clears and nothing pushes.
// Relied on: PUSH-2 an ordinary turn end clears the state without a push
// Relied on: PUSH-2 an ask, an approval and tell_chef each push with their message
//
// Requirement: PUSH-3 A plain omp session posts what it always did
// A session outside a kitchen MUST post nodeterm's opencode events exactly as nodeterm's own omp bridge did.
// Scenario: WHEN a plain session ends a turn THEN it posts session.idle and nodeterm pushes "done".
// Relied on: PUSH-3 a plain session posts the opencode events as before

/** What to post for one omp event, or null for nothing. `main` is false in a subagent: only the main session's
 *  turns are the node's, but a child's question or approval still blocks it. */
export function policy(who: Role, main: boolean, sid: string | undefined, e: Event): Post | null {
	if (who === "plain") return plain(main, sid, e);
	const copilot = (hook: string, extra: Record<string, unknown> = {}): Post => ({
		agent: "copilot",
		payload: { hook_event_name: hook, session_id: sid, ...extra },
	});
	const needsYou = (message: string) => copilot("Notification", { notification_type: "elicitation_dialog", message });
	switch (e.kind) {
		case "session":
			return main ? copilot("SessionStart") : null;
		case "turn":
			return main ? copilot("UserPromptSubmit") : null;
		case "tool":
			if (e.ask && who === "chef") return needsYou(e.question ?? "The executive chef has a question for you");
			return main ? copilot("PreToolUse") : null;
		case "tool-end":
			return e.ask && who === "chef" ? copilot("PostToolUse") : null;
		case "approval":
			if (who === "cook") return null;
			return copilot("Notification", { notification_type: "permission_prompt", message: `Approve ${e.tool}?` });
		case "plan":
			return who === "chef" ? needsYou("A plan waits for your review") : null;
		case "approval-end":
		case "plan-end":
			return who === "chef" ? copilot("PostToolUse") : null;
		case "turn-end": {
			if (!main) return null;
			const told = who === "chef" ? e.told : [];
			if (told.length === 0) return copilot("SessionEnd");
			const blocked = told.filter((t) => t.outcome === "blocked");
			const lines = [...blocked, ...told.filter((t) => t.outcome === "done")].map(toldLine).join("; ");
			return blocked.length > 0 ? needsYou(lines) : copilot("Stop", { last_assistant_message: lines });
		}
		case "shutdown":
			return main ? copilot("SessionEnd") : null;
	}
}

/** nodeterm's own omp bridge, event for event. */
function plain(main: boolean, sid: string | undefined, e: Event): Post | null {
	const opencode = (event: string, extra: Record<string, unknown> = {}): Post => ({
		agent: "opencode",
		payload: { event, sessionID: sid, ...extra },
	});
	switch (e.kind) {
		case "session":
			return main ? opencode("session.created") : null;
		case "turn":
			return main ? opencode("message.updated", { role: "user" }) : null;
		case "tool":
			if (e.ask) return opencode("question.asked");
			return main ? opencode("tool.execute.before") : null;
		case "tool-end":
			return e.ask ? opencode("question.replied") : null;
		case "approval":
			return opencode("permission.asked");
		case "approval-end":
			return opencode("permission.replied");
		case "plan":
			return opencode("question.asked");
		case "plan-end":
			return opencode("question.replied");
		case "turn-end":
			return main ? opencode("session.idle") : null;
		case "shutdown":
			return null;
	}
}

// ---- the shell ----

// Copy of nodeterm's src/core/agents/hook-endpoint-parse.ts (values are posixQuote'd).
function parseEndpointEnv(text: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const i = line.indexOf("=");
		if (i <= 0) continue;
		let v = line.slice(i + 1);
		if (v.length >= 2 && v.charAt(0) === "'" && v.charAt(v.length - 1) === "'") {
			v = v.slice(1, -1).split("'\\''").join("'");
		}
		env[line.slice(0, i)] = v;
	}
	return env;
}

type Poster = (p: Post) => Promise<void>;

function makePoster(): Poster | null {
	const nodeId = process.env.NODETERM_NODE_ID;
	if (!nodeId) return null;

	// Re-read per POST: tmux outlives the app, so env-baked coords go stale after a restart.
	const live = () => {
		const conf: Record<string, string | undefined> = {
			port: process.env.NODETERM_HOOK_PORT,
			sock: process.env.NODETERM_HOOK_SOCK,
			token: process.env.NODETERM_HOOK_TOKEN,
			version: process.env.NODETERM_HOOK_VERSION,
			tokenDir: process.env.NODETERM_NODE_TOKEN_DIR,
		};
		try {
			const file = process.env.NODETERM_HOOK_ENDPOINT;
			if (file) {
				const env = parseEndpointEnv(fs.readFileSync(file, "utf8"));
				if ("NODETERM_HOOK_PORT" in env) conf.port = env.NODETERM_HOOK_PORT;
				if ("NODETERM_HOOK_SOCK" in env) conf.sock = env.NODETERM_HOOK_SOCK;
				if ("NODETERM_HOOK_TOKEN" in env) conf.token = env.NODETERM_HOOK_TOKEN;
				if ("NODETERM_HOOK_VERSION" in env) conf.version = env.NODETERM_HOOK_VERSION;
				if ("NODETERM_NODE_TOKEN_DIR" in env) conf.tokenDir = env.NODETERM_NODE_TOKEN_DIR;
			}
		} catch {}
		return conf;
	};

	// Per-node capability; empty header = "legacy", which the server still accepts.
	const nodeToken = (dir?: string) => {
		try {
			return dir ? fs.readFileSync(`${dir}/${nodeId}`, "utf8").split("\n")[0].trim() : "";
		} catch {
			return "";
		}
	};

	// A status post must never break the session, so a failed one is dropped: the next event corrects the state.
	return async ({ agent, payload }) => {
		try {
			const { port, sock, token, version, tokenDir } = live();
			if (!token || (!sock && !port)) return;
			const headers = {
				"content-type": "application/x-www-form-urlencoded",
				"x-nodeterm-hook-token": token,
				"x-nodeterm-node-token": nodeToken(tokenDir),
			};
			const body =
				"nodeId=" + encodeURIComponent(nodeId) +
				"&version=" + encodeURIComponent(version ?? "") +
				"&payload=" + encodeURIComponent(JSON.stringify(payload));
			// Bun's fetch takes a unix socket; omp runs extensions in Bun.
			await (sock
				? fetch(`http://localhost/hook/${agent}`, { method: "POST", headers, body, unix: sock } as RequestInit)
				: fetch(`http://127.0.0.1:${port}/hook/${agent}`, { method: "POST", headers, body }));
		} catch {}
	};
}

/** Whether `dir` or a folder above it holds kitchen.config. */
function inKitchen(dir: string): boolean {
	for (let d = path.resolve(dir); ; d = path.dirname(d)) {
		if (fs.existsSync(path.join(d, "kitchen.config"))) return true;
		if (path.dirname(d) === d) return false;
	}
}

// The little of omp's ExtensionAPI this uses, typed here: jstack installs no omp packages.
type Ctx = { agent?: { kind?: string }; sessionManager?: { getSessionId?(): string } };
type OmpEvent = { toolName?: string; args?: unknown; sessionId?: string };
type Schema = unknown;
type Omp = {
	on(event: string, handler: (e: OmpEvent, ctx: Ctx) => unknown): void;
	zod: { object(shape: Record<string, Schema>): Schema; string(): Schema; enum(values: string[]): Schema };
	registerTool(tool: {
		name: string;
		label: string;
		description: string;
		parameters: Schema;
		execute(id: string, params: Told): Promise<{ content: { type: "text"; text: string }[] }>;
	}): void;
};

export default function nodetermStatus(pi: Omp) {
	const send = makePoster();
	if (!send) return;
	const who = role(process.env.COOK_SLICE, inKitchen(process.cwd()));

	// Factories are rebound into every subagent / advisor / /tan session. Only the main session's turn boundaries
	// are the node's; a child's approval still blocks the node.
	const isMain = (ctx: Ctx) => ctx?.agent?.kind !== "sub";
	const sid = (ctx: Ctx): string | undefined => {
		try {
			return ctx?.sessionManager?.getSessionId?.();
		} catch {
			return undefined;
		}
	};
	const post = (main: boolean, id: string | undefined, e: Event) => {
		const p = policy(who, main, id, e);
		return p ? send(p) : Promise.resolve();
	};
	const on = (event: string, make: (e: OmpEvent) => Event) =>
		pi.on(event, async (e, ctx) => post(isMain(ctx), e.sessionId ?? sid(ctx), make(e)));

	let told: Told[] = [];
	if (who === "chef") {
		const z = pi.zod;
		pi.registerTool({
			name: "tell_chef",
			label: "Tell the chef",
			description:
				"Push to the chef's phone that an order is done or blocked on him. Ordinary turn ends reach no phone, so " +
				"call this once an order's state is final: done (landed and checked) or blocked (it needs him). " +
				"order: the order's short name. note: one plain line he reads on his lock screen. The push goes when this turn ends.",
			parameters: z.object({ order: z.string(), outcome: z.enum(["done", "blocked"]), note: z.string() }),
			async execute(_id, params) {
				told.push({ order: params.order, outcome: params.outcome, note: params.note });
				return { content: [{ type: "text", text: `The chef's phone gets "${toldLine(params)}" when this turn ends.` }] };
			},
		});
	}

	on("session_start", () => ({ kind: "session" }));
	on("session_switch", () => ({ kind: "session" }));
	on("agent_start", () => ({ kind: "turn" }));
	pi.on("agent_end", async (_e, ctx) => {
		const main = isMain(ctx);
		const e: Event = { kind: "turn-end", told: main ? told : [] };
		if (main) told = [];
		return post(main, sid(ctx), e);
	});
	// Awaited, so a cook whose pass ends the session still clears its working state before omp exits.
	on("session_shutdown", () => ({ kind: "shutdown" }));
	on("tool_execution_start", (e) => ({ kind: "tool", ask: e.toolName === "ask", question: askText(e.args) }));
	on("tool_execution_end", (e) => ({ kind: "tool-end", ask: e.toolName === "ask" }));
	// Approval prompts fire only when omp actually gates the tool.
	on("tool_approval_requested", (e) => ({ kind: "approval", tool: e.toolName ?? "a tool" }));
	on("tool_approval_resolved", () => ({ kind: "approval-end" }));
	// The plan review overlay also waits on the person.
	on("plan_review_requested", () => ({ kind: "plan" }));
	on("plan_review_resolved", () => ({ kind: "plan-end" }));
}
