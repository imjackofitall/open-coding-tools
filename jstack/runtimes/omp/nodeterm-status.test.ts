import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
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
	{ kind: "turn-end", told: [{ order: "NT1", outcome: "done", note: "landed" }] },
	{ kind: "shutdown" },
];

test("role: COOK_SLICE makes a cook, a kitchen makes the chef, anything else is plain", () => {
	assert.equal(role("NT1", true), "cook");
	assert.equal(role(undefined, true), "chef");
	assert.equal(role("", false), "plain");
});

test("cook shutdown clears status and reports the pass verdict without a phone push", () => {
	const clear = { agent: "copilot", payload: { hook_event_name: "SessionEnd", session_id: "s" } };
	assert.deepEqual(policy("cook", true, "s", { kind: "shutdown", passed: true }), {
		...clear, outcome: { status: "succeeded" },
	});
	assert.deepEqual(policy("cook", true, "s", { kind: "shutdown", passed: false }), {
		...clear, outcome: { status: "failed", note: "The cook ended without a pass event." },
	});
	assert.equal(policy("cook", false, "s", { kind: "shutdown", passed: true }), null);
	assert.deepEqual(policy("chef", true, "s", { kind: "shutdown" }), clear);
});

test("PUSH-2 an ask, an approval and tell_chef each push with their message", () => {
	const ask = policy("chef", false, "s", { kind: "tool", ask: true, question: "Ship it?" });
	assert.equal(pushes(ask), true);
	assert.equal(ask?.payload.message, "Ship it?");
	const approval = policy("chef", true, "s", { kind: "approval", tool: "bash" });
	assert.equal(pushes(approval), true);
	assert.equal(approval?.payload.message, "Approve bash?");

	const done = policy("chef", true, "s", { kind: "turn-end", told: [{ order: "NT1", outcome: "done", note: "pushes\nsorted" }] });
	assert.deepEqual(done?.payload, { hook_event_name: "Stop", session_id: "s", last_assistant_message: "NT1 done: pushes sorted" });
	// One blocked order makes the whole turn a needs-you, blocked first.
	const both = policy("chef", true, "s", {
		kind: "turn-end",
		told: [
			{ order: "A", outcome: "done", note: "landed" },
			{ order: "B", outcome: "blocked", note: "needs your key" },
		],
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
	const outcomes: Record<string, string>[] = [];
	const real = globalThis.fetch;
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		const form = new URLSearchParams(String(init.body));
		const route = new URL(url).pathname;
		if (route === "/control/report-outcome") outcomes.push(Object.fromEntries(form));
		else posts.push({ agent: route.split("/hook/")[1] as Post["agent"], payload: JSON.parse(form.get("payload") ?? "{}") });
		return new Response("ok");
	}) as typeof fetch;
	return { posts, outcomes, undo: () => void (globalThis.fetch = real) };
}

// Runs `body` as a session in a fresh kitchen, the bridge's env set and nodeterm faked. COOK_SLICE in `vars` makes
// it a cook; without it, the kitchen's executive chef.
async function inKitchen(vars: Record<string, string | undefined>, body: (posts: Post[], outcomes: Record<string, string>[]) => unknown) {
	const kitchen = fs.mkdtempSync(path.join(os.tmpdir(), "nodeterm-status-"));
	fs.writeFileSync(path.join(kitchen, "kitchen.config"), "");
	const cwd = process.cwd();
	const undo = bridgeEnv({ NODETERM_NODE_ID: "n1", NODETERM_HOOK_PORT: "1", NODETERM_HOOK_TOKEN: "t", ...vars });
	const nodeterm = fakeNodeterm();
	process.chdir(kitchen);
	try {
		await body(nodeterm.posts, nodeterm.outcomes);
	} finally {
		process.chdir(cwd);
		nodeterm.undo();
		undo();
		fs.rmSync(kitchen, { recursive: true, force: true });
	}
}

test("PUSH-2 tell_chef is the main session's alone and needs no approval", () =>
	inKitchen({}, () => {
		const sub = fakeOmp();
		nodetermStatus(sub.pi);
		sub.fire("session_start", subCtx);
		assert.deepEqual(sub.tools, []);
		const main = fakeOmp();
		nodetermStatus(main.pi);
		main.fire("session_start");
		main.fire("session_start");
		assert.deepEqual(main.tools.map((t) => [t.name, t.approval]), [["tell_chef", "read"]]);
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

test("PUSH-1 a cook run sends no push", () =>
	inKitchen({ COOK_SLICE: "KT4" }, async (posts) => {
		const omp = fakeOmp();
		nodetermStatus(omp.pi);
		for (const ctx of [subCtx, mainCtx]) for (const [event, e] of run) await omp.fire(event, ctx, e);
		// It posted (the canvas shows the cook working), and nodeterm pushes none of it. Nor can it tell_chef.
		assert.ok(posts.length > 0, "the bridge posted nothing");
		assert.deepEqual(posts.filter(pushes), []);
		assert.deepEqual(omp.tools, []);
	}));

test("OUTCOME-1 a cook shutdown reports success only for its own pass event", () =>
	inKitchen({ COOK_SLICE: "KT4", COOK_EVENTS: "events" }, async (_posts, outcomes) => {
		fs.mkdirSync("events");
		fs.writeFileSync("events/Other.json", '{"key":"Other","result":"pass"}');
		const cases = [
			[undefined, "failed"],
			['{"key":"KT4","result":"stuck"}', "failed"],
			['{"key":"Other","result":"pass"}', "failed"],
			['{"key":"KT4","result":"pass"}', "succeeded"],
		] as const;
		for (const [event, expected] of cases) {
			if (event) fs.writeFileSync("events/KT4.json", event);
			const omp = fakeOmp();
			nodetermStatus(omp.pi);
			await omp.fire("agent_end");
			await omp.fire("session_shutdown", subCtx);
			assert.deepEqual(outcomes, []);
			await omp.fire("session_shutdown");
			assert.deepEqual(outcomes.splice(0), [{
				nodeId: "n1",
				"arg.outcome": expected,
				...(expected === "failed" ? { "arg.note": "The cook ended without a pass event." } : {}),
			}]);
		}
	}));

test("a cook outside Nodeterm sends no outcome", () =>
	inKitchen({ NODETERM_NODE_ID: undefined, COOK_SLICE: "KT4", COOK_EVENTS: "events" }, async (posts, outcomes) => {
		fs.mkdirSync("events");
		fs.writeFileSync("events/KT4.json", '{"key":"KT4","result":"pass"}');
		const omp = fakeOmp();
		nodetermStatus(omp.pi);
		await omp.fire("session_shutdown");
		assert.deepEqual([posts, outcomes], [[], []]);
	}));

test("PUSH-2 only a question, an approval prompt, or tell_chef done or blocked pushes", () =>
	inKitchen({}, async (posts) => {
		const omp = fakeOmp();
		nodetermStatus(omp.pi);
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

test("PUSH-4 an unreachable or hung nodeterm delays a turn under 500 ms", { timeout: 10_000 }, async () => {
	assert.ok(HOOK_TIMEOUT_MS <= 500);
	// Nothing listens on nodeterm's port: every post is refused at once, the shutdown clear's too, no timeout needed.
	const gone = net.createServer().listen(0, "127.0.0.1");
	await once(gone, "listening");
	const closed = (gone.address() as net.AddressInfo).port;
	gone.close();
	await once(gone, "close");
	const unreachable = bridgeEnv({ NODETERM_NODE_ID: "n1", NODETERM_HOOK_PORT: String(closed), NODETERM_HOOK_TOKEN: "t", COOK_SLICE: "NT2" });
	try {
		const omp = fakeOmp();
		bridge(omp.pi, () => new AbortController().signal);
		for (const event of turnEvents) assert.ok(await settled(omp.fire(event)), `${event} waited on a post nodeterm refused`);
		const shutdown = Promise.resolve(omp.fire("session_shutdown")).then(() => "cleared");
		assert.equal(await Promise.race([shutdown, sleep(HOOK_TIMEOUT_MS, "held", { ref: false })]), "cleared");
	} finally {
		unreachable();
	}

	// Accepts every connection and reads the request, then never answers: a beachballed nodeterm.
	let posts = 0;
	let arrived = () => {};
	const sockets = new Set<net.Socket>();
	const server = net.createServer((s) => {
		sockets.add(s);
		s.on("data", (d) => {
			posts += d.toString().match(/POST \/(?:hook\/copilot|control\/report-outcome) /g)?.length ?? 0;
			arrived();
		});
	});
	const until = (n: number) => {
		const { promise, resolve } = Promise.withResolvers<void>();
		arrived = () => void (posts >= n && resolve());
		arrived();
		return promise;
	};
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as net.AddressInfo;
	const undo = bridgeEnv({ NODETERM_NODE_ID: "n1", NODETERM_HOOK_PORT: String(port), NODETERM_HOOK_TOKEN: "t", COOK_SLICE: "NT2" });
	// The hook timeout fires when the test says, not when a wall clock under load happens to reach it.
	const timeout = new AbortController();
	const asked: number[] = [];
	try {
		const omp = fakeOmp();
		bridge(omp.pi, (ms) => (asked.push(ms), timeout.signal));
		for (const event of turnEvents)
			assert.ok(await settled(omp.fire(event)), `${event} waited on a post nodeterm never answers`);
		await until(4);
		// Shutdown waits on both the clear and the outcome, under the same timeout.
		const shutdown = Promise.resolve(omp.fire("session_shutdown"));
		await until(6);
		assert.equal(await settled(shutdown), false, "the shutdown clear did not wait for its post");
		assert.deepEqual(asked, Array(5).fill(HOOK_TIMEOUT_MS));
		timeout.abort();
		assert.equal(await Promise.race([shutdown.then(() => "cleared"), sleep(5_000, "held", { ref: false })]), "cleared");
		// They were sent: nodeterm got every one, it just never answered.
		assert.equal(posts, 6);
	} finally {
		undo();
		for (const s of sockets) s.destroy();
		server.close();
	}
});
