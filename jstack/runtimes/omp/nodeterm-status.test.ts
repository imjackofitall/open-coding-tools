import assert from "node:assert/strict";
import test from "node:test";
import { askText, type Event, policy, type Post, role } from "./nodeterm-status.ts";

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

test("askText reads the first question, on one line, or nothing", () => {
	assert.equal(askText({ questions: [{ question: "Which\n  store?" }, { question: "b" }] }), "Which store?");
	assert.equal(askText({ question: "Ship?" }), "Ship?");
	assert.equal(askText({ html: "<form></form>" }), undefined);
	assert.equal(askText(undefined), undefined);
});
