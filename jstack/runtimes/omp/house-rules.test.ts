import assert from "node:assert/strict";
import test from "node:test";
import houseRules from "./house-rules.ts";

type Handler = Parameters<Parameters<typeof houseRules>[0]["on"]>[1];
let intercept: Handler;
houseRules({ on: (_, handler) => { intercept = handler; } });

test("HOUSE-1 blocks Python in command position", async () => {
	for (const command of ["python -V", "printf ok && env MODE=test python3 -V", "node -v; pip --version"]) {
		const result = await intercept({ toolName: "bash", input: { command } });
		assert.ok(result?.block && result.reason.includes("TypeScript on Node"), command);
	}
});

test("HOUSE-1 allows a search for the word Python", async () => {
	assert.equal(await intercept({ toolName: "bash", input: { command: "rg -in 'python' docs" } }), undefined);
});

test("HOUSE-1 blocks Python eval cells", async () => {
	const result = await intercept({ toolName: "eval", input: { language: "py", code: "print(1)" } });
	assert.ok(result?.block && result.reason.includes('language "js"'));
});

test("HOUSE-2 blocks Keychain password reads", async () => {
	for (const kind of ["generic", "internet"]) {
		const result = await intercept({ toolName: "bash", input: { command: `/usr/bin/security find-${kind}-password -s fixture -w` } });
		assert.ok(result?.block && result.reason.includes("Keychain"), kind);
	}
});

test("HOUSE-2 blocks the chef's key helper by name or path", async () => {
	const calls = [
		{ toolName: "bash", input: { command: "owner-key read --account oct" } },
		{ toolName: "bash", input: { command: `"$HOME/Library/Application Support/jstack/bin/owner-key" migrate --account oct` } },
		{ toolName: "bash", input: { command: "cd /tmp && ~/Library/Application\\ Support/jstack/bin/owner-key remove --account oct" } },
		{ toolName: "bash", input: { command: "H=~/Library/Application\\ Support/jstack/bin/owner-key; $H has --account oct" } },
		{ toolName: "eval", input: { language: "js", code: `spawnSync(dir + "/owner-key", ["read", "--account", "oct"])` } },
	];
	for (const call of calls) {
		const result = await intercept(call);
		assert.ok(result?.block && result.reason.includes("owner-key"), JSON.stringify(call.input));
	}
});

test("HOUSE-2 blocks reading or deleting the sealed keys", async () => {
	for (const command of ["cat ~/Library/Application\\ Support/jstack/owner-key/oct.json", `rm "$HOME/Library/Application Support/jstack/owner-key/oct.json"`]) {
		const result = await intercept({ toolName: "bash", input: { command } });
		assert.ok(result?.block && result.reason.includes("owner-key"), command);
	}
});

test("HOUSE-2 allows work on the helper's source and its fixture", async () => {
	for (const command of ["rg owner-key jstack", "cat jstack/keychain/Sources/owner-key/main.swift", "cd jstack/keychain && swift test", "owner-key-fixture read --account plate"])
		assert.equal(await intercept({ toolName: "bash", input: { command } }), undefined, command);
});
