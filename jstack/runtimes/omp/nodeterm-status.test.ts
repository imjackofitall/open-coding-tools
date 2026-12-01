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

test("PUSH-1 a cook's events never make a push", () => {
	for (const main of [true, false]) for (const e of every) assert.equal(pushes(policy("cook", main, "s", e)), false, JSON.stringify(e));
	// Its canvas still shows working, and the turn end clears it.
	assert.deepEqual(policy("cook", true, "s", { kind: "turn" })?.payload, { hook_event_name: "UserPromptSubmit", session_id: "s" });
	assert.deepEqual(policy("cook", true, "s", { kind: "turn-end", told: [] })?.payload, { hook_event_name: "SessionEnd", session_id: "s" });
});

test("PUSH-2 an ordinary turn end clears the state without a push", () => {
	const end = policy("chef", true, "s", { kind: "turn-end", told: [] });
	assert.deepEqual(end, { agent: "copilot", payload: { hook_event_name: "SessionEnd", session_id: "s" } });
	assert.equal(pushes(end), false);
	// Nor does starting, working or a subagent's turn end.
	for (const e of [{ kind: "session" }, { kind: "turn" }, { kind: "tool", ask: false }] as Event[]) assert.equal(pushes(policy("chef", true, "s", e)), false);
	assert.equal(policy("chef", false, "s", { kind: "turn-end", told: [{ order: "A", outcome: "done", note: "x" }] }), null);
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
function fakeOmp() {
	const handlers = new Map<string, Handler>();
	const tools: { name: string; approval: string }[] = [];
	const pi = {
		on: (event: string, h: Handler) => void handlers.set(event, h),
		zod: { object: () => ({}), string: () => ({}), enum: () => ({}) },
		registerTool: (t: { name: string; approval: string }) => void tools.push(t),
	};
	const fire = (event: string, ctx: object = { agent: { kind: "main" } }) => handlers.get(event)?.({}, ctx);
	return { pi, tools, fire };
}

// Sets the bridge's env for one test, every NODETERM_* the caller leaves out cleared, so a real nodeterm around the
// test run is never posted to. Returns the undo.
function bridgeEnv(vars: Record<string, string | undefined>): () => void {
	const keys = ["NODETERM_NODE_ID", "NODETERM_HOOK_PORT", "NODETERM_HOOK_SOCK", "NODETERM_HOOK_TOKEN", "NODETERM_HOOK_VERSION", "NODETERM_NODE_TOKEN_DIR", "NODETERM_HOOK_ENDPOINT", "COOK_SLICE"];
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

test("PUSH-2 tell_chef is the main session's alone and needs no approval", () => {
	const kitchen = fs.mkdtempSync(path.join(os.tmpdir(), "nodeterm-status-"));
	fs.writeFileSync(path.join(kitchen, "kitchen.config"), "");
	const cwd = process.cwd();
	const undo = bridgeEnv({ NODETERM_NODE_ID: "n1" });
	process.chdir(kitchen);
	try {
		const sub = fakeOmp();
		nodetermStatus(sub.pi);
		sub.fire("session_start", { agent: { kind: "sub" } });
		assert.deepEqual(sub.tools, []);
		const main = fakeOmp();
		nodetermStatus(main.pi);
		main.fire("session_start");
		main.fire("session_start");
		assert.deepEqual(main.tools.map((t) => [t.name, t.approval]), [["tell_chef", "read"]]);
	} finally {
		process.chdir(cwd);
		undo();
		fs.rmSync(kitchen, { recursive: true, force: true });
	}
});

// Whether `p` has settled once the callbacks already due have run. A post nodeterm never answers, with its timeout
// not yet fired, keeps a handler that waits on it pending however loaded the machine is.
const settled = (p: unknown) => Promise.race([Promise.resolve(p).then(() => true), tick(false)]);

test("PUSH-4 a nodeterm that never answers holds no turn up past the hook timeout", { timeout: 10_000 }, async () => {
	// Accepts every connection and reads the request, then never answers: a beachballed nodeterm.
	let posts = 0;
	let arrived = () => {};
	const sockets = new Set<net.Socket>();
	const server = net.createServer((s) => {
		sockets.add(s);
		s.on("data", (d) => {
			posts += d.toString().split("POST /hook/copilot").length - 1;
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
		for (const event of ["session_start", "agent_start", "tool_execution_start", "agent_end"])
			assert.ok(await settled(omp.fire(event)), `${event} waited on a post nodeterm never answers`);
		await until(4);
		// The shutdown clear waits on its post until the hook timeout, and no longer.
		const shutdown = Promise.resolve(omp.fire("session_shutdown"));
		await until(5);
		assert.equal(await settled(shutdown), false, "the shutdown clear did not wait for its post");
		assert.deepEqual(asked, Array(5).fill(HOOK_TIMEOUT_MS));
		timeout.abort();
		assert.equal(await Promise.race([shutdown.then(() => "cleared"), sleep(5_000, "held", { ref: false })]), "cleared");
		// They were sent: nodeterm got every one, it just never answered.
		assert.equal(posts, 5);
	} finally {
		undo();
		for (const s of sockets) s.destroy();
		server.close();
	}
});
