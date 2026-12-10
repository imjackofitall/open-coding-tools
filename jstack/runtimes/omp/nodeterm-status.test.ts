import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate as tick, setTimeout as sleep } from "node:timers/promises";
import nodetermStatus, { askText, bridge, type Event, HOOK_TIMEOUT_MS, policy, type Post, role } from "./nodeterm-status.ts";

// What nodeterm does with a post (its normalizeOpencode / normalizeCopilot, then the inbox): the state it sets,
// and whether that state change sends a phone push. Done and needs-you push; working and a cleared state don't.
function pushes(p: Post | null): boolean {
	if (!p) return false;
	const { event, hook_event_name: hook, notification_type: type } = p.payload;
	if (p.agent === "opencode") return ["session.idle", "question.asked", "permission.asked"].includes(event as string);
	return hook === "Stop" || (hook === "Notification" && (type === "elicitation_dialog" || type === "permission_prompt"));
}

const every: Event[] = [
	{ kind: "session" },
	{ kind: "turn" },
	{ kind: "tool", ask: false },
	{ kind: "tool", ask: true, question: "Ship it?" },
	{ kind: "tool-end", ask: true },
	{ kind: "approval", tool: "bash" },
	{ kind: "approval-end" },
	{ kind: "plan" },
	{ kind: "plan-end" },
	{ kind: "turn-end", told: [{ order: "NT1", outcome: "done", note: "landed" }], end: { reason: "done", text: "" } },
	{ kind: "shutdown" },
];

test("role: COOK_SLICE makes a cook, a kitchen makes the chef, anything else is plain", () => {
	assert.equal(role("NT1", true), "cook");
	assert.equal(role(undefined, true), "chef");
	assert.equal(role("", false), "plain");
});

const clear = { agent: "copilot", payload: { hook_event_name: "SessionEnd", session_id: "s" } };
const ownPass = { key: "KT4", result: "pass" };
const failed = { status: "failed", note: "The cook ended without a pass event." };

test("OUTCOME-1 a cook succeeds with its own pass event", () => {
	assert.deepEqual(policy("cook", true, "s", { kind: "shutdown", slice: "KT4", pass: ownPass }), {
		...clear, outcome: { status: "succeeded" },
	});
});

test("OUTCOME-1 a cook fails without a pass event", () => {
	assert.deepEqual(policy("cook", true, "s", { kind: "shutdown", slice: "KT4" }), { ...clear, outcome: failed });
});

test("OUTCOME-1 a cook fails with another slice's pass event", () => {
	const pass = { key: "Other", result: "pass" };
	assert.deepEqual(policy("cook", true, "s", { kind: "shutdown", slice: "KT4", pass }), { ...clear, outcome: failed });
});

test("OUTCOME-1 a cook fails with a non-pass event", () => {
	const pass = { key: "KT4", result: "stuck" };
	assert.deepEqual(policy("cook", true, "s", { kind: "shutdown", slice: "KT4", pass }), { ...clear, outcome: failed });
});

test("a subagent shutdown does not report the cook's outcome", () => {
	assert.equal(policy("cook", false, "s", { kind: "shutdown", slice: "KT4", pass: ownPass }), null);
});

const replied = { reason: "done", text: "" } as const;

test("a chef shutdown clears status without reporting an outcome", () => {
	assert.deepEqual(policy("chef", true, "s", { kind: "shutdown" }), clear);
});

test("PUSH-2 an ask, an approval and tell_chef each push with their message", () => {
	const ask = policy("chef", false, "s", { kind: "tool", ask: true, question: "Ship it?" });
	assert.equal(pushes(ask), true);
	assert.equal(ask?.payload.message, "Ship it?");
	const approval = policy("chef", true, "s", { kind: "approval", tool: "bash" });
	assert.equal(pushes(approval), true);
	assert.equal(approval?.payload.message, "Approve bash?");

	const done = policy("chef", true, "s", { kind: "turn-end", told: [{ order: "NT1", outcome: "done", note: "pushes\nsorted" }], end: replied });
	assert.deepEqual(done?.payload, { hook_event_name: "Stop", session_id: "s", last_assistant_message: "NT1 done: pushes sorted" });
	// One blocked order makes the whole turn a needs-you, blocked first.
	const both = policy("chef", true, "s", {
		kind: "turn-end",
		told: [
			{ order: "A", outcome: "done", note: "landed" },
			{ order: "B", outcome: "blocked", note: "needs your key" },
		],
		end: replied,
	});
	assert.equal(both?.payload.notification_type, "elicitation_dialog");
	assert.equal(both?.payload.message, "B blocked: needs your key; A done: landed");
	// An answered question or approval puts the node back to working.
	assert.equal(policy("chef", true, "s", { kind: "tool-end", ask: true })?.payload.hook_event_name, "PostToolUse");
	assert.equal(policy("chef", true, "s", { kind: "approval-end" })?.payload.hook_event_name, "PostToolUse");
});

test("PUSH-3 a plain session posts the opencode events as before", () => {
	const events = (main: boolean) => every.map((e) => policy("plain", main, "s", e)?.payload.event ?? null);
	assert.deepEqual(events(true), [
		"session.created",
		"message.updated",
		"tool.execute.before",
		"question.asked",
		"question.replied",
		"permission.asked",
		"permission.replied",
		"question.asked",
		"question.replied",
		"session.idle",
		null,
	]);
	assert.deepEqual(events(false), [null, null, null, "question.asked", "question.replied", "permission.asked", "permission.replied", "question.asked", "question.replied", null, null]);
	assert.deepEqual(policy("plain", true, "s", { kind: "turn" }), { agent: "opencode", payload: { event: "message.updated", sessionID: "s", role: "user" } });
});

test("PUSH-2 an ask's push carries its form's visible text on one line", () => {
	const html =
		"<p>Outside</p><form><p>Sessions are lost\n on restart.</p><fieldset><legend>Session store</legend>" +
		'<label><input type="radio" name="s" value="a"> SQLite &amp; files</label><script>x()</script></fieldset></form>';
	assert.equal(askText({ html }), "Sessions are lost on restart. Session store SQLite & files");
	const long = askText({ html: `<form><p>${"word ".repeat(60)}</p><input name="x"></form>` }) ?? "";
	assert.ok(long.length <= 120 && long.endsWith("…"), long);
	// A form with no text, or no form, falls back to the fixed line.
	assert.equal(askText({ html: '<form><input name="x"></form>' }), undefined);
	assert.equal(askText(undefined), undefined);
	assert.equal(policy("chef", true, "s", { kind: "tool", ask: true })?.payload.message, "The executive chef has a question for you");
});

// A stand-in for omp's extension API: the handlers and tools a factory registers.
type Handler = (e: object, ctx: object) => unknown;
type Tool = { name: string; approval: string; execute(id: string, params: object): Promise<unknown> };
const mainCtx = { agent: { kind: "main" } };
const subCtx = { agent: { kind: "sub" } };
function fakeOmp() {
	const handlers = new Map<string, Handler>();
	const tools: Tool[] = [];
	const pi = {
		on: (event: string, h: Handler) => void handlers.set(event, h),
		zod: { object: () => ({}), string: () => ({}), enum: () => ({}) },
		registerTool: (t: Tool) => void tools.push(t),
	};
	const fire = (event: string, ctx: object = mainCtx, e: object = {}) => handlers.get(event)?.(e, ctx);
	return { pi, tools, fire };
}

const ignoreOutcome = async () => {};
const approvedBridge = (pi: Parameters<typeof bridge>[0], timeout = (ms: number) => AbortSignal.timeout(ms)) =>
	bridge(pi, timeout, ignoreOutcome, () => true);

// Sets the bridge's env for one test, every NODETERM_* the caller leaves out cleared, so a real nodeterm around the
// test run is never posted to. Returns the undo.
function bridgeEnv(vars: Record<string, string | undefined>): () => void {
	const keys = ["NODETERM_NODE_ID", "NODETERM_HOOK_PORT", "NODETERM_HOOK_SOCK", "NODETERM_HOOK_TOKEN", "NODETERM_HOOK_VERSION", "NODETERM_NODE_TOKEN_DIR", "NODETERM_HOOK_ENDPOINT", "COOK_SLICE", "COOK_EVENTS"];
	const saved = keys.map((k) => [k, process.env[k]] as const);
	for (const k of keys) {
		if (vars[k] === undefined) delete process.env[k];
		else process.env[k] = vars[k];
	}
	return () => {
		for (const [k, v] of saved) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	};
}

// nodeterm's hook endpoint in place of fetch: every post the bridge sends, as nodeterm reads it.
function fakeNodeterm() {
	const posts: Post[] = [];
	const real = globalThis.fetch;
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		const form = new URLSearchParams(String(init.body));
		const route = new URL(url).pathname;
		posts.push({ agent: route.split("/hook/")[1] as Post["agent"], payload: JSON.parse(form.get("payload") ?? "{}") });
		return new Response("ok");
	}) as typeof fetch;
	return { posts, undo: () => void (globalThis.fetch = real) };
}

async function withKitchen(body: () => unknown) {
	const kitchen = fs.mkdtempSync(path.join(os.tmpdir(), "nodeterm-status-"));
	execFileSync("git", ["init", "-q", "--template=", kitchen], { stdio: "ignore" });
	fs.writeFileSync(path.join(kitchen, "kitchen.config"), "");
	const cwd = process.cwd();
	process.chdir(kitchen);
	try {
		await body();
	} finally {
		process.chdir(cwd);
		fs.rmSync(kitchen, { recursive: true, force: true });
	}
}

// Runs `body` as a session in a fresh kitchen, the bridge's env set and nodeterm faked. COOK_SLICE in `vars` makes
// it a cook; without it, the kitchen's executive chef.
async function inKitchen(vars: Record<string, string | undefined>, body: (posts: Post[]) => unknown) {
	const undo = bridgeEnv({ NODETERM_NODE_ID: "n1", NODETERM_HOOK_PORT: "1", NODETERM_HOOK_TOKEN: "t", ...vars });
	const nodeterm = fakeNodeterm();
	try {
		await withKitchen(() => body(nodeterm.posts));
	} finally {
		nodeterm.undo();
		undo();
	}
}

test("PUSH-2 tell_chef is the main session's alone and needs no approval", () =>
	inKitchen({}, () => {
		const sub = fakeOmp();
		approvedBridge(sub.pi);
		sub.fire("session_start", subCtx);
		assert.deepEqual(sub.tools, []);
		const main = fakeOmp();
		approvedBridge(main.pi);
		main.fire("session_start");
		main.fire("session_start");
		assert.deepEqual(main.tools.map((t) => [t.name, t.approval]), [["tell_chef", "read"]]);
	}));

test("PUSH-5 a nested Git checkout stays plain despite a parent kitchen and inherited cook settings", () =>
	inKitchen({}, async (posts) => {
		const nested = path.join(process.cwd(), "nested");
		execFileSync("git", ["init", "-q", "--template=", nested], { stdio: "ignore" });
		process.chdir(nested);
		for (const slice of [undefined, "KT4"]) {
			const undo = bridgeEnv({ NODETERM_NODE_ID: "n1", NODETERM_HOOK_PORT: "1", NODETERM_HOOK_TOKEN: "t", COOK_SLICE: slice });
			try {
				const omp = fakeOmp();
				approvedBridge(omp.pi);
				await omp.fire("session_start");
				await omp.fire("session_shutdown");
				assert.deepEqual(omp.tools, []);
			} finally {
				undo();
			}
		}
		assert.ok(posts.length > 0, "ordinary Nodeterm status was lost");
		assert.deepEqual([...new Set(posts.map((p) => p.agent))], ["opencode"]);
	}));

test("a linked kitchen station keeps cook status even though its config lives in main", () =>
	inKitchen({ COOK_SLICE: "KT4" }, async (posts) => {
		execFileSync("git", [
			"-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
			"-c", "user.name=Cook", "-c", "user.email=cook@example.test",
			"commit", "--allow-empty", "-qm", "fixture",
		], { stdio: "ignore" });
		const station = path.join(process.cwd(), ".stations", "KT4");
		execFileSync("git", ["-c", "core.hooksPath=/dev/null", "worktree", "add", "-q", "-b", "slice/KT4", station], { stdio: "ignore" });
		process.chdir(station);
		const omp = fakeOmp();
		approvedBridge(omp.pi);
		await omp.fire("session_start");
		assert.deepEqual(posts.map((p) => p.agent), ["copilot"]);
	}));

test("an unapproved checkout with kitchen.config still sends ordinary Nodeterm status", () =>
	inKitchen({ COOK_SLICE: "KT4" }, async (posts) => {
		const omp = fakeOmp();
		nodetermStatus(omp.pi);
		await omp.fire("session_start");
		await omp.fire("session_shutdown");
		assert.deepEqual(omp.tools, []);
		assert.ok(posts.length > 0, "ordinary Nodeterm status was lost");
		assert.deepEqual([...new Set(posts.map((p) => p.agent))], ["opencode"]);
	}));

// Every event the bridge hooks, as one session's run fires them, a question and approval prompts among them.
const run: [string, object][] = [
	["session_start", {}],
	["session_switch", {}],
	["agent_start", {}],
	["tool_execution_start", { toolName: "bash" }],
	["tool_execution_end", { toolName: "bash" }],
	["tool_execution_start", { toolName: "ask", args: { html: "<form><p>Ship it?</p></form>" } }],
	["tool_execution_end", { toolName: "ask" }],
	["tool_approval_requested", { toolName: "bash" }],
	["tool_approval_resolved", {}],
	["plan_review_requested", {}],
	["plan_review_resolved", {}],
	["agent_end", {}],
	["session_shutdown", {}],
];

test("revoking a chef's approval while attached refuses tell_chef and sends no further status", () =>
	inKitchen({}, async (posts) => {
		let approved = true;
		const omp = fakeOmp();
		bridge(omp.pi, (ms) => AbortSignal.timeout(ms), ignoreOutcome, () => approved);
		await omp.fire("session_start");
		assert.deepEqual(posts.map((p) => p.agent), ["copilot"]);
		const [tellChef] = omp.tools;
		await tellChef.execute("t1", { order: "KT4", outcome: "done", note: "queued before revocation" });

		approved = false;
		await assert.rejects(tellChef.execute("t2", { order: "KT4", outcome: "blocked", note: "must not push" }), /no longer approved/);
		for (const ctx of [subCtx, mainCtx]) for (const [event, e] of run) await omp.fire(event, ctx, e);
		assert.deepEqual(posts.slice(1), []);
	}));

test("revoking a cook's approval while attached sends no shutdown status or outcome", () =>
	inKitchen({ COOK_SLICE: "KT4" }, async (posts) => {
		let approved = true;
		const reports: string[][] = [];
		const omp = fakeOmp();
		bridge(omp.pi, (ms) => AbortSignal.timeout(ms), async (_file, args) => reports.push(args), () => approved);
		await omp.fire("session_start");
		assert.deepEqual(posts.map((p) => p.agent), ["copilot"]);

		approved = false;
		await omp.fire("session_shutdown");
		assert.deepEqual(posts.slice(1), []);
		assert.deepEqual(reports, []);
	}));

// A reply as omp's agent_end carries it: its thinking is not what the chef reads.
const reply = (stopReason: string, text = "", errorMessage?: string) =>
	({ role: "assistant", stopReason, errorMessage, content: [{ type: "thinking", thinking: "…" }, { type: "text", text }] });

test("PUSH-1 a cook's turn end goes idle with its reply, its error or that it stopped", () =>
	inKitchen({ COOK_SLICE: "KT4" }, async (posts) => {
		const omp = fakeOmp();
		approvedBridge(omp.pi);
		const end = async (ctx: object, messages: object[]) => {
			const from = posts.length;
			await omp.fire("agent_end", ctx, { messages });
			return posts.slice(from);
		};
		const idle = (line: string) => [{ agent: "copilot", payload: { hook_event_name: "Stop", last_assistant_message: line } }];
		assert.deepEqual(await end(mainCtx, [{ role: "user" }, reply("stop", "Fixed.")]), idle("Fixed."));
		// Only the last reply counts: a retry that recovered is a finished turn.
		assert.deepEqual(await end(mainCtx, [reply("error", "", "429"), reply("stop", "Recovered.")]), idle("Recovered."));
		assert.deepEqual(await end(mainCtx, [reply("toolUse"), reply("error", "", "429 usage limit")]), idle("Turn failed: 429 usage limit"));
		assert.deepEqual(await end(mainCtx, [reply("aborted")]), idle("Turn stopped"));
		assert.deepEqual(await end(mainCtx, [{ role: "user" }]), idle("Turn stopped"));
		// A subagent's run is not the node's.
		assert.deepEqual(await end(subCtx, [reply("error", "", "429")]), []);
		assert.deepEqual(omp.tools, []);
	}));

test("PUSH-1 a cook's question and approval show as needs you", () =>
	inKitchen({ COOK_SLICE: "KT4" }, async (posts) => {
		const omp = fakeOmp();
		approvedBridge(omp.pi);
		await omp.fire("tool_execution_start", subCtx, { toolName: "ask", args: { html: "<form><p>Which table?</p></form>" } });
		await omp.fire("tool_approval_requested", mainCtx, { toolName: "bash" });
		assert.deepEqual(posts.filter(pushes).map((p) => [p.payload.notification_type, p.payload.message]), [
			["elicitation_dialog", "Which table?"],
			["permission_prompt", "Approve bash?"],
		]);
	}));

test("every post says it carries the node's own token, which nodeterm needs before it lets anyone message the node", () =>
	inKitchen({ COOK_SLICE: "KT4" }, async () => {
		const fake = globalThis.fetch;
		const seen: (string | null)[] = [];
		globalThis.fetch = (async (_url: string, init: RequestInit) => {
			seen.push(new Headers(init.headers).get("x-nodeterm-hook-client"));
			return new Response();
		}) as typeof fetch;
		try {
			const omp = fakeOmp();
			approvedBridge(omp.pi);
			await omp.fire("session_start");
		} finally {
			globalThis.fetch = fake;
		}
		assert.deepEqual(seen, ["3"]);
	}));

test("a cook outside Nodeterm sends no status", () =>
	inKitchen({ NODETERM_NODE_ID: undefined, COOK_SLICE: "KT4" }, async (posts) => {
		const omp = fakeOmp();
		nodetermStatus(omp.pi);
		await omp.fire("session_shutdown");
		assert.deepEqual(posts, []);
	}));

test("card lint appends findings to successful OMP write and anchored edit results without Nodeterm", () =>
	inKitchen({ NODETERM_NODE_ID: undefined }, async (posts) => {
		const cwd = process.cwd();
		const card = (id: string) => path.join(cwd, ".plans", "service", "cards", `${id}.md`);
		fs.mkdirSync(path.dirname(card("PS-1")), { recursive: true });
		const draft = ["---", "id: PS-1", "title: Incomplete card", "area: service", "status: idea",
			"owner: exec-chef", "agent: exec-chef", "created: 2026-12-04T10:00:00Z", "updated: 2026-12-04T10:00:00Z",
			"---", "", "A note without acceptance."].join("\n");
		fs.writeFileSync(card("PS-1"), draft);
		fs.writeFileSync(card("PS-2"), "# A file without front matter");
		const prose = path.join(cwd, "notes.md");
		fs.writeFileSync(prose, "# Unrelated");
		const omp = fakeOmp();
		bridge(omp.pi, (ms) => AbortSignal.timeout(ms), ignoreOutcome, () => false);
		const ctx = { ...subCtx, cwd };

		const writeReceipt = { type: "text", text: "Successfully wrote .plans/service/cards/PS-1.md" };
		const write = {
			type: "tool_result", toolName: "write", toolCallId: "write-1", isError: false,
			input: { path: "[.plans/service/cards/PS-1.md#ABCD]", content: draft },
			content: [writeReceipt], details: { resolvedPath: card("PS-1") },
		};
		const result = await omp.fire("tool_result", ctx, write) as { content: typeof writeReceipt[] };
		assert.deepEqual(result.content[0], writeReceipt);
		assert.match(result.content[1].text, /card-checks: \.plans\/service\/cards\/PS-1\.md: 0\/5 checks have a metric/);

		const update = (file: string) => ({ path: file, op: "update", diff: "@@ -1 +1 @@\n-old\n+new\n" });
		const editReceipt = { type: "text", text: "[.plans/service/cards/PS-2.md#FFAA]\n[notes.md#CCBB]" };
		const edit = {
			type: "tool_result", toolName: "edit", toolCallId: "edit-1", isError: false,
			input: { input: "[.plans/service/cards/PS-2.md#AAFF]\nPUT 1.=1:\n+new\n[notes.md#BBCC]\nPUT 1.=1:\n+new" },
			content: [editReceipt],
			details: { diff: "", perFileResults: [update(card("PS-2")), update(prose)] },
		};
		for (const saved of [edit, { ...edit, details: update(card("PS-2")) }]) {
			const result = await omp.fire("tool_result", ctx, saved) as { content: typeof editReceipt[] };
			assert.deepEqual(result.content[0], editReceipt);
			assert.match(result.content[1].text, /bad-card: \.plans\/service\/cards\/PS-2\.md: does not start with a --- line/);
			assert.doesNotMatch(result.content[1].text, /notes\.md/);
		}

		fs.symlinkSync(card("PS-1"), card("PS-3"));
		for (const result of [
			{ ...write, toolName: "read" },
			{ ...write, isError: true },
			{ ...write, details: { resolvedPath: prose } },
			{ ...write, details: { resolvedPath: card("PS-3") } },
			{ ...write, details: { resolvedPath: card("PS-4") } },
			{ ...edit, details: { ...update(card("PS-2")), op: "delete" } },
		]) assert.equal(await omp.fire("tool_result", ctx, result), undefined);
		assert.deepEqual(posts, []);
	}));

test("PUSH-2 only a question, an approval prompt, or tell_chef done or blocked pushes", () =>
	inKitchen({}, async (posts) => {
		const omp = fakeOmp();
		approvedBridge(omp.pi);
		await omp.fire("session_start");
		const [tellChef] = omp.tools;
		const fire = (event: string, e: object = {}) => () => omp.fire(event, mainCtx, e);
		const tell = (outcome: string, note: string) => () => tellChef.execute("t1", { order: "KT4", outcome, note });
		// The pushes one turn sends, each as the line on the chef's lock screen.
		const turn = async (ctx: object, ...steps: (() => unknown)[]) => {
			const from = posts.length;
			await omp.fire("agent_start", ctx);
			for (const step of steps) await step();
			await omp.fire("agent_end", ctx);
			return posts.slice(from).filter(pushes).map((p) => p.payload.message ?? p.payload.last_assistant_message);
		};
		const bash = { toolName: "bash" };
		const ask = { toolName: "ask", args: { html: "<form><p>Ship it?</p></form>" } };
		assert.deepEqual(await turn(mainCtx, fire("tool_execution_start", bash), fire("tool_execution_end", bash)), []);
		assert.deepEqual(await turn(subCtx), []);
		assert.deepEqual(await turn(mainCtx, fire("tool_execution_start", ask), fire("tool_execution_end", ask)), ["Ship it?"]);
		assert.deepEqual(await turn(mainCtx, fire("tool_approval_requested", bash), fire("tool_approval_resolved")), ["Approve bash?"]);
		// A plan waiting on his sign-off is an approval prompt too.
		assert.deepEqual(await turn(mainCtx, fire("plan_review_requested"), fire("plan_review_resolved")), ["A plan waits for your review"]);
		assert.deepEqual(await turn(mainCtx, tell("done", "landed")), ["KT4 done: landed"]);
		assert.deepEqual(await turn(mainCtx, tell("blocked", "needs your key")), ["KT4 blocked: needs your key"]);
	}));

// Whether `p` has settled once the callbacks already due have run. A post nodeterm never answers, with its timeout
// not yet fired, keeps a handler that waits on it pending however loaded the machine is.
const settled = (p: unknown) => Promise.race([Promise.resolve(p).then(() => true), tick(false)]);

const turnEvents = ["session_start", "agent_start", "tool_execution_start", "agent_end"];

test("PUSH-4 an unreachable or hung nodeterm delays a turn under 500 ms", { timeout: 10_000 }, () => withKitchen(async () => {
	assert.ok(HOOK_TIMEOUT_MS <= 500);
	// Nothing listens on nodeterm's port: every post is refused at once, the shutdown clear's too, no timeout needed.
	const gone = http.createServer().listen(0, "127.0.0.1");
	await once(gone, "listening");
	const closed = (gone.address() as AddressInfo).port;
	gone.close();
	await once(gone, "close");
	const unreachable = bridgeEnv({ NODETERM_NODE_ID: "n1", NODETERM_HOOK_PORT: String(closed), NODETERM_HOOK_TOKEN: "t", COOK_SLICE: "NT2" });
	try {
		const omp = fakeOmp();
		approvedBridge(omp.pi, () => new AbortController().signal);
		for (const event of turnEvents) assert.ok(await settled(omp.fire(event)), `${event} waited on a post nodeterm refused`);
		const shutdown = Promise.resolve(omp.fire("session_shutdown")).then(() => "cleared");
		assert.equal(await Promise.race([shutdown, sleep(HOOK_TIMEOUT_MS, "held", { ref: false })]), "cleared");
	} finally {
		unreachable();
	}

	// Observe whole HTTP requests, not the arbitrary chunks delivered by the socket.
	const posts: string[] = [];
	const turnsArrived = Promise.withResolvers<void>();
	const clearArrived = Promise.withResolvers<void>();
	const server = http.createServer((req) => {
		req.resume();
		posts.push(`${req.method} ${req.url}`);
		if (posts.length === turnEvents.length) turnsArrived.resolve();
		if (posts.length === turnEvents.length + 1) clearArrived.resolve();
	}).listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	const undo = bridgeEnv({ NODETERM_NODE_ID: "n1", NODETERM_HOOK_PORT: String(port), NODETERM_HOOK_TOKEN: "t", COOK_SLICE: "NT2" });
	// The hook timeout fires when the test says, not when a wall clock under load happens to reach it.
	const timeout = new AbortController();
	const asked: number[] = [];
	try {
		const omp = fakeOmp();
		approvedBridge(omp.pi, (ms) => (asked.push(ms), timeout.signal));
		for (const event of turnEvents)
			assert.ok(await settled(omp.fire(event)), `${event} waited on a post nodeterm never answers`);
		assert.deepEqual(asked, Array(turnEvents.length).fill(HOOK_TIMEOUT_MS));
		await turnsArrived.promise;
		// Shutdown waits for the status clear, bounded by the hook timeout.
		const shutdown = Promise.resolve(omp.fire("session_shutdown"));
		assert.deepEqual(asked, Array(turnEvents.length + 1).fill(HOOK_TIMEOUT_MS));
		await clearArrived.promise;
		assert.equal(await settled(shutdown), false, "the shutdown clear did not wait for its post");
		timeout.abort();
		assert.equal(await Promise.race([shutdown.then(() => "cleared"), sleep(5_000, "held", { ref: false })]), "cleared");
		// They were sent: nodeterm got every one, it just never answered.
		assert.deepEqual(posts, Array(turnEvents.length + 1).fill("POST /hook/copilot"));
	} finally {
		timeout.abort();
		undo();
		server.close();
		server.closeAllConnections();
	}
}));
