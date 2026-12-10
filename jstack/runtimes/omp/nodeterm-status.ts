// omp -> nodeterm status bridge, with the kitchen's push policy. Installed as a symlink from
// ~/.omp/agent/extensions/nodeterm-status.ts (docs/jstack/orchestrator.md says how).
//
// nodeterm turns hook events into a node's canvas state, and every move into "done" or "needs you" into a phone
// push. Its switches for that are machine-wide, so the sorting happens here, by who the session is:
//   cook     a kitchen session with COOK_SLICE: shows every state, so its opener sees it work, wait, finish or fail.
//   chef     any other session in a kitchen's own checkout or station: pushes only when
//            it asks, needs an approval, or says with tell_chef that an order is done or blocked.
//   plain    anything else: exactly as nodeterm's own omp bridge did.
// policy() is the pure core and is tested; the default export is the shell that reads omp's events and posts.
//
// Plain sessions speak nodeterm's opencode dialect, as before. Cooks and the chef speak its copilot dialect,
// because only that one has a turn end that is not "done" (SessionEnd clears the state and pushes nothing) and
// carries a message into the push (the question, which order is done, or why a cook's turn failed).
//
// Phone status needs Nodeterm. Card feedback does not.

import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { lintCard } from "../../cli/card-lint.ts";
import { ownerJstack } from "../../cli/entry.ts";

export type Role = "cook" | "chef" | "plain";
export type Told = { order: string; outcome: "done" | "blocked"; note: string };
type CookEvent = { key?: unknown; result?: unknown };
export type Event =
	| { kind: "session" } // started or switched
	| { kind: "turn" } // a turn starts
	| { kind: "tool"; ask: boolean; question?: string }
	| { kind: "tool-end"; ask: boolean }
	| { kind: "approval"; tool: string }
	| { kind: "approval-end" }
	| { kind: "plan" }
	| { kind: "plan-end" }
	| { kind: "turn-end"; told: readonly Told[]; end: TurnEnd }
	| { kind: "shutdown"; slice?: string; pass?: CookEvent | null };
/** How a run ended: done with its last reply, failed with the provider's error, or stopped with nothing new. */
export type TurnEnd = { reason: "done" | "error" | "aborted"; text: string };
export type Post = {
	agent: "opencode" | "copilot";
	payload: Record<string, unknown>;
	outcome?: { status: "succeeded" } | { status: "failed"; note: string };
};

/** Who the session is. A cook carries COOK_SLICE; any other session inside a kitchen is its executive chef. */
export function role(cookSlice: string | undefined, inKitchen: boolean): Role {
	if (cookSlice) return "cook";
	return inKitchen ? "chef" : "plain";
}

// nodeterm's own limit on a push title (INBOX_TITLE_MAX): one line on the lock screen.
const LINE_MAX = 120;

/** The question an ask call puts to the chef, for the push: the visible text of omp's ask form (its `html`, only
 *  the first <form> when there is one), on one line of at most LINE_MAX characters. */
export function askText(args: unknown): string | undefined {
	const html = (args as { html?: unknown } | undefined)?.html;
	if (typeof html !== "string") return undefined;
	const form = /<form[\s>][\s\S]*?<\/form>/i.exec(html)?.[0] ?? html;
	const text = oneLine(decode(form.replace(/<(script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ")));
	if (!text) return undefined;
	return text.length > LINE_MAX ? `${text.slice(0, LINE_MAX - 1).trimEnd()}…` : text;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
	s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
		if (name[0] !== "#") return entities[name.toLowerCase()] ?? whole;
		const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const toldLine = (t: Told) => oneLine(`${t.order} ${t.outcome}: ${t.note}`);

// Requirement: PUSH-1 A cook shows every state on its node
// A session with COOK_SLICE MUST post its real state: working, needs you when it asks or waits for an approval, and
// idle at each main turn end, carrying its last reply, "Turn failed: <the provider's error>" or "Turn stopped".
// nodeterm, not this bridge, decides which of those reach the chef's phone. A cook MUST NOT offer tell_chef.
// Scenario: WHEN a cook's turn fails THEN its node goes idle with the error, and its opener can see it.
// Relied on: PUSH-1 a cook's turn end goes idle with its reply, its error or that it stopped
// Relied on: PUSH-1 a cook's question and approval show as needs you
//
// Requirement: PUSH-2 The executive chef pushes only when it needs the chef
// An executive chef's ordinary turn end MUST NOT post "done". It MUST push when it asks the chef, when a tool or a
// plan waits for his approval, and when it says with tell_chef that an order is done or blocked, with that message: an
// ask's push carries its form's text. tell_chef MUST need no approval, and MUST exist only in the main session,
// whose turn end carries it, so no order a subagent tells is dropped.
// Scenario: WHEN the chef's session ends a turn without tell_chef THEN its state clears and nothing pushes.
// Relied on: PUSH-2 only a question, an approval prompt, or tell_chef done or blocked pushes
// Relied on: PUSH-2 an ask, an approval and tell_chef each push with their message
// Relied on: PUSH-2 an ask's push carries its form's visible text on one line
// Relied on: PUSH-2 tell_chef is the main session's alone and needs no approval
//
// Requirement: PUSH-3 A plain omp session posts what it always did
// A session outside a kitchen MUST post nodeterm's opencode events exactly as nodeterm's own omp bridge did.
// Scenario: WHEN a plain session ends a turn THEN it posts session.idle and nodeterm pushes "done".
// Relied on: PUSH-3 a plain session posts the opencode events as before
//
// Requirement: PUSH-4 A stuck nodeterm never holds a session up
// A hook post MUST NOT hold an omp session up past HOOK_TIMEOUT_MS: no turn event waits on its post, and the
// shutdown clear, the one post awaited, gives up after HOOK_TIMEOUT_MS.
// Scenario: WHEN nothing listens on nodeterm's port, or it accepts a post and never answers THEN no turn waits on it
// and shutdown waits HOOK_TIMEOUT_MS at most.
// Relied on: PUSH-4 an unreachable or hung nodeterm delays a turn under 500 ms

// Requirement: OUTCOME-1 Only the cook's pass event means success
// The omp adapter reports the main cook's outcome to Nodeterm at shutdown, never at turn end.
// Nodeterm's own report-outcome shim publishes the verdict.
// Scenario: WHEN the cook shuts down without its own pass event THEN Nodeterm gets failure with a note.
// Relied on: OUTCOME-1 a cook succeeds with its own pass event
// Relied on: OUTCOME-1 a cook fails without a pass event
// Relied on: OUTCOME-1 a cook fails with another slice's pass event
// Relied on: OUTCOME-1 a cook fails with a non-pass event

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
			if (e.ask) return needsYou(e.question ?? (who === "chef" ? "The executive chef has a question for you" : "A cook has a question"));
			return main ? copilot("PreToolUse") : null;
		case "tool-end":
			return e.ask ? copilot("PostToolUse") : null;
		case "approval":
			return copilot("Notification", { notification_type: "permission_prompt", message: `Approve ${e.tool}?` });
		case "plan":
			return needsYou("A plan waits for your review");
		case "approval-end":
		case "plan-end":
			return copilot("PostToolUse");
		case "turn-end": {
			if (!main) return null;
			if (who === "cook") {
				const { reason, text } = e.end;
				const line = reason === "done" ? text : reason === "error" ? `Turn failed: ${text}` : "Turn stopped";
				return copilot("Stop", { last_assistant_message: line });
			}
			if (e.told.length === 0) return copilot("SessionEnd");
			const blocked = e.told.filter((t) => t.outcome === "blocked");
			const lines = [...blocked, ...e.told.filter((t) => t.outcome === "done")].map(toldLine).join("; ");
			return blocked.length > 0 ? needsYou(lines) : copilot("Stop", { last_assistant_message: lines });
		}
		case "shutdown": {
			if (!main) return null;
			const clear = copilot("SessionEnd");
			if (who === "cook") {
				const { slice, pass } = e;
				clear.outcome = slice && pass?.result === "pass" && pass.key === slice
					? { status: "succeeded" }
					: { status: "failed", note: "The cook ended without a pass event." };
			}
			return clear;
		}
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
// The signal that ends one post after `ms`. Injected so a test fires it itself rather than racing the wall clock.
type Timeout = (ms: number) => AbortSignal;
type Run = (file: string, args: string[], options: { timeout: number; killSignal: "SIGKILL" }) => Promise<unknown>;

// How long one hook post may take. nodeterm answers on localhost in milliseconds; a stuck one must not hold omp up.
export const HOOK_TIMEOUT_MS = 500;

function makePoster(timeout: Timeout): Poster | null {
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

	// A status post must never break or hold up the session: it gives up after HOOK_TIMEOUT_MS, and a failed one is
	// dropped, since the next event corrects the state.
	return async ({ agent, payload }) => {
		try {
			const { port, sock, token, version, tokenDir } = live();
			if (!token || (!sock && !port)) return;
			const headers = {
				"content-type": "application/x-www-form-urlencoded",
				"x-nodeterm-hook-token": token,
				"x-nodeterm-node-token": nodeToken(tokenDir),
				// The hook-script revision nodeterm reads to trust a node's state for `send`. Without 3 or more, which
				// says the post carries its per-node token as above, every message to the node is targetHookScriptStale.
				"x-nodeterm-hook-client": "3",
			};
			const body =
				"nodeId=" + encodeURIComponent(nodeId) +
				"&version=" + encodeURIComponent(version ?? "") +
				"&payload=" + encodeURIComponent(JSON.stringify(payload));
			const signal = timeout(HOOK_TIMEOUT_MS);
			// Bun's fetch takes a unix socket; omp runs extensions in Bun.
			const origin = sock ? "http://localhost" : `http://127.0.0.1:${port}`;
			await fetch(`${origin}/hook/${agent}`, { method: "POST", headers, body, signal, ...(sock ? { unix: sock } : {}) });
		} catch {}
	};
}

// Requirement: PUSH-5 Kitchen status stops at the Git checkout boundary
// The bridge SHALL use kitchen status only in the kitchen's checkout or its linked stations. An independent Git
// root nested under a kitchen stays plain, even if the session inherited a cook's environment.
// Scenario: WHEN omp starts in a nested independent repository with an outer kitchen THEN it offers no chef tool and posts ordinary status.
// Relied on: PUSH-5 a nested Git checkout stays plain despite a parent kitchen and inherited cook settings
function kitchenRoot(dir: string): string | undefined {
	const env = { ...process.env };
	for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
	const git = process.platform === "darwin" ? "/usr/bin/git" : "git";
	const r = spawnSync(git, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: dir, env, encoding: "utf8" });
	if (r.status !== 0) return;
	const [root, common] = r.stdout.trimEnd().split("\n");
	if (!root || !common || path.basename(common) !== ".git") return;
	const main = path.dirname(common);
	if ((root === main || path.dirname(root) === path.join(main, ".stations"))
		&& fs.existsSync(path.join(main, "kitchen.config"))) return main;
}

function readPass(dir: string | undefined, slice: string): CookEvent | null | undefined {
	if (!dir) return;
	try {
		return JSON.parse(fs.readFileSync(path.join(dir, `${slice}.json`), "utf8"));
	} catch {
		return undefined;
	}
}

// The little of omp's ExtensionAPI this uses, typed here: jstack installs no omp packages.
type Ctx = { cwd?: string; agent?: { kind?: string }; sessionManager?: { getSessionId?(): string } };
type ResultContent = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
type EditedFile = { path?: string; op?: "create" | "update" | "delete"; isError?: boolean };
type OmpMessage = { role?: string; stopReason?: string; errorMessage?: string; content?: { type?: string; text?: string }[] };
type OmpEvent = {
	toolName?: string;
	args?: unknown;
	sessionId?: string;
	isError?: boolean;
	content?: ResultContent[];
	details?: EditedFile & { resolvedPath?: string; errorKind?: string; perFileResults?: EditedFile[] };
	messages?: OmpMessage[];
};

/** How a run ended, read from its agent_end messages as omp's own run status does: an error on the last reply is
 *  a failed turn, no reply or an aborted one is a stopped turn, anything else is done with the reply's text. */
export function turnEnd(messages: readonly OmpMessage[] = []): TurnEnd {
	const last = messages.findLast((m) => m.role === "assistant");
	if (last?.stopReason === "error") return { reason: "error", text: last.errorMessage ?? "" };
	if (!last || last.stopReason === "aborted") return { reason: "aborted", text: "" };
	return { reason: "done", text: (last.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n") };
}

type Schema = unknown;
type Omp = {
	on(event: string, handler: (e: OmpEvent, ctx: Ctx) => unknown): void;
	zod: { object(shape: Record<string, Schema>): Schema; string(): Schema; enum(values: string[]): Schema };
	registerTool(tool: {
		name: string;
		label: string;
		description: string;
		parameters: Schema;
		approval: "read";
		execute(id: string, params: Told): Promise<{ content: { type: "text"; text: string }[] }>;
	}): void;
};

export default function nodetermStatus(pi: Omp) {
	bridge(pi, (ms) => AbortSignal.timeout(ms), promisify(execFile));
}

function ownerApproved(cwd: string): boolean {
	try {
		return spawnSync(ownerJstack(), ["init", "--status"], { cwd, env: {}, stdio: "ignore", timeout: 1000 }).status === 0;
	} catch {
		return false;
	}
}

const cardPath = /^\.plans\/[^/]+\/cards\/[A-Z][A-Z0-9]*-[1-9][0-9]*\.md$/;

async function lintResult(e: OmpEvent, cwd: string) {
	if (e.isError !== false || !e.content || !e.details) return;
	// omp 19.4.3's wrapper forwards the native result's details, not just the submitted arguments.
	// Hashline detail paths are the landed destinations, including moves. A failed batch has no landed-file details.
	const d = e.details;
	const files = e.toolName === "write" ? [d.resolvedPath]
		: e.toolName === "edit" && !d.errorKind
			? (d.perFileResults ?? [d]).filter((f) => !f.isError && (f.op === "update" || f.op === "create")).map((f) => f.path)
			: [];
	const candidates = files.filter((file): file is string => typeof file === "string" && path.isAbsolute(file) && file.includes("/.plans/"));
	if (!candidates.length) return;
	const root = kitchenRoot(cwd);
	if (!root) return;
	const touched = new Set<string>();
	for (const file of candidates) {
		if (!cardPath.test(path.relative(root, file))) continue;
		try {
			if (fs.lstatSync(file).isFile() && fs.realpathSync(file) === file) touched.add(file);
		} catch {
			// A write receipt can outlive a path that was removed or moved.
		}
	}
	if (!touched.size) return;
	// Lint only the saved bytes, in process. This read-only check does not grant runner access or send status.
	const [{ parseCard }, { CHECKS }] = await Promise.all([
		import("../../dashboard/core/cards/card.ts"), import("../../dashboard/core/cards/rules.ts"),
	]);
	const warnings: string[] = [];
	for (const file of touched) {
		const rel = path.relative(root, file);
		let bytes: string;
		try { bytes = fs.readFileSync(file, "utf8"); }
		catch (error) {
			warnings.push(`${rel}: could not read the saved card (${(error as Error).message})`);
			continue;
		}
		const parsed = parseCard(bytes, rel);
		if (!parsed.ok) warnings.push(`bad-card: ${rel}: ${parsed.why}`);
		else for (const finding of lintCard(parsed.card, CHECKS))
			warnings.push(`${finding.code}: ${rel}: ${finding.message}`);
	}
	if (warnings.length) return { content: [...e.content, { type: "text" as const, text: `Card written. Fix these lint findings:\n${warnings.join("\n")}` }] };
}

export function bridge(pi: Omp, timeout: Timeout, run: Run, approved = ownerApproved) {
	pi.on("tool_result", (e, ctx) => {
		if (ctx.cwd) return lintResult(e, ctx.cwd);
	});
	const send = makePoster(timeout);
	if (!send) return;
	const cwd = process.cwd();
	const kitchen = !!kitchenRoot(cwd) && approved(cwd);
	const { COOK_SLICE, COOK_EVENTS: events } = process.env;
	const slice = kitchen ? COOK_SLICE : undefined;
	const who = role(slice, kitchen);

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
	const allowedPost = (main: boolean, id: string | undefined, e: Event) => {
		const p = policy(who, main, id, e);
		// A revoked kitchen must stay silent, not fall back to plain events that can push.
		return p && (who === "plain" || approved(cwd)) ? p : null;
	};
	const post = (main: boolean, id: string | undefined, e: Event) => {
		const p = allowedPost(main, id, e);
		if (p) void send(p);
	};
	// Not awaited, as nodeterm's own bridge did: omp waits on a handler's promise, so an awaited post would hold the
	// session up for as long as nodeterm takes.
	const on = (event: string, make: (e: OmpEvent) => Event) =>
		pi.on(event, (e, ctx) => {
			post(isMain(ctx), e.sessionId ?? sid(ctx), make(e));
		});

	// tell_chef is the main session's alone: a subagent's turn end is not the node's and reaches no phone, so there
	// the tool would take an order and drop it. Session start is the first point that knows which session this is.
	let told: Told[] = [];
	let offered = false;
	const offerTellChef = () => {
		if (who !== "chef" || offered) return;
		offered = true;
		const z = pi.zod;
		pi.registerTool({
			name: "tell_chef",
			label: "Tell the chef",
			description:
				"Push to the chef's phone that an order is done or blocked on him. Ordinary turn ends reach no phone, so " +
				"call this once an order's state is final: done (landed and checked) or blocked (it needs him). " +
				"order: the order's short name. note: one plain line he reads on his lock screen. The push goes when this turn ends.",
			parameters: z.object({ order: z.string(), outcome: z.enum(["done", "blocked"]), note: z.string() }),
			// It only queues a line for the turn end. Without a tier omp counts it as exec and asks the chef first.
			approval: "read",
			async execute(_id, params) {
				if (!approved(cwd)) throw new Error("Cannot tell the chef: this checkout is no longer approved for jstack.");
				told.push({ order: params.order, outcome: params.outcome, note: params.note });
				return { content: [{ type: "text", text: `The chef's phone gets "${toldLine(params)}" when this turn ends.` }] };
			},
		});
	};

	pi.on("session_start", (e, ctx) => {
		const p = allowedPost(isMain(ctx), e.sessionId ?? sid(ctx), { kind: "session" });
		if (!p) return;
		offerTellChef();
		void send(p);
	});
	on("session_switch", () => ({ kind: "session" }));
	on("agent_start", () => ({ kind: "turn" }));
	pi.on("agent_end", (e, ctx) => {
		const main = isMain(ctx);
		const end: Event = { kind: "turn-end", told: main ? told : [], end: turnEnd(e.messages) };
		if (main) told = [];
		post(main, sid(ctx), end);
	});
	// Clear and report in parallel so the hook and shim timeouts don't add up.
	pi.on("session_shutdown", async (e, ctx) => {
		const main = isMain(ctx);
		const pass = main && slice ? readPass(events, slice) : undefined;
		const p = allowedPost(main, e.sessionId ?? sid(ctx), { kind: "shutdown", slice, pass });
		if (!p) return;
		const clear = send(p);
		if (!p.outcome) return clear;

		const shim = path.join(os.homedir(), "Library/Application Support/node-terminal/canvas-control/nodeterm.sh");
		const args = [shim, "report-outcome", "--outcome", p.outcome.status];
		if (p.outcome.status === "failed") args.push("--note", p.outcome.note);
		await Promise.all([clear, run("sh", args, { timeout: HOOK_TIMEOUT_MS, killSignal: "SIGKILL" }).catch((err) => {
			console.error(`Could not report the cook's outcome to Nodeterm: ${err}`);
		})]);
	});
	on("tool_execution_start", (e) => ({ kind: "tool", ask: e.toolName === "ask", question: askText(e.args) }));
	on("tool_execution_end", (e) => ({ kind: "tool-end", ask: e.toolName === "ask" }));
	// Approval prompts fire only when omp actually gates the tool.
	on("tool_approval_requested", (e) => ({ kind: "approval", tool: e.toolName ?? "a tool" }));
	on("tool_approval_resolved", () => ({ kind: "approval-end" }));
	// The plan review overlay also waits on the person.
	on("plan_review_requested", () => ({ kind: "plan" }));
	on("plan_review_resolved", () => ({ kind: "plan-end" }));
}
